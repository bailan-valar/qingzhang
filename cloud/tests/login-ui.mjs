// Local Playwright coverage for keyboard login and Edge's password manager hook.
// Every request uses synthetic data and is intercepted; no real account is touched.
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const origin = 'https://qingzhang.test';
const dist = new URL('../dist/',import.meta.url);
const results = new URL('../test-results/',import.meta.url);
const headers = Object.fromEntries(readFileSync(new URL('_headers',dist),'utf8').trim().split('\n').slice(1)
  .map(line=>[line.slice(0,line.indexOf(':')).trim(),line.slice(line.indexOf(':')+1).trim()]));
const email = 'reader@example.invalid';
const password = 'local-Only-1223';
const wrongPassword = 'wrong-Local-1223';
const session = 'session-login-ui';
const errors = [], loginCalls = [];
let signedIn = false;
const book = (id,name,purpose)=>({id,name,purpose,role:'owner',members:[]});
const account = {
  revision:3,touched:new Date().toISOString(),accountEmail:email,memberCode:'11111111-1111-4111-8111-111111111111',
  books:[book('personal','个人支出','个人日常支出'),book('family','家庭共同开支','家庭共同开支')],
  accountPrefs:[],accountBases:[],categories:[],tags:[],imports:[],batches:[],ledger:[],
  review:{notes:{},warning:'',version:'3'},warnings:[],
};
function respond(json,status=200,withSession=false){
  return {status,json,headers:{'Cache-Control':'no-store',...(withSession?{'X-Qingzhang-Session':session}:{})}};
}
function api(request,url){
  if(url.pathname==='/api/data'){
    assert.equal(request.method(),'GET');
    if(!signedIn)return respond({error:'请重新登录。'},401);
    return respond(account,200,true);
  }
  if(url.pathname==='/api/login'){
    assert.equal(request.method(),'POST');
    const body=request.postDataJSON();
    loginCalls.push(body);
    if(body.email===email&&body.password===password){signedIn=true;return respond({ok:true});}
    return respond({error:'邮箱或密码有误。'},400);
  }
  throw Error('unexpected API '+url.pathname);
}

async function run(){
  mkdirSync(results,{recursive:true});
  const executablePath=[process.env.QZ_CHROME,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium','/usr/bin/google-chrome']
    .find(file=>file&&existsSync(file));
  const browser=await chromium.launch({headless:true,executablePath});
  const context=await browser.newContext({viewport:{width:1280,height:860},locale:'zh-CN',serviceWorkers:'block'});
  await context.addInitScript(()=>{
    window.__storedCredentials=[];
    class TestPasswordCredential{
      constructor(data){this.id=data.id;this.password=data.password;this.name=data.name}
    }
    Object.defineProperty(window,'PasswordCredential',{configurable:true,value:TestPasswordCredential});
    Object.defineProperty(navigator,'credentials',{configurable:true,value:{store(credential){
      window.__storedCredentials.push({id:credential.id,password:credential.password,name:credential.name});
      return Promise.resolve(credential);
    }}});
  });
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    try{
      assert.equal(url.origin,origin);
      if(url.pathname.startsWith('/api/'))return await route.fulfill(api(request,url));
      const file=url.pathname.slice(1)||'index.html';
      assert.match(file,/^[a-z-]+\.(js|html|css|svg)$/);
      await route.fulfill({path:fileURLToPath(new URL(file,dist)),headers});
    }catch(error){errors.push(error);await route.abort();}
  });
  const page=await context.newPage();
  page.on('pageerror',error=>errors.push(error));
  page.setDefaultTimeout(8000);
  try{
    await page.goto(origin);
    const form=page.locator('.qz-form');
    await form.waitFor();
    assert.equal(await form.getAttribute('action'),'/api/login');
    assert.equal(await form.getAttribute('autocomplete'),'on');

    const emailInput=form.locator('input[name="email"]'),passwordInput=form.locator('input[name="password"]');
    await emailInput.fill(email);
    await emailInput.press('Enter');
    await page.waitForTimeout(250);
    assert.equal(loginCalls.length,0,'empty required password must not submit');

    await passwordInput.fill(wrongPassword);
    await passwordInput.press('Enter');
    await form.locator('.error').filter({hasText:'邮箱或密码有误。'}).waitFor();
    assert.equal(loginCalls.length,1);
    assert.deepEqual(loginCalls[0],{email,password:wrongPassword});
    assert.deepEqual(await page.evaluate(()=>window.__storedCredentials),[]);

    const composing=await passwordInput.evaluate(el=>{
      const event=new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true,isComposing:true});
      el.dispatchEvent(event);return event.defaultPrevented;
    });
    assert.equal(composing,false);
    await page.waitForTimeout(200);
    assert.equal(loginCalls.length,1,'IME composition Enter must not submit');

    await passwordInput.fill(password);
    await emailInput.press('Enter');
    await page.getByRole('heading',{name:'账本总览',exact:true}).waitFor();
    assert.equal(loginCalls.length,2);
    assert.deepEqual(loginCalls[1],{email,password});
    assert.deepEqual(await page.evaluate(()=>window.__storedCredentials),[{id:email,password,name:email}]);
    assert.deepEqual(errors,[],'page errors');
    console.log('登录浏览器通过：邮箱/密码回车登录、空密码校验、输入法组合态不提交、成功后调用 Edge 密码保存接口。');
  }catch(error){
    console.error('page errors:',errors.map(String));
    if(page)console.error((await page.locator('body').innerText()).slice(0,800));
    throw error;
  }finally{
    await browser.close();
  }
}
await run();
