import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

const assets=["accounts.css","accounts.js","app.js","art.svg","assistant.css","assistant.js","bill-import.js","books.css","books.js","management.css","management.js","categories.css","categories.js","category-stats.css","category-stats.js","claims.css","claims.js","dues.js","data.js","intake.css","intake.js","rules.css","rules.js","logo.svg","similarity.js","style.css","transfers.css","transfers.js","index.html","cloud.css","cloud.js","confirm.html","confirm.js","plugin.html","plugin.js","plugin.css","tags.css","tags.js","_headers"];
const pair={SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_mock_only'};
const runtime={SUPABASE_URL:'https://zzzzzzzzzzzzzzzzzzzz.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_runtime_only'};
let sequence=0;
function isolated(t){
  const dir=mkdtempSync(join(resolve(tmpdir()),'qz-pages-'));
  t.after(()=>{
    assert.equal(dirname(dir),resolve(tmpdir()));
    assert.ok(dir.startsWith(join(resolve(tmpdir()),'qz-pages-')));
    rmSync(dir,{recursive:true,force:true});
  });
  const dist=join(dir,'dist'),out=join(dir,'.wrangler','pages-release');
  mkdirSync(dist);
  for(const f of assets)writeFileSync(join(dist,f),'fixture '+f);
  for(const f of ['pages.mjs','worker.mjs'])copyFileSync(new URL('../'+f,import.meta.url),join(dir,f));
  return {
    dist,out,
    build(env={},fail=false){
      // Deliberately pass only synthetic variables and never read a project .env.
      const result=spawnSync(process.execPath,['pages.mjs'],{cwd:dir,env,encoding:'utf8'});
      assert.equal(result.status,fail?1:0,result.error?.message||result.stderr);
      if(fail)return;
      return readFileSync(join(out,'_worker.js'),'utf8');
    }
  };
}
async function load(code){
  const url='data:text/javascript;base64,'+Buffer.from(code).toString('base64')+'#'+(++sequence);
  return (await import(url)).default;
}
function auth(worker,env={},ip='192.0.2.1'){
  const request=new Request('https://test.example/api/forgot',{
    method:'POST',headers:{Origin:'https://test.example','X-Qingzhang':'1','Content-Type':'application/json',
      'CF-Connecting-IP':ip}, body:JSON.stringify({email:'synthetic@example.invalid'})
  });
  return worker.fetch(request,env);
}
test('Pages release allows only the approved assets, API routes and a self-contained module',async t=>{
  const {build,out,dist}=isolated(t);
  const code=build({SUPABASE_SERVICE_ROLE_KEY:'do_not_include',SUPABASE_SECRET_KEY:'sb_secret_forbidden'});
  assert.deepEqual(readdirSync(out).sort(),[...assets,'_worker.js','_routes.json'].sort());
  for(const f of assets)assert.equal(readFileSync(join(out,f),'utf8'),'fixture '+f);
  assert.deepEqual(JSON.parse(readFileSync(join(out,'_routes.json'),'utf8')),{version:1,include:['/api/*','/mcp','/oauth/*','/.well-known/*','/plugin','/plugin.html'],exclude:[]});
  assert.doesNotMatch(code,/^\s*import\b|do_not_include|sb_secret_forbidden|process\.env/m);
  const worker=await load(code);
  assert.equal((await auth(worker)).status,503);
  const response=await worker.fetch(new Request('https://test.example/'),{ASSETS:{fetch:()=>new Response('asset')}});
  assert.equal(await response.text(),'asset');
  writeFileSync(join(out,'unknown.txt'),'not allowed');
  build({},true);
  writeFileSync(join(dist,'unknown.txt'),'not allowed');
  build({},true);
});
test('Pages moves only plain plugin links to the runtime issuer and keeps OAuth scoped to it',async t=>{
  const old='https://ledger.pages.dev',site='https://finance.example.org';
  const worker=await load(isolated(t).build({...pair,QZ_PLUGIN_ORIGIN:old}));
  const env={QZ_PLUGIN_ORIGIN:site,ASSETS:{fetch:()=>new Response('static')}};
  const send=(url,method='GET')=>worker.fetch(new Request(url,{method,headers:{'X-Qingzhang':'1'}}),env);
  for(const path of ['/plugin','/plugin.html']){
    const response=await send(old+path);
    assert.equal(response.status,302);
    assert.equal(response.headers.get('Location'),site+'/plugin');
    assert.equal(response.headers.get('Referrer-Policy'),'no-referrer');
    assert.equal(await (await send(site+path)).text(),'static');
    assert.equal((await send(old+path+'?state=test')).headers.get('Location'),null);
    assert.equal((await send(old+path,'POST')).headers.get('Location'),null);
  }
  assert.equal((await send('https://preview.ledger.pages.dev/plugin')).headers.get('Location'),null);
  for(const path of ['/mcp','/oauth/authorize','/api/plugin-session','/.well-known/oauth-authorization-server']){
    assert.equal((await send(old+path)).status,404);
  }
  assert.equal((await send(site+'/api/plugin-session')).status,401);
  assert.equal((await (await send(site+'/.well-known/oauth-authorization-server')).json()).issuer,site);
  assert.equal((await (await send(site+'/.well-known/oauth-protected-resource/mcp')).json()).resource,site+'/mcp');
});
test('Pages uses PKCE with public identifiers and gives the complete runtime pair priority',async t=>{
  const {build}=isolated(t);
  const worker=await load(build({...pair,SUPABASE_SECRET_KEY:'sb_secret_forbidden'}));
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    calls.push([url,init.headers.apikey,JSON.parse(init.body).code_challenge_method]);
    return Response.json({});
  });
  for(const env of [{},runtime]){
    const response=await auth(worker,env);
    assert.equal(response.status,200);
    assert.match(response.headers.get('Set-Cookie'),/__Host-qz-pkce=.*HttpOnly/);
  }
  assert.equal((await auth(worker,{SUPABASE_URL:runtime.SUPABASE_URL})).status,503);
  assert.equal((await auth(worker,{...pair,SUPABASE_PUBLISHABLE_KEY:'sb_secret_forbidden'})).status,503);
  assert.deepEqual(calls,[pair,runtime].map(p=>[p.SUPABASE_URL+'/auth/v1/recover',p.SUPABASE_PUBLISHABLE_KEY,'s256']));
});
test('Pages enables instant signup only for an exact string 1, with runtime priority',async t=>{
  const {build}=isolated(t);
  async function check(worker,env,expected){
    const request=new Request('https://test.example/api/data',{headers:{'X-Qingzhang':'1'}});
    const response=await worker.fetch(request,env);
    assert.equal(response.status,401);
    assert.equal(response.headers.get('X-Qingzhang-Instant'),expected);
  }
  const standard=await load(build(pair));
  await check(standard,{},null);
  await check(standard,{QZ_INSTANT_SIGNUP:'1'},'1');
  await check(await load(build({...pair,QZ_INSTANT_SIGNUP:'0'})),{},null);
  const code=build({...pair,QZ_INSTANT_SIGNUP:'unrecognized_value'});
  assert.doesNotMatch(code,/unrecognized_value/);
  await check(await load(code),{},null);
  const instant=await load(build({...pair,QZ_INSTANT_SIGNUP:'1'}));
  await check(instant,{},'1');
  await check(instant,runtime,'1');
  for(const mode of ['0','true',' 1','',1,true,null]){
    await check(instant,{QZ_INSTANT_SIGNUP:mode},null);
  }
});
test('Pages rejects incomplete configuration, unrelated hosts, private and legacy keys',t=>{
  const {build}=isolated(t);
  for(const override of [
    {SUPABASE_URL:'https://other.example.org'},{SUPABASE_URL:pair.SUPABASE_URL+'/'},
    {SUPABASE_URL:'https://abcdefghijklmnopqrs1.supabase.co'},
    {SUPABASE_PUBLISHABLE_KEY:'sb_secret_forbidden'},{SUPABASE_PUBLISHABLE_KEY:'ey.fake.token'}
  ])build({...pair,...override},true);
  build({SUPABASE_PUBLISHABLE_KEY:pair.SUPABASE_PUBLISHABLE_KEY},true);
});
test('Pages fallback limits each IP to 12 auth calls in a sliding minute within an isolate',async t=>{
  const worker=await load(isolated(t).build(pair));
  let now=100000;
  t.mock.method(Date,'now',()=>now);
  const upstream=t.mock.method(globalThis,'fetch',async()=>Response.json({}));
  for(let i=0;i<12;i++){
    assert.equal((await auth(worker)).status,200);
    now+=100;
  }
  now=159999;
  assert.equal((await auth(worker)).status,429);
  assert.equal((await auth(worker,{},'2001:db8::1')).status,200);
  now=160000;
  assert.equal((await auth(worker)).status,200);
  assert.equal((await auth(worker)).status,429);
  assert.equal(upstream.mock.callCount(),14);
});
