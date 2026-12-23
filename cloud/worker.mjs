/** Same-origin facade. Supabase validates the user's access token on every RPC.
 * No service keys, token persistence in web storage, or general SQL/REST proxy. */
const AUTH = '__Host-qz-auth';
const RESET = '__Host-qz-recovery';
const PKCE = '__Host-qz-pkce';
const TAB = 'X-Qingzhang-Session';
const authActions = ['signup','login','forgot','resend','reset'];
const businessActions=['data','preview','manual','review','account','company','category','classify','book'];
const mutations=businessActions.filter(action=>!['data','preview'].includes(action));
const limit = 16 * 1024;

class Problem extends Error {
  constructor(status,message) { super(message); this.status = status; }
}
const bad = message => { throw new Problem(400,message); };
const expired = () => { throw new Problem(401,'请重新登录。'); };
function answer(data, code=200, cookies=[], session='') {
  const headers = new Headers({
    'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'private, no-store',
    'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer',
    'Cross-Origin-Resource-Policy':'same-origin', 'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"
  });
  if (session) headers.set(TAB,session);
  for (const cookie of cookies) headers.append('Set-Cookie',cookie);
  return new Response(JSON.stringify(data),{status:code,headers});
}
const ok = (...cookies) => answer({ok:true},200,cookies);
const cookie = (name,value='',age=0) => name+'='+value+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+age;
const readCookie = (req,key) => (req.headers.get('Cookie')||'').split(';')
  .map(v=>v.trim()).find(v=>v.startsWith(key+'='))?.slice(key.length+1)||'';

async function body(req,limit=16*1024) {
  if (!/^application\/json(?:;|$)/i.test(req.headers.get('content-type')||'')) bad('请使用 JSON 请求。');
  const tooBig = ()=>{throw new Problem(413,'提交内容过长。');};
  if (Number(req.headers.get('content-length')) > limit) tooBig();
  if (!req.body) bad('请填写表单。');
  const reader=req.body.getReader(), buffer=new Uint8Array(limit);
  let length=0;
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    if (length+value.byteLength>limit) {await reader.cancel();tooBig();}
    buffer.set(value,length);length+=value.byteLength;
  }
  let parsed;
  try {parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,length)));}
  catch {bad('提交格式有误。');}
  if (!parsed || typeof parsed!=='object' || Array.isArray(parsed)) bad('提交格式有误。');
  return parsed;
}
function gateway(env,transport) {
  const base=env.SUPABASE_URL, key=env.SUPABASE_PUBLISHABLE_KEY;
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base) || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
    throw new Problem(503,'云账本尚未配置，请联系站点管理员。');
  }
  return async (path,data,token,method='POST')=>{
    const headers={'Content-Type':'application/json',apikey:key};
    if (token) headers.Authorization='Bearer '+token;
    const result=await transport(base+path,{
      method,headers,body:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(path.startsWith('/functions/')?40000:12000)
    });
    if (result.status===429) throw new Problem(429,'操作频繁，请稍后再试。');
    if (result.status>=500) throw new Problem(502,'云服务暂不可用，请稍后再试。');
    const value=await result.json().catch(()=>null);
    return {value,success:result.ok,status:result.status};
  };
}
async function signOut(send,token,scope='local') {
  // Clear browser cookies even when the upstream session has already expired.
  if (token) await send('/auth/v1/logout?scope='+scope,{},token).catch(()=>{});
}
function sessionCookie(name,data,ttl,marker=crypto.randomUUID()) {
  const access=data?.access_token;
  const seconds=Math.min(Math.floor(Number(data?.expires_in)),ttl);
  if (!/^[A-Za-z0-9_.-]{32,3550}$/.test(access||'') || !(seconds>0)) {
    throw new Problem(502,'未能建立会话，请重新登录。');
  }
  // A non-secret random marker also distinguishes concurrent logins in different tabs.
  return cookie(name,marker+'~'+access,seconds);
}
function getSession(req,name) {
  const value=readCookie(req,name);
  if (!/^[0-9a-f-]{36}~[A-Za-z0-9_.-]{32,3550}$/.test(value)) return {};
  const [marker,token]=value.split('~');
  return {marker,token};
}
function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}
async function beginPkce(action,params) {
  // The purpose is part of the verifier covered by S256. The callback URL
  // and POST body cannot turn a signup exchange into password recovery.
  const purpose=action==='forgot'?'r.':'s.';
  const verifier=purpose+base64url(crypto.getRandomValues(new Uint8Array(32)));
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier));
  params.code_challenge=base64url(new Uint8Array(hash));
  params.code_challenge_method='s256';
  // The latest email request replaces this browser's previous flow.
  return cookie(PKCE,verifier,600);
}
async function authenticate(action,input,req,send,pkce,instant) {
  const {password,type,token_hash}=input;
  const clearFlow=pkce?[cookie(PKCE)]:[];
  if (action==='verify'||action==='exchange') {
    let result,recovery;
    if (action==='exchange') {
      const verifier=readCookie(req,PKCE);
      if (!/^[rs]\.[A-Za-z0-9_-]{43}$/.test(verifier)) bad('请在申请邮件的浏览器打开最新链接。');
      if (typeof input.code!=='string'||!/^[A-Za-z0-9_-]{24,256}$/.test(input.code)) bad('验证链接无效。');
      result=await send('/auth/v1/token?grant_type=pkce',{auth_code:input.code,code_verifier:verifier});
      recovery=verifier.startsWith('r.');
    } else {
      if (!['signup','recovery'].includes(type) || typeof token_hash!=='string' ||
          !/^[A-Za-z0-9_-]{24,256}$/.test(token_hash)) bad('验证链接无效。');
      result=await send('/auth/v1/verify',{type,token_hash});
      recovery=type==='recovery';
    }
    if (!result.success || !result.value?.access_token) bad('链接已失效，请重新申请。');
    if (pkce&&(!result.value.user?.email_confirmed_at||result.value.user.is_anonymous)) {
      await signOut(send,result.value.access_token);
      bad('邮箱尚未验证，请重新申请。');
    }
    if (recovery) {
      const marker=crypto.randomUUID();
      return answer({ok:true},200,[cookie(AUTH),sessionCookie(RESET,result.value,600,marker),...clearFlow],marker);
    }
    await signOut(send,result.value.access_token);
    return ok(cookie(AUTH),cookie(RESET),...clearFlow);
  }
  if (action==='reset' || action==='signup') {
    if (typeof password!=='string'||[...password].length<10||new TextEncoder().encode(password).length>72) {
      bad('密码至少 10 个字符，不能超过 72 个 UTF-8 字节。');
    }
  }
  if (action==='reset') {
    const {token,marker}=getSession(req,RESET);
    if (!token || req.headers.get(TAB)!==marker) bad('验证已过期或已打开其他重置邮件，请重新申请。');
    const r=await send('/auth/v1/user',{password},token,'PUT');
    if (!r.success) bad([401,403].includes(r.status)?'验证已失效，请重新申请。':'请设置不同于原密码且符合安全要求的新密码。');
    await signOut(send,token,'global');
    return ok(cookie(AUTH),cookie(RESET),...clearFlow);
  }
  const email=typeof input.email==='string'?input.email.trim():'';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length>254) bad('请填写有效的邮箱。');
  if (action==='login') {
    if (typeof password!=='string'||!password) bad('请输入密码。');
    const r=await send('/auth/v1/token?grant_type=password',{email,password});
    if (!r.success || !r.value?.user?.email_confirmed_at || r.value.user.is_anonymous) {
      bad(instant?'邮箱或密码有误。':'邮箱或密码有误，或邮箱尚未验证。');
    }
    return ok(sessionCookie(AUTH,r.value,3600),cookie(RESET),...clearFlow);
  }
  if (instant && action==='resend') bad('当前注册无需验证邮箱。');
  const [endpoint,params]={
    signup:['signup',{email,password}],resend:['resend',{type:'signup',email}],forgot:['recover',{email}]
  }[action];
  // Supabase uses the configured project Site URL. Never forward a redirect
  // target, Referer or Host from a client.
  // Supabase auto-confirm returns a session directly. Recovery still uses PKCE.
  const direct=instant && action==='signup';
  const flow=pkce&&!direct?await beginPkce(action,params):null;
  const r=await send('/auth/v1/'+endpoint,params);
  if (action==='signup'&&r.value?.access_token) {
    // Supabase populates email_confirmed_at even when auto-confirm is enabled.
    // Only the explicit server setting may turn a signup into a login.
    if (direct && r.success && r.value.user?.email_confirmed_at && r.value.user.is_anonymous===false) {
      return answer({ok:true,signedIn:true},200,[sessionCookie(AUTH,r.value,3600),cookie(RESET),...clearFlow]);
    }
    await signOut(send,r.value.access_token);
    if (direct) throw new Problem(502,'未能建立登录会话，请尝试登录。');
    throw new Problem(503,'请管理员启用邮箱验证后再开放注册。');
  }
  if (direct) {
    if (r.value?.error_code==='weak_password') bad('请使用更强的密码。');
    if (r.success) throw new Problem(503,'注册设置已变更，请刷新页面并检查邮箱。');
    bad('注册未完成，请检查邮箱和密码。已有账号请直接登录。');
  }
  if (!r.success && !['user_already_exists','email_exists','user_not_found','email_already_confirmed'].includes(r.value?.error_code)) {
    if (r.value?.error_code==='weak_password') bad('请使用更强的密码。');
    bad('暂时无法发送邮件，请稍后重试或联系管理员检查邮件配置。');
  }
  return flow?ok(flow):ok();
}
async function api(req,env,transport) {
  const url=new URL(req.url), action=url.pathname.slice(5);
  const pkce=env.AUTH_EMAIL_MODE==='pkce';
  const isAuth=authActions.includes(action)||action===(pkce?'exchange':'verify');
  if ((!isAuth&&!businessActions.includes(action)&&action!=='logout')||url.search) throw new Problem(404,'接口不存在。');
  if (req.method!==(action==='data'?'GET':'POST')) throw new Problem(405,'请求方式不支持。');
  if (req.headers.get('X-Qingzhang')!=='1' ||
      (req.headers.get('Sec-Fetch-Site')||'same-origin')!=='same-origin' ||
      (req.method==='POST' || req.headers.has('Origin')) && req.headers.get('Origin')!==url.origin) {
    throw new Problem(403,'请从青账站点访问。');
  }
  if (isAuth) {
    const rate=await env.AUTH_LIMIT.limit({key:req.headers.get('CF-Connecting-IP')||'local'});
    if (!rate.success) throw new Problem(429,'操作频繁，请稍后再试。');
    return authenticate(action,await body(req),req,gateway(env,transport),pkce,env.QZ_INSTANT_SIGNUP==='1');
  }
  const {token,marker}=getSession(req,AUTH);
  const expected=req.headers.get(TAB);
  if (token && (expected!==null || action!=='data') && marker!==expected) expired();
  if (action==='logout') {
    if (token) await signOut(gateway(env,transport),token);
    return ok(cookie(AUTH),cookie(RESET),...(pkce?[cookie(PKCE)]:[]));
  }
  if (!token) expired();
  const send=gateway(env,transport);
  const payload=action==='data'?{}:await body(req,['review','classify','book','company'].includes(action)?2400000:limit);
  const r=await send('/functions/v1/qz-ledger',{action,payload},token);
  if ([401,403].includes(r.status)) expired();
  if (!r.success || !r.value) {
    if (r.status===409) throw new Problem(409,'账本已在其他页面更新，请刷新后再提交。');
    if (r.status===400 && r.value?.code==='validation'&&typeof r.value.error==='string') bad(r.value.error.slice(0,180));
    throw new Problem(502,'账本操作失败，请检查数据库配置。');
  }
  return answer(r.value,200,[],marker);
}
export async function handle(req,env,transport=fetch) {
  if (!new URL(req.url).pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
  const response=await apiResponse(req,env,transport);
  if (env.QZ_INSTANT_SIGNUP==='1') response.headers.set('X-Qingzhang-Instant','1');
  return response;
}
async function apiResponse(req,env,transport) {
  try { return await api(req,env,transport); }
  catch (e) {
    const writing=mutations.includes(new URL(req.url).pathname.slice(5));
    if (e instanceof Problem && !(e.status>=500 && writing)) {
      return answer({error:e.message},e.status);
    }
    return answer({error:writing
      ?'保存结果未确认，请刷新账本核对，勿重复录入。':'云服务连接失败，请稍后重试。'},502);
  }
}
export default {fetch(req,env) {return handle(req,env);}};
