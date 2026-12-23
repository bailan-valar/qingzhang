// A disposable database, a local Auth double and a private Chromium profile.
// No external services, real user files, Supabase keys or local ledger are used.
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,readFileSync,mkdirSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {handle} from '../worker.mjs';
import {isolatedPG} from './database.mjs';

const user='00000000-0000-4000-8000-000000000001';
const user2='00000000-0000-4000-8000-000000000002';
const email='reader@example.invalid', other='other@example.invalid';
const password='local-Only-1223', secondPassword='replace-Test-1223';
const json=(obj,status=200)=>Response.json(obj,{status});
const bytes=value=>Buffer.from(value,'utf8').toString('hex');
const textValue=value=>"convert_from(decode('"+bytes(value)+"','hex'),'UTF8')";
const assets=new URL('../dist/',import.meta.url);
const allowed=readFileSync(new URL('_headers',assets),'utf8').trim().split('\n').slice(1);
const resultDir=new URL('../test-results/',import.meta.url);
const instant=process.argv.includes('--instant');
const pkce=instant||process.argv.includes('--pkce');
const env={
  QZ_INSTANT_SIGNUP:instant?'1':undefined,
  AUTH_EMAIL_MODE:pkce?'pkce':undefined,
  SUPABASE_URL:'https://isolated.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_simulated',
  AUTH_LIMIT:{limit:async()=>({success:true})},
  ASSETS:{fetch(req){
    let name=new URL(req.url).pathname.slice(1)||'index.html';
    if (name==='confirm') name='confirm.html';
    if(!/^[a-z]+\.(js|html|css|svg)$/.test(name)||!existsSync(new URL(name,assets)))return new Response(null,{status:404});
    const headers=new Headers();
    for (const entry of allowed) {
      const n=entry.indexOf(':'); headers.set(entry.slice(0,n).trim(),entry.slice(n+1).trim());
    }
    headers.set('Content-Type',({html:'text/html',js:'text/javascript',css:'text/css',svg:'image/svg+xml'})[name.split('.')[1]]+'; charset=utf-8');
    return new Response(readFileSync(new URL(name,assets)),{headers});
  }}
};

function fakeAuth(sql) {
  const states=new Map([[other,{password,id:user2,verified:true}]]);
  const sessions=new Map(), mailbox=new Map();
  sql("insert into auth.users(id,email,email_confirmed_at) values ('"+user2+"','"+other+"',now())");
  const sendLink=(type,address,data)=>{
    const key=randomUUID();
    if(pkce){
      assert.equal(data.code_challenge_method,'s256');
      assert.match(data.code_challenge,/^[A-Za-z0-9_-]{43}$/);
    }
    mailbox.set(key,{type,address,challenge:data.code_challenge});
  };
  const session=account=>{
    const token=randomUUID();
    sql("insert into auth.sessions(id,user_id) values ('"+token+"','"+account.id+"')");
    sessions.set(token,account);
    return json({access_token:token,expires_in:3600,user:{id:account.id,email:account.id===user?email:other,
      email_confirmed_at:new Date().toISOString(),is_anonymous:false}});
  };
  const transport=async (url,opts)=>{
    const path=new URL(url).pathname;
    const data=JSON.parse(opts.body);
    const account=states.get(data.email);
    const token=opts.headers.Authorization?.slice(7);
    const current=sessions.get(token);
    if(path==='/auth/v1/signup'&&instant){
      assert.equal(data.code_challenge,undefined);
      assert.equal(data.code_challenge_method,undefined);
      if(account)return json({error_code:'user_already_exists'},422);
    }
    if(path==='/auth/v1/signup' && data.email===email && !account) {
      states.set(email,{id:user,verified:instant,password:data.password});
      sql("insert into auth.users(id,email,email_confirmed_at) values ('"+user+"','"+email+"',"+(instant?'now()':'null')+")");
      if(instant)return session(states.get(email));
      sendLink('signup',email,data);
      return json({});
    }
    if(pkce&&path==='/auth/v1/token'&&new URL(url).searchParams.get('grant_type')==='pkce'){
      const letter=mailbox.get(data.auth_code);
      if(!letter||createHash('sha256').update(data.code_verifier).digest('base64url')!==letter.challenge)return json({},400);
      mailbox.delete(data.auth_code);
      const member=states.get(letter.address);
      member.verified=true;
      sql("update auth.users set email_confirmed_at=now() where id='"+member.id+"'");
      return session(member);
    }
    if(path==='/auth/v1/token')return account?.verified&&account.password===data.password?session(account):json({},400);
    if(path==='/auth/v1/verify') {
      const letter=mailbox.get(data.token_hash);
      if (!letter||letter.type!==data.type) return json({},400);
      mailbox.delete(data.token_hash);
      const member=states.get(letter.address);
      member.verified=true;
      sql("update auth.users set email_confirmed_at=now() where id='"+member.id+"'");
      return session(member);
    }
    if(path==='/auth/v1/recover'||path==='/auth/v1/resend') {
      if(account)sendLink(path.endsWith('resend')?'signup':'recovery',data.email,data);
      return json({});
    }
    if(!current)return json({},401);
    if(path==='/auth/v1/logout'){
      sql("delete from auth.sessions where id='"+token+"'");
      sessions.delete(token);return new Response(null,{status:204});
    }
    if(path==='/auth/v1/user'&&opts.method==='PUT'){current.password=data.password;return json({});}
    const rpc=path.split('/').pop();
    if(!['qz_data','qz_preview','qz_commit'].includes(rpc))return json({},404);
    const arg=rpc==='qz_data'?'':rpc==='qz_preview'?textValue(JSON.stringify(data.payload))+'::jsonb':textValue(data.ticket)+'::uuid';
    try{
      return json(JSON.parse(sql("begin; set local role authenticated; set local request.jwt.claim.sub='"+current.id+
        "'; set local qz.test_session='"+token+"'; select public."+rpc+"("+arg+"); commit;")));
    }catch(err){
      console.error('测试 RPC 失败',rpc,String(err.stderr).slice(0,240));
      return json({code:'P0001',message:'测试数据库拒绝此次请求'},400);
    }
  };
  return {transport,mailbox};
}

await isolatedPG(async sql=>{
  mkdirSync(resultDir,{recursive:true});
  const {transport,mailbox}=fakeAuth(sql);
  const server=http.createServer(async (req,res)=>{
    try{
      const chunks=[];for await(const part of req)chunks.push(part);
      const url='http://127.0.0.1:'+server.address().port+req.url;
      const request=new Request(url,{method:req.method,headers:req.headers,body:chunks.length?Buffer.concat(chunks):undefined});
      const response=await handle(request,env,transport);
      res.statusCode=response.status;
      for (const [key,value] of response.headers) if(key!=='set-cookie')res.setHeader(key,value);
      if(response.headers.getSetCookie().length)res.setHeader('Set-Cookie',response.headers.getSetCookie());
      res.end(Buffer.from(await response.arrayBuffer()));
    }catch(err){console.error(err.message);res.writeHead(500).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  let browser,page;
  try{
    const executablePath=[process.env.QZ_CHROME,'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(f=>f&&existsSync(f));
    browser=await chromium.launch({headless:true,executablePath});
    const context=await browser.newContext({viewport:{width:1280,height:820},locale:'zh-CN'});
    await context.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
    page=await context.newPage();
    const errors=[];
    page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
    page.setDefaultTimeout(6000);
    const msg=s=>page.getByText(s,{exact:false}).first().waitFor();
    const click=s=>page.getByRole('button',{name:s,exact:true}).first().click();
    const type=(field,v)=>page.locator('input[name="'+field+'"]').fill(v);
    const capture=async name=>page.screenshot({path:decodeURIComponent(new URL(name+'.png',resultDir).pathname).replace(/^\/([A-Za-z]:)/,'$1'),fullPage:true});
    const checkWidth=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    async function login(address,secret){
      await type('email',address);await type('password',secret);await click('登录青账');
    }
    async function verify(type){
      const pair=[...mailbox.entries()].filter(([,m])=>m.type===type).at(-1);
      assert.ok(pair);
      const name=type==='signup'?'confirm-signup':'reset-password';
      const template=readFileSync(new URL('../supabase/templates/'+name+'.html',import.meta.url),'utf8');
      const target=pkce ? origin+'/?code='+pair[0] : template.match(/href="([^"]+)"/)[1].replace('{{ .SiteURL }}',origin)
        .replace('{{ .TokenHash }}',pair[0]).replace('&amp;','&');
      await page.goto(target,{waitUntil:'commit'});
      await page.waitForURL(origin+'/confirm');
      await page.locator('article button:enabled').waitFor();
      assert.equal(page.url(),origin+'/confirm');
      assert.equal(await page.evaluate(()=>document.cookie),'');
      assert.equal(await page.evaluate(code=>JSON.stringify([localStorage,sessionStorage]).includes(code),pair[0]),false);
      await page.locator('button').click();
    }
    await page.goto(origin);
    await msg('登录青账');await checkWidth();await capture('login');
    assert.equal(await page.locator('[data-auth="resend"]').count(),instant?0:1);
    if(instant){
      await page.goto(origin+'/?auth=invalid');
      await msg('链接无效或已过期');
      assert.equal(await page.locator('[data-auth="resend"]').count(),0);
      assert.equal(page.url(),origin+'/');
    }
    await page.setViewportSize({width:390,height:844});
    await click('注册');await msg('注册青账');await checkWidth();await capture('signup-mobile');
    if(instant){
      await msg('注册无需邮箱验证');
      await type('email',other);await type('password',password);await type('confirmPassword',password);
      await click('注册青账');await page.locator('.qz-form .error:not(:empty)').waitFor();
      assert.equal(mailbox.size,0);
    }
    await type('email',email);await type('password',password);await type('confirmPassword',password);
    if(instant){
      const observing=await context.newPage();
      await observing.goto(origin);
      await observing.getByText('登录青账').waitFor({timeout:6000});
      await click('注册青账');await msg('从第一笔流水开始');
      await observing.getByText('其他页面已更改登录状态',{exact:false}).waitFor({timeout:6000});
      await observing.close();
      assert.equal(mailbox.size,0);
      assert.equal(await page.evaluate(()=>document.cookie),'');
      await page.reload();await msg('从第一笔流水开始');
      await page.locator('button[data-go="menu"]').click();
      await page.locator('[data-go="logout"]').first().click();await msg('已退出登录');
      assert.equal(await page.locator('[data-auth="resend"]').count(),0);
    }else{
      await click('注册青账');await msg('最新的验证链接');
      await login(email,password);await msg('尚未验证');
      await click('重发验证邮件');await click('重新发送验证邮件');await msg('最新的验证链接');
      assert.equal(mailbox.size,2);
      await verify('signup');await msg('邮箱已验证');
    }
    await login(email,password);await msg('从第一笔流水开始');
    await checkWidth();await capture('empty-mobile');
    assert.equal(await page.evaluate(()=>document.cookie), '');
    async function record(dupe=false){
      await page.locator('[data-go="new"]').first().click();
      await type('金额','28.01');
      await page.locator('[name="支出用途"]').selectOption('个人日常支出');
      await type('账户','现金');await type('备注','模拟午餐');
      await click('预览账单');
      if(dupe) await click('确认另笔，重新预览');
      await click('确认记账');
      await msg(dupe?'共 2 笔':'共 1 笔');
    }
    await record();await checkWidth();
    await page.setViewportSize({width:1280,height:820});
    await record(true);
    await page.locator('[data-go="nav:home"]').first().click();
    await msg('最近流水');await page.locator('#toast.on').waitFor({state:'hidden'});await capture('dashboard');
    await page.locator('[data-go="nav:wallet"]').first().click();
    await msg('期间流出');
    const otherTab=await context.newPage();
    await otherTab.goto(origin);await otherTab.getByText('最近流水').waitFor({timeout:6000});
    await page.locator('[data-go="logout"]').first().click();
    await msg('已退出登录');await otherTab.getByText('其他页面已更改登录状态',{exact:false}).waitFor({timeout:5000});
    assert.equal(await otherTab.getByText('模拟午餐',{exact:false}).count(),0);
    await otherTab.close();
    await login(other,password);await msg('从第一笔流水开始');
    assert.equal(await page.getByText('模拟午餐',{exact:false}).count(),0);
    await page.locator('[data-go="logout"]').first().click();await msg('已退出登录');
    await click('忘记密码？');
    if(instant)await msg('目前仅部分邮箱可以接收密码重置邮件');
    await type('email',email);await click('发送重置邮件');await msg('请查收密码重置邮件');
    await verify('recovery');await msg('设置新密码');
    await type('password',secondPassword);await type('confirmPassword',secondPassword);
    await click('保存新密码');await msg('密码已更新');
    await login(email,secondPassword);await msg('最近流水');
    await page.reload();await msg('最近流水');
    await page.locator('[data-go^="bill:"]').first().click();
    await click('登记退款');
    await type('金额','3.01');await type('账户','现金');await type('备注','模拟退款');
    await click('预览账单');await click('确认记账');await msg('共 3 笔');
    await msg('53.01');
    const file=page.waitForEvent('download');
    await page.locator('[data-go="nav:db"]').first().click();
    await click('导出 JSON 副本');
    const copy=JSON.parse(readFileSync(await (await file).path(),'utf8'));
    assert.equal(copy.ledger.length,3);
    assert.ok(!JSON.stringify(copy).includes(email));
    assert.deepEqual(errors,[]);
    assert.equal(sql('select count(*) from qz_private.entries'),'3');
    console.log('浏览器通过注册验证、独立账本、预览和重复确认、刷新、跨标签注销、重置密码与两种屏幕测试。');
  }catch(e){
    if(page)console.error((await page.locator('body').innerText()).slice(0,700));
    throw e;
  }finally{
    if(browser)await browser.close();
    server.closeAllConnections();server.close();
  }
});
