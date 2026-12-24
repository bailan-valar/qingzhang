// Playwright + a loopback-only Auth/OAuth double. No deployment or account required.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync,readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';

const ui=new URL('../ui/',import.meta.url);
const assets=new Map(Object.entries({
  'plugin.html':'text/html','plugin.js':'text/javascript','plugin.css':'text/css',
  'logo.svg':'image/svg+xml','art.svg':'image/svg+xml'
}));
const securityHeaders=readFileSync(new URL('_headers',ui),'utf8').trim().split('\n').slice(1);
const email='tester+long-account-name@example.invalid',other='other@example.invalid';
const password='synthetic-only-passphrase';
const query='?client_id=fake&state=abc%2B1%3D&scope=ledger.read+review.write&challenge=test%2fvalue';
const allScopes='ledger.read ledger.write review.write rule.write';
const allow='https://chatgpt.com/connector/oauth/client_test-1?code=synthetic&state=test';
const deny='https://chatgpt.com/connector_platform_oauth_redirect?error=access_denied&state=test';
const connection={id:'simulated-id',scope:allScopes,created_at:'2026-01-01T00:00:00Z',expires_at:'2026-01-30T00:00:00Z'};
const calls=[],errors=[],redirects=[];
let account=null,marker='session-1',scope=allScopes,connections=[],redirect,omitMarker=false;
let origin;
const server=createServer(async(req,res)=>{
  try{
    const path=new URL(req.url,origin).pathname;
    const name=path==='/plugin'?'plugin.html':path.slice(1);
    for(const entry of securityHeaders){
      const n=entry.indexOf(':');
      res.setHeader(entry.slice(0,n).trim(),entry.slice(n+1).trim());
    }
    if(path==='/oauth/authorize')return res.writeHead(302,{Location:'/plugin'+req.url.slice(path.length)}).end();
    if(assets.has(name)){
      res.setHeader('Content-Type',assets.get(name)+'; charset=utf-8');
      return res.end(readFileSync(new URL(name,ui)));
    }
    const send=(data,status=200)=>res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data));
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const data=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):undefined;
    const post=['/api/login','/api/plugin-consent','/api/plugin-revoke','/api/logout'].includes(path);
    assert.equal(req.headers['x-qingzhang'],'1');
    assert.equal(req.headers.referer,undefined);
    assert.equal(req.method,post?'POST':'GET');
    if(post){
      assert.equal(req.headers.origin,origin);
      assert.equal(req.headers['content-type'],'application/json');
    }
    assert.equal(req.url.includes(password),false);
    assert.equal(req.url.includes(email),false);
    calls.push({path,body:path==='/api/login'?undefined:data,session:req.headers['x-qingzhang-session']});
    if(path==='/oauth/request'){
      if(req.url!==path+query)return send({error:'Invalid'},400);
      return send({scope});
    }
    if(path==='/api/login'){
      if(data.email!==email||data.password!==password)return send({error:'private error detail'},400);
      account=email;marker='session-2';
      return send({ok:true});
    }
    if(!account)return send({},401);
    if(path==='/api/plugin-session'){
      if(!omitMarker)res.setHeader('X-Qingzhang-Session',marker);
      return send({email:account,connections});
    }
    if(req.headers['x-qingzhang-session']!==marker)return send({},401);
    if(path==='/api/logout'){
      account=null;
      return send({ok:true});
    }
    if(path==='/api/plugin-consent'){
      assert.deepEqual(data,{query,decision:data.decision});
      assert.ok(['allow','deny'].includes(data.decision));
      return send({redirect:redirect??(data.decision==='allow'?allow:deny)});
    }
    if(path==='/api/plugin-revoke'){
      assert.deepEqual(data,{id:connection.id});
      connections=[];
      return send({ok:true});
    }
    throw Error('Unapproved API '+path);
  }catch(e){errors.push(e);res.writeHead(500).end();}
});

await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
origin='http://127.0.0.1:'+server.address().port;
const executablePath=[process.env.QZ_CHROME,'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(x=>x&&existsSync(x));
let browser;
try{
  assert.match(readFileSync(new URL('app.js',ui),'utf8'),/href="\/plugin\.html"/);
  browser=await chromium.launch({headless:true,executablePath});
  const context=await browser.newContext({viewport:{width:390,height:844},locale:'zh-CN'});
  await context.route('**/*',route=>{
    const req=route.request();
    if(req.url().startsWith(origin+'/'))return route.continue();
    if(req.isNavigationRequest()&&[allow,deny].includes(req.url())){
      redirects.push(req.url());
      assert.equal(req.headers().referer,undefined);
      return route.fulfill({contentType:'text/html',body:'<p>Mock OAuth return</p>'});
    }
    errors.push('unexpected external request');
    return route.abort();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  const goto=path=>page.goto(origin+path);
  const find=selector=>page.locator(selector);
  const visible=value=>page.getByText(value,{exact:false}).first().waitFor();
  const count=path=>calls.filter(c=>c.path===path).length;
  const width=async()=>{
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.deepEqual(await find('#view,button,.account,.address,.connection,.actions').evaluateAll(nodes=>
      nodes.filter(n=>n.clientWidth&&n.clientWidth+1<n.scrollWidth).map(n=>n.id||n.className||n.tagName)),[]);
  };
  const launch=()=>goto('/oauth/authorize'+query);
  const consent='/api/plugin-consent';
  for(const w of [320,390,1280]){
    await page.setViewportSize({width:w,height:w===320?640:820});
    await launch();await visible('登录青账');await width();
    assert.equal(await find('#allow').count(),0);
  }
  const login=async secret=>{
    await find('[name=email]').fill(email);
    await find('[name=password]').fill(secret);
    await find('form button').click();
  };
  await login('invalid');await visible('登录失败');
  assert.equal(await find('[name=password]').inputValue(),'');
  assert.equal((await find('body').innerText()).includes('private error detail'),false);
  await login(password);await visible(email);await visible('不会直接入账');
  assert.equal(await find('#allow').isDisabled(),true);
  assert.equal(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage])), '[{},{}]');
  assert.equal(count(consent),0);
  for(const w of [1280,390,320]){
    await page.setViewportSize({width:w,height:820});
    await width();
  }
  await find('#confirm').check();
  assert.equal(await find('#allow').isEnabled(),true);
  await find('#confirm').uncheck();
  assert.equal(await find('#allow').isDisabled(),true);
  await find('#deny').click();await page.waitForURL(deny);
  assert.deepEqual(calls.at(-1),{path:consent,body:{query,decision:'deny'},session:marker});

  scope='ledger.read review.write';
  await launch();await visible('不会直接入账');
  assert.equal(await page.getByText('手动记账',{exact:false}).count(),0);
  await find('#confirm').check();
  await find('#allow').evaluate(button=>{button.click();button.click();});
  await page.waitForURL(allow);
  assert.equal(count(consent),2);
  assert.deepEqual(calls.at(-1),{path:consent,body:{query,decision:'allow'},session:marker});
  assert.deepEqual(redirects,[deny,allow]);

  const before=count('/api/plugin-session');
  await goto('/oauth/authorize?invalid=yes');await visible('请求无效');
  for(const invalid of ['','ledger.read unknown','ledger.read ledger.read','__proto__']){
    scope=invalid;
    await launch();await visible('请求无效');
    assert.equal(await find('#allow,form').count(),0);
  }
  assert.equal(count('/api/plugin-session'),before);
  scope=allScopes;
  omitMarker=true;
  await launch();await visible('暂时无法核实');
  assert.equal(await find('#allow').count(),0);
  omitMarker=false;

  for(const invalid of ['http://chatgpt.com/connector/oauth/test','https://chatgpt.com.invalid/connector/oauth/test',
    'https://other@chatgpt.com/connector/oauth/test','https://chatgpt.com/connector/oauth/a/b',
    'https://chatgpt.com/connector/oauth/%2Fbad','https://chatgpt.com/connector/oauth/..',
    'https://chatgpt.com/connector/oauth/'+'x'.repeat(181),
    'https://chatgpt.com/connector_platform_oauth_redirect#oops','javascript:void(0)']){
    redirect=invalid;
    await launch();await find('#confirm').check();await find('#allow').click();
    await visible('已阻止跳转');
    assert.equal(page.url(),origin+'/plugin'+query);
    assert.equal(await find('#allow').count(),0);
  }
  redirect=undefined;
  assert.deepEqual(redirects,[deny,allow]);
  await launch();await find('#confirm').check();
  account=other;marker='changed-in-another-tab';
  await find('#allow').click();await visible('账号已切换');
  assert.equal(await page.getByText(email).count(),0);
  assert.equal(await find('#allow').count(),0);
  await launch();await visible(other);await find('#confirm').check();
  account=email;marker='new-session';
  await page.evaluate(()=>new BroadcastChannel('qingzhang-session').postMessage('changed'));
  await visible(email);
  assert.equal(await find('#confirm').isChecked(),false);
  assert.equal(await find('#allow').isDisabled(),true);
  await find('#switch').click();await visible('已退出原账号');
  assert.equal(calls.at(-1).session,marker);
  assert.equal(account,null);

  connections=[connection];
  await goto('/plugin.html');
  await login(password);await visible('管理 ChatGPT 连接');
  assert.equal(await find('.chat-start a[href="https://chatgpt.com/"]').count(),1);
  assert.equal(await find('.address textarea').inputValue(),'https://'+new URL(origin).host+'/mcp');
  assert.equal(await find('a[href="https://chatgpt.com/plugins"]').count(),1);
  await visible('读取账本、手动记账、填写核对意见、管理导入规则');
  for(const w of [320,390,1280]){
    await page.setViewportSize({width:w,height:820});
    await find('[data-revoke]').click();await width();
    await find('#keep').click();
  }
  assert.equal(count('/api/plugin-revoke'),0);
  await find('[data-revoke]').click();await find('#revoke').click();
  await visible('还没有连接');await visible('已撤销这项连接');
  assert.equal(await find('.chat-start').count(),0);
  assert.deepEqual(calls.filter(c=>c.path==='/api/plugin-revoke'),[
    {path:'/api/plugin-revoke',body:{id:connection.id},session:marker}
  ]);
  assert.equal(count('/api/data'),0);
  assert.deepEqual(errors,[]);
  console.log('青账插件界面通过登录、授权与取消、权限范围、异常回跳、换号、撤销和 320/390/1280px 模拟测试。');
}finally{
  if(browser)await browser.close();
  server.closeAllConnections();
  server.close();
}
