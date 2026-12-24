import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { handle } from '../worker.mjs';

const origin = 'https://qingzhang.example';
const base = 'https://fixture.supabase.co';
const key = 'sb_publishable_test_only';
const credentials = {email:'user@example.test', password:'test-passphrase'};
const auth = '__Host-qz-auth';
const recovery = '__Host-qz-recovery';
const pkce = '__Host-qz-pkce';
const tab = 'X-Qingzhang-Session';
const ticket = '22222222-2222-4222-8222-222222222222';
const token_hash = 'verification'.repeat(3);
const session = {
  user:{email_confirmed_at:'2026-01-01T00:00:00Z',is_anonymous:false},
  access_token:'mock_access_token_'.repeat(3), refresh_token:'never_in_output', expires_in:7200
};
const bearer = 'Bearer ' + session.access_token;
const endpoint = '/functions/v1/qz-ledger';
const mutations = ['manual','review','account','book','category','classify','company','import','rule','tag','tagging'];

// Inject a queue of responses. Record calls for assertions outside the Worker's
// error handler, including logout calls whose transport errors are ignored.
function fixture(...replies) {
  const calls = [], limits = [];
  const env = {
    SUPABASE_URL:base, SUPABASE_PUBLISHABLE_KEY:key,
    AUTH_LIMIT:{async limit(input) { limits.push(input); return {success:true}; }}
  };
  async function transport(url, options) {
    const {method, headers, body, redirect} = options;
    calls.push({url, method, headers, payload:JSON.parse(body), redirect});
    const reply = replies.shift();
    if (reply === undefined) throw Error('Unexpected Supabase call');
    if (reply instanceof Error) throw reply;
    return reply instanceof Response ? reply : Response.json(reply);
  }
  async function request(action, payload, {headers={}, method, raw}={}) {
    const verb = method ?? (action==='data' ? 'GET' : 'POST');
    const inputHeaders = {...(verb==='POST' ? {Origin:origin} : {}),'Sec-Fetch-Site':'same-origin','X-Qingzhang':'1',
      'Content-Type':'application/json; charset=utf-8',...headers};
    for (const key of Object.keys(inputHeaders)) if (inputHeaders[key] === undefined) delete inputHeaders[key];
    const req = new Request(origin+'/api/'+action, {
      method:verb,
      headers:inputHeaders,
      body:raw ?? JSON.stringify(payload)
    });
    const res = await handle(req,env,transport);
    assert.match(res.headers.get('Cache-Control'), /no-store/);
    assert.equal(res.headers.get('Cross-Origin-Resource-Policy'),'same-origin');
    const data = await res.json();
    assert.ok(!JSON.stringify(data).includes(session.access_token));
    assert.ok(!JSON.stringify(data).includes(session.refresh_token));
    assert.ok(!JSON.stringify(data).includes(credentials.password));
    return {status:res.status, headers:res.headers, cookies:res.headers.getSetCookie(), data};
  }
  return {calls, limits, env, request};
}

function checkCall(call, path, payload, authorization, method='POST') {
  assert.equal(call.url,base+path);
  assert.equal(call.method,method);
  assert.equal(call.headers.apikey,key);
  assert.equal(call.headers.Authorization,authorization);
  assert.equal(call.redirect,'error');
  assert.deepEqual(call.payload,payload);
}

function checkCookie(result, name, seconds) {
  const matching = result.cookies.filter(value => value.startsWith(name+'='));
  assert.equal(matching.length,1);
  const [pair,...attributes] = matching[0].split('; ');
  for (const flag of ['Secure','HttpOnly','SameSite=Strict','Path=/','Max-Age='+seconds]) {
    assert.ok(attributes.includes(flag),flag);
  }
  assert.doesNotMatch(matching[0],/domain=/i);
  if (!seconds) assert.equal(pair,name+'=');
  else {
    const [marker, token] = pair.slice(name.length+1).split('~');
    assert.match(marker,/^[0-9a-f-]{36}$/);
    assert.equal(token,session.access_token);
  }
  return pair;
}

function checkSignedOut(result) {
  assert.equal(result.status,200);
  assert.deepEqual(result.data,{ok:true});
  checkCookie(result,auth,0);
  checkCookie(result,recovery,0);
}

for (const [action, endpoint, expected, code] of [
  ['signup','signup',credentials,'user_already_exists'],
  ['resend','resend',{email:credentials.email,type:'signup'},'email_already_confirmed'],
  ['forgot','recover',{email:credentials.email},'user_not_found']
]) {
  test(action+' sends only required fields and conceals account existence', async () => {
    const {request,calls} = fixture({},Response.json({error_code:code},{status:422}));
    const input = {...credentials,email:' '+credentials.email+' ',type:'other',redirect_to:origin};
    for (let i=0; i<2; i++) {
      const result = await request(action,input);
      assert.equal(result.status,200);
      assert.deepEqual(result.data,{ok:true});
      assert.deepEqual(result.cookies,[]);
      checkCall(calls[i],'/auth/v1/'+endpoint,expected);
    }
    assert.equal(calls.length,2);
  });
}

test('signup refuses an auto-confirmed session and revokes it', async () => {
  const {request,calls} = fixture(session,{});
  const result = await request('signup',credentials);
  assert.equal(result.status,503);
  assert.deepEqual(result.cookies,[]);
  checkCall(calls[1],'/auth/v1/logout?scope=local',{},bearer);
});

// PKCE is opt-in. These checks exercise the Auth wire protocol independently
// from the optional browser test and never send a request outside this process.
function pkceFixture(...replies) {
  const f=fixture(...replies);
  f.env.AUTH_EMAIL_MODE='pkce';
  return f;
}
function instantFixture(...replies) {
  const f=pkceFixture(...replies);
  f.env.QZ_INSTANT_SIGNUP='1';
  return f;
}
test('instant signup signs in using only a Supabase session and clears old recovery state',async()=>{
  const {request,calls}=instantFixture(session,{ledger:[]});
  const first=await request('data');
  assert.equal(first.status,401);
  assert.equal(first.headers.get('X-Qingzhang-Instant'),'1');
  const result=await request('signup',{...credentials,code_challenge:'client',redirect_to:origin});
  checkCall(calls[0],'/auth/v1/signup',credentials);
  assert.equal(result.status,200);
  assert.deepEqual(result.data,{ok:true,signedIn:true});
  assert.equal(result.cookies.length,3);
  checkCookie(result,recovery,0);
  checkCookie(result,pkce,0);
  const Cookie=checkCookie(result,auth,3600);
  const data=await request('data',undefined,{headers:{Cookie}});
  assert.equal(data.status,200);
  assert.deepEqual(data.data,{ledger:[]});
  checkCall(calls[1],endpoint,{action:'data',payload:{}},bearer);
});
test('instant signup rejects anonymous or incomplete sessions and never opens an existing account',async()=>{
  for(const [reply,status] of [
    [{...session,user:{...session.user,is_anonymous:true}},502],
    [{...session,user:{is_anonymous:false,email_confirmed_at:null}},502],
    [{...session,access_token:'too-short'},502],
    [{},503],
    [Response.json({error_code:'user_already_exists'},{status:422}),400],
    [Response.json({error_code:'weak_password'},{status:422}),400],
    [Response.json({error_code:'signup_disabled'},{status:403}),400]
  ]){
    const {request,calls}=instantFixture(reply,{});
    const res=await request('signup',credentials);
    assert.equal(res.status,status);
    assert.equal(res.data.signedIn,undefined);
    assert.deepEqual(res.cookies,[]);
    assert.ok(!calls.some(call=>call.url.includes('grant_type=password')));
    if(reply.user && (!reply.user.email_confirmed_at || reply.user.is_anonymous))
      checkCall(calls[1],'/auth/v1/logout?scope=local',{},bearer);
  }
});
test('instant signup keeps recovery verification and disables signup mail resends',async()=>{
  const {request,calls}=instantFixture({});
  assert.equal((await request('resend',credentials)).status,400);
  assert.equal((await request('reset',credentials)).status,400);
  assert.equal((await request('signup',{...credentials,password:'short'})).status,400);
  assert.equal(calls.length,0);
  const response=await request('forgot',credentials);
  checkFlow(response,calls[0],'recover',{email:credentials.email});
});
test('a client cannot enable instant signup by sending its own header or payload',async()=>{
  const {request,calls}=pkceFixture(session,{});
  const res=await request('signup',{...credentials,QZ_INSTANT_SIGNUP:'1'},{
    headers:{'X-Qingzhang-Instant':'1'}
  });
  assert.equal(res.status,503);
  assert.equal(res.headers.get('X-Qingzhang-Instant'),null);
  assert.deepEqual(res.cookies,[]);
  checkCall(calls[1],'/auth/v1/logout?scope=local',{},bearer);
});
function checkFlow(result, call, endpoint, expected) {
  assert.equal(result.status,200);
  assert.deepEqual(result.data,{ok:true});
  assert.equal(result.headers.get(tab),null);
  assert.equal(result.cookies.length,1);
  const [Cookie,...flags]=result.cookies[0].split('; ');
  assert.ok(Cookie.startsWith(pkce+'='));
  assert.deepEqual(flags.sort(),['HttpOnly','Max-Age=600','Path=/','SameSite=Strict','Secure']);
  const verifier=Cookie.slice(pkce.length+1);
  assert.match(verifier, endpoint==='recover' ? /^r\.[A-Za-z0-9_-]{43}$/ : /^s\.[A-Za-z0-9_-]{43}$/);
  const challenge=createHash('sha256').update(verifier).digest('base64url');
  checkCall(call,'/auth/v1/'+endpoint,{...expected,code_challenge:challenge,code_challenge_method:'s256'});
  assert.equal(call.headers.Referer,undefined);
  assert.equal(call.headers.Origin,undefined);
  assert.ok(!JSON.stringify(call).includes(verifier));
  return {Cookie,verifier};
}
for (const [action,endpoint,payload,code] of [
  ['signup','signup',credentials,'user_already_exists'],
  ['resend','resend',{type:'signup',email:credentials.email},'email_already_confirmed'],
  ['forgot','recover',{email:credentials.email},'user_not_found']
]) {
  test('PKCE '+action+' uses fresh S256 challenges, a private verifier and only the configured Site URL', async()=>{
    const {request,calls}=pkceFixture({},Response.json({error_code:code},{status:422}));
    const input={...credentials,type:'recovery',redirect_to:'https://other.example/',code_challenge:'client',code_challenge_method:'plain'};
    const first=checkFlow(await request(action,input),calls[0],endpoint,payload);
    const second=checkFlow(await request(action,input),calls[1],endpoint,payload);
    assert.notEqual(first.verifier,second.verifier);
  });
}
test('PKCE signup cannot become recovery through callback data and still needs login',async()=>{
  const {request,calls}=pkceFixture({},session,{});
  const {Cookie,verifier}=checkFlow(await request('signup',credentials),calls[0],'signup',credentials);
  const verified=await request('exchange',{code:ticket,type:'recovery',code_verifier:'client'},{headers:{Cookie}});
  checkSignedOut(verified);
  checkCookie(verified,pkce,0);
  assert.equal(verified.headers.get(tab),null);
  checkCall(calls[1],'/auth/v1/token?grant_type=pkce',{auth_code:ticket,code_verifier:verifier});
  checkCall(calls[2],'/auth/v1/logout?scope=local',{},bearer);
});
test('PKCE recovery keeps the token HttpOnly and permits only a tab-bound password change',async()=>{
  const {request,calls}=pkceFixture({},session,{},{});
  const {Cookie,verifier}=checkFlow(await request('forgot',credentials),calls[0],'recover',{email:credentials.email});
  const verified=await request('exchange',{code:ticket,type:'signup'},{headers:{Cookie}});
  checkCall(calls[1],'/auth/v1/token?grant_type=pkce',{auth_code:ticket,code_verifier:verifier});
  assert.deepEqual(verified.data,{ok:true});
  checkCookie(verified,auth,0);
  checkCookie(verified,pkce,0);
  const headers={Cookie:checkCookie(verified,recovery,600),[tab]:verified.headers.get(tab)};
  assert.equal((await request('data',undefined,{headers})).status,401);
  assert.equal((await request('reset',credentials,{headers:{Cookie:headers.Cookie}})).status,400);
  assert.equal((await request('exchange',{code:ticket},{headers})).status,400);
  checkSignedOut(await request('reset',credentials,{headers}));
  checkCall(calls[2],'/auth/v1/user',{password:credentials.password},bearer,'PUT');
  checkCall(calls[3],'/auth/v1/logout?scope=global',{},bearer);
});
test('PKCE exchange is same-origin, rate limited, and requires both the code and verifier',async()=>{
  const {request,calls,env}=pkceFixture();
  const headers={Cookie:pkce+'=r.'+'X'.repeat(43)};
  const body={code:ticket};
  assert.equal((await fixture().request('exchange',body,{headers})).status,404);
  assert.equal((await request('verify',{type:'signup',token_hash})).status,404);
  assert.equal((await request('exchange',body,{headers:{...headers,Origin:'https://other.example'}})).status,403);
  assert.equal((await request('exchange',body)).status,400);
  assert.equal((await request('exchange',body,{headers:{Cookie:pkce+'=invalid'}})).status,400);
  for (const code of ['',ticket+'%20',ticket+'=',ticket+'&type=recovery',[ticket]]) {
    assert.equal((await request('exchange',{code},{headers})).status,400);
  }
  env.AUTH_LIMIT.limit=async()=>({success:false});
  assert.equal((await request('exchange',body,{headers})).status,429);
  assert.deepEqual(calls,[]);
});
test('PKCE rejects expired codes and unverified or anonymous sessions without setting cookies',async()=>{
  for (const reply of [Response.json({},{status:400}),{}, {...session,user:{}},
    {...session,user:{...session.user,is_anonymous:true}}]) {
    const {request}=pkceFixture({},reply,{});
    const started=await request('forgot',credentials);
    const result=await request('exchange',{code:ticket},{headers:{Cookie:started.cookies[0].split(';')[0]}});
    assert.equal(result.status,400);
    assert.deepEqual(result.cookies,[]);
  }
});

test('signup verification requires a separate login', async () => {
  const {request,calls} = fixture(session,{});
  const input = {type:'signup',token_hash};
  checkSignedOut(await request('verify',input));
  checkCall(calls[0],'/auth/v1/verify',input);
  checkCall(calls[1],'/auth/v1/logout?scope=local',{},bearer);
});

test('recovery session can only reset a password, then revokes all sessions', async () => {
  const {request,calls} = fixture(session,{},new Response(null,{status:204}));
  const input = {type:'recovery',token_hash};
  const verified = await request('verify',input);
  assert.equal(verified.status,200);
  checkCall(calls[0],'/auth/v1/verify',input);
  checkCookie(verified,auth,0);
  const Cookie = checkCookie(verified,recovery,600);
  const headers = {Cookie,[tab]:verified.headers.get(tab)};
  assert.equal(headers[tab],Cookie.split('=')[1].split('~')[0]);
  assert.equal((await request('data',undefined,{headers})).status,401);
  assert.equal((await request('reset',credentials)).status,400);
  assert.equal((await request('reset',credentials,{headers:{Cookie}})).status,400);
  const stale = await request('reset',credentials,{headers:{Cookie,[tab]:ticket}});
  assert.equal(stale.status,400);
  assert.deepEqual(stale.cookies,[]);
  assert.equal(calls.length,1);
  checkSignedOut(await request('reset',credentials,{headers}));
  checkCall(calls[1],'/auth/v1/user',{password:credentials.password},bearer,'PUT');
  checkCall(calls[2],'/auth/v1/logout?scope=global',{},bearer);
  assert.equal(calls.length,3);
});

test('expired verification and recovery do not create a session or complete reset', async () => {
  const {request,calls} = fixture(Response.json({},{status:403}),session,Response.json({},{status:401}));
  const input = {type:'recovery',token_hash};
  const failed = await request('verify',input);
  assert.equal(failed.status,400);
  assert.deepEqual(failed.cookies,[]);
  const verified = await request('verify',input);
  const headers = {Cookie:checkCookie(verified,recovery,600),[tab]:verified.headers.get(tab)};
  const reset = await request('reset',credentials,{headers});
  assert.equal(reset.status,400);
  assert.deepEqual(reset.cookies,[]);
  assert.equal(calls.length,3);
});

test('confirmed login issues only the HttpOnly access cookie, with bounded lifetime', async () => {
  for (const ttl of [120,7200]) {
    const {request,calls} = fixture({...session,expires_in:ttl});
    const result = await request('login',credentials);
    checkCall(calls[0],'/auth/v1/token?grant_type=password',credentials);
    assert.equal(result.status,200);
    assert.deepEqual(result.data,{ok:true});
    assert.equal(result.cookies.length,2);
    checkCookie(result,auth,Math.min(ttl,3600));
    checkCookie(result,recovery,0);
    assert.equal(result.headers.get(tab),null);
  }
});

test('failed login, anonymous and unverified accounts, and unusable sessions set no cookies', async () => {
  for (const [response,status] of [
    [Response.json({message:'private detail'},{status:400}),400],
    [{...session,user:{email_confirmed_at:null}},400],
    [{...session,user:{...session.user,is_anonymous:true}},400],
    [{...session,access_token:'too-short'},502],
    [{...session,expires_in:0},502]
  ]) {
    const result = await fixture(response).request('login',credentials);
    assert.equal(result.status,status);
    assert.deepEqual(result.cookies,[]);
    assert.doesNotMatch(result.data.error,/private detail/);
  }
});

test('data, preview and manual use the same function with a revision and the user session', async () => {
  const snapshot = {ledger:[],revision:1}, payload = {revision:1,entry:{类型:'支出'}};
  const saved = {ok:true,revision:2,id:'QZ-synthetic'};
  const {request,calls,limits} = fixture(session,snapshot,{revision:1},saved);
  const login = await request('login',credentials);
  const headers = {Cookie:checkCookie(login,auth,3600)};
  const data = await request('data',undefined,{headers});
  assert.deepEqual(data.data,snapshot);
  headers[tab] = data.headers.get(tab);
  assert.equal(headers[tab],headers.Cookie.split('=')[1].split('~')[0]);
  const preview = await request('preview',payload,{headers});
  assert.deepEqual(preview.data,{revision:1});
  const entry = {...payload,confirmDuplicate:false};
  const commit = await request('manual',entry,{headers});
  assert.deepEqual(commit.data,saved);
  assert.equal(preview.headers.get(tab),headers[tab]);
  assert.equal(commit.headers.get(tab),headers[tab]);
  checkCall(calls[1],endpoint,{action:'data',payload:{}},bearer);
  checkCall(calls[2],endpoint,{action:'preview',payload},bearer);
  checkCall(calls[3],endpoint,{action:'manual',payload:entry},bearer);
  assert.equal(limits.length,1);
});

test('switching sessions blocks stale tabs from reading, writing or logging out the new account', async () => {
  const {request,calls} = fixture(session,{},session);
  const first = checkCookie(await request('login',credentials),auth,3600);
  const data = await request('data',undefined,{headers:{Cookie:first}});
  const Cookie = checkCookie(await request('login',credentials),auth,3600);
  assert.notEqual(Cookie,first);
  for (const action of ['data','preview',...mutations,'logout']) {
    const payload = action==='data' ? undefined : {revision:1};
    const stale = await request(action,payload,{headers:{Cookie,[tab]:data.headers.get(tab)}});
    assert.equal(stale.status,401);
    assert.deepEqual(stale.cookies,[]);
    if (action!=='data') assert.equal((await request(action,payload,{headers:{Cookie}})).status,401);
  }
  assert.equal(calls.length,3);
});

const signedIn = {Cookie:auth+'='+ticket+'~'+session.access_token,[tab]:ticket};
test('logout clears local cookies even if the upstream session is unavailable', async () => {
  const {request,calls} = fixture(new Error('offline'));
  checkSignedOut(await request('logout',{},{headers:signedIn}));
  checkCall(calls[0],'/auth/v1/logout?scope=local',{},bearer);
  checkSignedOut(await request('logout',{}));
  assert.equal(calls.length,1);
});

test('only known same-origin routes and methods can reach the gateway', async () => {
  const {request,calls,limits} = fixture();
  for (const headers of [{Origin:''},{Origin:'https://other.example'},{'Sec-Fetch-Site':'cross-site'},{'X-Qingzhang':''}]) {
    assert.equal((await request('login',credentials,{headers})).status,403);
    assert.equal((await request('data',undefined,{headers:{...signedIn,...headers}})).status,403);
  }
  assert.equal((await request('data?token=unknown')).status,404);
  assert.equal((await request('review',{})).status,401);
  assert.equal((await request('login',undefined,{method:'GET'})).status,405);
  assert.equal((await request('data',{},{method:'POST'})).status,405);
  assert.equal((await request('data')).status,401);
  for (const action of ['commit','stage','activate','status','proof']) {
    assert.equal((await request(action,{ticket},{headers:signedIn})).status,404);
  }
  assert.deepEqual(calls,[]);
  assert.deepEqual(limits,[]);
});

test('in-app webviews with a missing or null Origin still pass with the custom CSRF header', async () => {
  for (const headers of [
    {Origin:undefined}, {Origin:'null'}, {'Sec-Fetch-Site':undefined},
    {'Sec-Fetch-Site':'none'}, {Origin:'null','Sec-Fetch-Site':undefined},
  ]) {
    const {request,calls} = fixture(session);
    const result = await request('login',credentials,{headers});
    assert.equal(result.status,200,JSON.stringify(headers));
    assert.equal(calls.length,1);
  }
  // An explicit conflicting Origin or cross-site signal is still refused.
  for (const headers of [{Origin:'https://other.example'},{'Sec-Fetch-Site':'cross-site'},{'X-Qingzhang':undefined}]) {
    const {request,calls} = fixture();
    assert.equal((await request('login',credentials,{headers})).status,403,JSON.stringify(headers));
    assert.deepEqual(calls,[]);
  }
});

test('auth is rate limited by client IP before sending to Supabase', async () => {
  const {env,calls,request} = fixture();
  const limits = [];
  env.AUTH_LIMIT.limit = async input => { limits.push(input); return {success:false}; };
  const ip = '192.0.2.1';
  for (const action of ['signup','login','forgot','resend','verify','reset']) {
    const result = await request(action,{},{headers:{'CF-Connecting-IP':ip}});
    assert.equal(result.status,429);
    assert.deepEqual(limits.at(-1),{key:ip});
  }
  assert.deepEqual(calls,[]);
});

test('invalid inputs, malformed JSON and excess UTF-8 bytes are rejected locally', async () => {
  const {request,calls} = fixture();
  for (const [action,payload] of [
    ['signup',{...credentials,password:'short'}],['signup',{...credentials,password:'字'.repeat(25)}],
    ['forgot',{email:'invalid'}],['login',{email:credentials.email}],
    ['verify',{type:'unknown',token_hash}],['verify',{type:'signup',token_hash:'short'}],
    ['verify',{type:'recovery',token_hash:[token_hash]}]
  ]) assert.equal((await request(action,payload)).status,400);
  for (const raw of ['{','[]','null',new Uint8Array([0xff])]) {
    assert.equal((await request('login',undefined,{raw})).status,400);
  }
  assert.equal((await request('signup',credentials,{headers:{'Content-Type':'text/plain'}})).status,400);
  assert.equal((await request('signup',credentials,{headers:{'Content-Length':'16385'}})).status,413);
  const large = {...credentials,extra:'字'.repeat(6000)};
  assert.equal((await request('login',large)).status,413);
  assert.equal((await request('preview',large,{headers:signedIn})).status,413);
  assert.deepEqual(calls,[]);
});

test('only batch operations accept larger payloads, with an upper size limit', async () => {
  const large={revision:1,changes:[{note:'示例'.repeat(3000)}]};
  for(const action of mutations){
    const {request,calls}=fixture({ok:true,revision:2});
    const result=await request(action,large,{headers:signedIn});
    if(['review','classify','book','company','import','tagging'].includes(action)){
      assert.equal(result.status,200);
      checkCall(calls[0],endpoint,{action,payload:large},bearer);
      const headers={...signedIn,'Content-Length':'2400001'};
      assert.equal((await request(action,large,{headers})).status,413);
      assert.equal(calls.length,1);
    }else{
      assert.equal(result.status,413);
      assert.deepEqual(calls,[]);
    }
  }
});

test('signup counts Unicode characters for the minimum and UTF-8 bytes for the maximum', async () => {
  const {request,calls} = fixture({},{});
  assert.equal((await request('signup',{...credentials,password:'🍵'.repeat(9)})).status,400);
  for (const password of ['🍵'.repeat(10),'字'.repeat(24)]) {
    const input = {...credentials,password};
    assert.equal((await request('signup',input)).status,200);
    checkCall(calls.at(-1),'/auth/v1/signup',input);
  }
  assert.equal(calls.length,2);
});

test('configuration errors fail closed and upstream details remain private', async () => {
  for (const override of [{SUPABASE_PUBLISHABLE_KEY:'wrong_kind'},{SUPABASE_URL:'https://other.example'}]) {
    const {env,request,calls} = fixture();
    Object.assign(env,override);
    assert.equal((await request('login',credentials)).status,503);
    assert.deepEqual(calls,[]);
  }
  for (const [status,expected] of [[401,401],[403,401],[429,429],[400,502],[503,502]]) {
    const {request} = fixture(Response.json({message:'private detail'},{status}));
    const result = await request('data',undefined,{headers:signedIn});
    assert.equal(result.status,expected);
    assert.doesNotMatch(result.data.error,/private detail/);
  }
});

test('preview shows bounded validation errors and stale revisions require a refresh', async () => {
  const message = '需核对'.repeat(100);
  const {request} = fixture(Response.json({code:'validation',error:message},{status:400}),
    Response.json({error:'private detail'},{status:409}));
  const preview = await request('preview',{},{headers:signedIn});
  assert.equal(preview.status,400);
  assert.equal(preview.data.error,message.slice(0,180));
  const conflict=await request('book',{revision:1},{headers:signedIn});
  assert.equal(conflict.status,409);
  assert.match(conflict.data.error,/刷新/);
  assert.doesNotMatch(conflict.data.error,/private detail/);
});

test('no mutation retries after uncertain writes or exposes upstream errors', async () => {
  for(const action of mutations){
    const {request,calls}=fixture(new Error('offline'),Response.json({error:'private detail'},{status:500}));
    const payload={revision:1};
    for(let i=0;i<2;i++){
      const result = await request(action,payload,{headers:signedIn});
      assert.equal(result.status,502);
      assert.match(result.data.error,/勿重复/);
      assert.doesNotMatch(result.data.error,/private detail/);
      assert.equal(calls.length,i+1);
      checkCall(calls[i],endpoint,{action,payload},bearer);
    }
  }
});
