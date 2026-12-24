import {handler} from './workspace.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const maxBytes = 2_500_000;
const headers = {'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff'};
const fail = (status, error) => Response.json({error}, {status, headers});
const denied = () => fail(401, '设备凭据无效或已撤销。');
const invalid = () => fail(400, '请检查请求格式。');
const unavailable = () => fail(502, '未能确认账本操作结果，请先刷新核对。');
const hasCredential = text => /qzd_[A-Za-z0-9_-]{43}|sb_secret_[A-Za-z0-9_-]+/.test(text);

async function digestToken(value) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

// Limit streamed bodies as well as requests that supply Content-Length.
async function readBody(req) {
  if (Number(req.headers.get('Content-Length')) > maxBytes) return;
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let bytes = 0, raw = '';
  if (req.body) {
    for await (const chunk of req.body) {
      bytes += chunk.length;
      if (bytes > maxBytes) return;
      raw += decoder.decode(chunk, {stream:true});
    }
  }
  return JSON.parse(raw + decoder.decode());
}

export function dialogHandler({origin, serviceKey, transport = fetch}) {
  return async req => {
    try {
      if (req.method !== 'POST') return fail(405, '仅支持 POST。');
      if (req.headers.has('Origin') || req.headers.has('Sec-Fetch-Site')) {
        return fail(403, '不支持浏览器请求。');
      }
      const url = new URL(req.url);
      if (url.search || url.hash || !/^\/(?:functions\/v1\/)?qz-dialog\/?$/.test(url.pathname)) return invalid();
      if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(req.headers.get('Content-Type') || '')) {
        return fail(415, '仅支持 JSON。');
      }
      // 32 bytes encoded without padding. The final alphabet index has two zero low bits.
      const token = /^Bearer (qzd_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])$/.exec(req.headers.get('Authorization') || '')?.[1];
      if (!token) return denied();
      const expected = req.headers.get('X-Qingzhang-Expected-Owner');
      if (expected !== null && !uuid.test(expected)) return invalid();
      if (!serviceKey || !origin || new URL(origin).protocol !== 'https:') return unavailable();
      let input;
      try { input = await readBody(req); } catch { return invalid(); }
      if (input === undefined) return fail(413, '请求体过大。');
      if (!input?.payload || typeof input.payload !== 'object' ||
          'user_id' in input.payload || 'userId' in input.payload) return invalid();
      const body = JSON.stringify(input);
      const digest = await digestToken(token);
      if (hasCredential(body) || body.includes(digest) || body.includes(serviceKey)) return invalid();

      // Keep all identity state local to this invocation. No incoming headers are forwarded.
      let owner, device, mismatch = false;
      const run = handler(async (operation, params) => {
        const books = operation === 'qz_book_access';
        const write = operation === 'qz_workspace_commit' || books;
        if (write) {
          if (!owner || params.p_owner !== owner || params.p_session !== device) return denied();
        } else if (operation !== 'qz_workspace_read' || owner) return denied();
        const path = books ? '/rest/v1/rpc/qz_book_access'
          : write ? '/rest/v1/rpc/qz_dialog_commit' : '/rest/v1/rpc/qz_dialog_read';
        const auth = new Headers({'Content-Type':'application/json', apikey:serviceKey});
        if (!serviceKey.startsWith('sb_secret_')) auth.set('Authorization', 'Bearer ' + serviceKey);
        const response = await transport(new URL(path, origin).href, {
          method:'POST', headers:auth, body:JSON.stringify({...params, p_digest:digest}),
          redirect:'error', signal:AbortSignal.timeout(15000)
        });
        if (!response.ok || write) return response;
        const snapshot = await response.json();
        if (typeof snapshot?.owner !== 'string' || !uuid.test(snapshot.owner) ||
            typeof snapshot?.sessionId !== 'string' || !uuid.test(snapshot.sessionId) ||
            snapshot.owner.toLowerCase() === snapshot.sessionId.toLowerCase()) {
          return denied();
        }
        if (expected !== null && expected.toLowerCase() !== snapshot.owner.toLowerCase()) {
          mismatch = true;
          return denied();
        }
        owner = snapshot.owner;
        device = snapshot.sessionId;
        return {status:200, ok:true, json:async () => snapshot};
      });

      // The shared handler requires a bearer-shaped marker. Only the digest RPC authenticates it.
      const response = await run(new Request(req.url, {
        method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer dialog'}, body
      }));
      if (mismatch) return fail(403, '设备绑定的账本与预期不符。');
      if (response.status === 401) return denied();
      if (response.status >= 500 || (response.ok && !owner)) return unavailable();
      const text = await response.text();
      if (hasCredential(text) || text.includes(serviceKey) || text.includes(digest) ||
          (device && text.includes(device))) return unavailable();
      const out = new Headers({...headers, 'Content-Type':'application/json'});
      if (response.ok) out.set('X-Qingzhang-Owner', owner);
      return new Response(text, {status:response.status, headers:out});
    } catch {
      return unavailable();
    }
  };
}
