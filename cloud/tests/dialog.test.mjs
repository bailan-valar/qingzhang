import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {dialogHandler} from '../domain/dialog.mjs';

const origin = 'https://project.invalid';
const endpoint = origin + '/functions/v1/qz-dialog';
const readURL = origin + '/rest/v1/rpc/qz_dialog_read';
const commitURL = origin + '/rest/v1/rpc/qz_dialog_commit';
const serviceKey = 'sb_secret_simulated';
const legacy = 'simulated.service.key';
const expectedHeader = 'X-Qingzhang-Expected-Owner';
const ownerHeader = 'X-Qingzhang-Owner';
function device(name) {
  const token = 'qzd_' + randomBytes(32).toString('base64url');
  const digest = createHash('sha256').update(token, 'utf8').digest('hex');
  const snapshot = {owner:randomUUID(), sessionId:randomUUID(), accountEmail:name+'@example.invalid',
    revision:3, records:[['pref', name, {name}]]};
  return {token, digest, snapshot};
}
const a = device('alpha'), b = device('beta');
const entry = {类型:'支出', 日期:'2020-01-02', 金额:'2.50', 账本:'个人支出',
  账户:'现金', 一级分类:'吃', 备注:'测试午餐'};
const payload = {revision:3, entry};
const leaked = [a.token, b.token, a.digest, b.digest, a.snapshot.sessionId, b.snapshot.sessionId,
  serviceKey, legacy, 'simulated private detail'];
const failure = status => Response.json({error:leaked.join(' ')}, {status});

// Stub only outgoing HTTP. The shared workspace handler and business rules run unchanged.
function setup({key = serviceKey,
  read = args => [a,b].find(d => d.digest === args.p_digest)?.snapshot ?? failure(403),
  write = () => ({ok:true, revision:4})} = {}) {
  const calls = [];
  const serve = dialogHandler({origin, serviceKey:key, transport:async (url, init) => {
    const args = JSON.parse(init.body);
    calls.push({url, method:init.method, redirect:init.redirect, headers:Object.fromEntries(init.headers), args});
    const value = await (url === readURL ? read : write)(args);
    return value instanceof Response ? value : Response.json(value);
  }});
  async function send(action = 'data', body = {}, opts = {}) {
    const {method = 'POST', url = endpoint, auth = 'Bearer ' + a.token, raw, headers = {}} = opts;
    const req = new Request(url, {
      method, headers:{'Content-Type':'application/json; charset=utf-8', ...(auth ? {Authorization:auth} : {}), ...headers},
      body:method === 'GET' ? undefined : raw ?? JSON.stringify({action,payload:body})
    });
    const result = await serve(req);
    assert.match(result.headers.get('Cache-Control'), /no-store/);
    assert.equal(result.headers.has('Access-Control-Allow-Origin'), false);
    const owner = result.headers.get(ownerHeader);
    if (!result.ok) assert.equal(owner, null);
    const data = await result.json();
    const response = JSON.stringify([Object.fromEntries(result.headers), data]);
    for (const secret of leaked) assert.equal(response.includes(secret), false);
    return {status:result.status, owner, data};
  }
  return {calls,send};
}

test('dialog rejects browser, URL, malformed authorization and non-JSON requests before RPC', async () => {
  const {send,calls} = setup();
  for (const auth of [null, 'Basic '+a.token, 'Bearer test.jwt.value', 'Bearer '+a.token+'=',
      'Bearer '+a.token.slice(0,-1), 'Bearer '+a.token.slice(0,-1)+'!', 'Bearer  '+a.token]) {
    assert.equal((await send('data', {}, {auth})).status, 401);
  }
  for (const [options,status] of [
    [{method:'GET'},405], [{method:'OPTIONS'},405], [{headers:{Origin:'null'}},403],
    [{headers:{Origin:origin}},403], [{headers:{'Sec-Fetch-Site':'cross-site'}},403],
    [{url:endpoint+'?token='+a.token},400], [{url:endpoint+'/'+a.token},400],
    [{headers:{[expectedHeader]:'invalid'}},400],
    [{headers:{'Content-Type':'text/plain'}},415], [{headers:{'Content-Type':'application/jsonp'}},415],
    [{headers:{'Content-Length':'2500001'}},413], [{raw:'账'.repeat(840000)},413],
    [{raw:'{'},400], [{raw:'null'},400], [{raw:'[]'},400],
    [{raw:'{"action":"data","payload":{},"user_id":"other"}'},400]
  ]) assert.equal((await send('data',{},options)).status,status);
  assert.equal((await send('data',{user_id:b.snapshot.owner})).status,400);
  for (const action of ['qz_dialog_commit','commit','rpc']) assert.equal((await send(action)).status,400);
  assert.equal((await send('manual',{...payload,entry:{...entry,备注:a.token}})).status,400);
  assert.deepEqual(calls,[]);
});

test('only the digest of the full prefixed token reaches the fixed read RPC', async () => {
  for (const key of [serviceKey,legacy]) {
    const {send,calls} = setup({key});
    const result = await send('data',{owner:b.snapshot.owner}, {
      url:origin+'/qz-dialog', headers:{apikey:'untrusted', [ownerHeader]:b.snapshot.owner}
    });
    assert.equal(result.status,200);
    assert.equal(result.owner,a.snapshot.owner);
    assert.equal(result.data.accountEmail,a.snapshot.accountEmail);
    assert.deepEqual(result.data.accountPrefs,[{name:'alpha'}]);
    assert.equal(JSON.stringify(result.data).includes(a.snapshot.owner),false);
    assert.deepEqual(calls,[{url:readURL, method:'POST', redirect:'error', args:{p_digest:a.digest},
      headers:{'content-type':'application/json', apikey:key, ...(key === legacy ? {authorization:'Bearer '+key} : {})}}]);
  }
});

test('owner pinning fails closed before writes, even with a valid device', async () => {
  const {send,calls} = setup();
  for (const action of ['data','preview','manual']) {
    const result = await send(action, action === 'data' ? {} : payload, {headers:{[expectedHeader]:b.snapshot.owner}});
    assert.equal(result.status,403);
    assert.equal(JSON.stringify(result.data).includes(a.snapshot.owner),false);
  }
  assert.equal(calls.length,3);
  assert.ok(calls.every(c => c.url === readURL));
});

test('dialog saves and returns the same account cutoff as the web workspace', async () => {
  let snapshot = a.snapshot;
  const {send} = setup({
    read: () => snapshot,
    write: ({p_changes}) => {
      snapshot = {...snapshot, revision:4, records:p_changes.map(({kind,key,value}) => [kind,key,value])};
      return {ok:true,revision:4};
    },
  });
  const name = '模拟钱包', base = {date:'2020-06-01',time:'15:34',amount:3456};
  const saved = await send('account', {revision:3,name,group:'个人资产',base});
  assert.equal(saved.status,200);
  assert.deepEqual((await send('data')).data.accountBases,[{name,...base}]);
});

test('concurrent reads and writes keep credentials, owner and device tied to the same RPC snapshot', async () => {
  const {send,calls} = setup();
  const results = await Promise.all([[a,b],[b,a]].map(async ([current,other]) => {
    const opts = {auth:'Bearer '+current.token, headers:{[expectedHeader]:current.snapshot.owner}};
    const fake = {...payload,owner:other.snapshot.owner,sessionId:other.snapshot.sessionId,
      p_owner:other.snapshot.owner,p_session:other.snapshot.sessionId,p_changes:[],p_digest:'forged'};
    return [await send('data',{},opts), await send('preview',fake,opts), await send('manual',fake,opts)];
  }));
  assert.equal(calls.filter(c => c.url === readURL).length,6);
  const writes = calls.filter(c => c.url === commitURL);
  assert.equal(writes.length,2);
  for (const [i,d] of [a,b].entries()) {
    const [data,preview,saved] = results[i];
    for (const r of results[i]) {
      assert.equal(r.status,200);
      assert.equal(r.owner,d.snapshot.owner);
    }
    assert.equal(data.data.accountEmail,d.snapshot.accountEmail);
    assert.deepEqual(preview.data,{revision:3});
    assert.equal(saved.data.revision,4);
    const write = writes.find(c => c.args.p_changes[0].key === saved.data.id);
    assert.equal(write.headers.apikey,serviceKey);
    const {p_changes,...ids} = write.args;
    assert.deepEqual(ids,{p_digest:d.digest,p_owner:d.snapshot.owner,p_session:d.snapshot.sessionId,
      p_action:'manual',p_revision:3});
    assert.equal(p_changes.length,1);
    assert.equal(p_changes[0].kind,'ledger');
    assert.equal(p_changes[0].value.amount,250);
    assert.equal(p_changes[0].value.source,'手动记账');
    assert.equal(JSON.stringify(calls).includes(d.token),false);
  }
});

test('revoked or incomplete device identities and private upstream failures never authorize a write', async () => {
  for (const [read,status] of [
    [() => failure(403),401], [() => failure(500),502], [() => null,401],
    [() => ({...a.snapshot,owner:'bad'}),401], [() => ({...a.snapshot,sessionId:null}),401],
    [() => {throw Error(leaked.join(' '));},502]
  ]) {
    const {send,calls} = setup({read});
    assert.equal((await send('manual',payload)).status,status);
    assert.deepEqual(calls.map(c => c.url),[readURL]);
  }
  for (const [write,status] of [[() => failure(403),401],[() => failure(500),502],[() => ({conflict:true}),409]]) {
    const {send,calls} = setup({write});
    assert.equal((await send('manual',payload)).status,status);
    assert.deepEqual(calls.map(c => c.url),[readURL,commitURL]);
  }
});

test('version conflicts and validation failures never commit, embedded credentials are never echoed', async () => {
  const {send,calls} = setup();
  assert.equal((await send('manual',{...payload,revision:1})).status,409);
  assert.equal((await send('manual',{...payload,entry:{...entry,金额:'-1'}})).status,400);
  assert.deepEqual(calls.map(c => c.url),[readURL,readURL]);
  for (const secret of [a.token,a.digest,a.snapshot.sessionId,serviceKey]) {
    const bad = setup({read:() => ({...a.snapshot,records:[['pref','test',{alias:secret}]]})});
    assert.equal((await bad.send()).status,502);
  }
});
