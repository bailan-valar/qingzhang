// Local Playwright coverage for hierarchical bill tags. All data is synthetic
// and every request is intercepted; no real account, network or ledger is used.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {projectCategories} from '../domain/categories.mjs';
import {plan} from '../domain/logic.mjs';

const origin = 'https://qingzhang.test';
const dist = new URL('../dist/',import.meta.url);
const results = new URL('../test-results/',import.meta.url);
const headers = Object.fromEntries(readFileSync(new URL('_headers',dist),'utf8').trim().split('\n').slice(1)
  .map(line=>[line.slice(0,line.indexOf(':')).trim(),line.slice(line.indexOf(':')+1).trim()]));
const day = ()=>new Date(Date.now()+28800000).toISOString().slice(0,10);
const session = 'session-tags-'+randomUUID();
const firstId = 'QZ-tag-bill-1', secondId = 'QZ-tag-bill-2';
const initialDay = day();
let data = {
  revision:3,touched:new Date().toISOString(),accountEmail:'owner@example.test',memberCode:randomUUID(),
  books:[
    {id:'personal',name:'个人支出',purpose:'个人日常支出',role:'owner',members:[]},
    {id:'family',name:'家庭共同开支',purpose:'家庭共同开支',role:'owner',members:[]},
  ],
  accountPrefs:[],accountBases:[],categories:[],
  imports:[],batches:[],tags:[],
  review:{notes:{},warning:'',version:'3'},warnings:[],
  ledger:[
    {id:firstId,date:initialDay,time:'09:00',kind:'支出',amount:2500,net:2500,memo:'模拟午餐',account:'现金',
      purpose:'个人日常支出',book:'个人支出',category:'吃',source:'手动记账',outstanding:0},
    {id:secondId,date:initialDay,time:'10:00',kind:'支出',amount:1500,net:1500,memo:'模拟打车',account:'现金',
      purpose:'个人日常支出',book:'个人支出',category:'出行',source:'手动记账',outstanding:0},
  ],
};
const errors = [], mutating = [];
function respond(json,status=200){return {status,json,headers:{'X-Qingzhang-Session':session,'Cache-Control':'no-store'}};}
function apply(changes,action,body){
  const tags = new Map(data.tags.map(t=>[t.id,t]));
  for(const c of changes){
    if(c.kind==='tag'){
      if(c.value===null)tags.delete(c.key);else tags.set(c.key,c.value);
    }else if(c.kind==='ledger'){
      const i=data.ledger.findIndex(r=>r.id===c.key);
      if(i<0)data.ledger.push(c.value);else data.ledger[i]=c.value;
    }else throw Error('unexpected change kind '+c.kind);
  }
  data.tags=[...tags.values()];
  data.revision++;
  data.review.version=String(data.revision);
  data.touched=new Date().toISOString();
  if(action==='tagging')assert.ok(body.tagIds.every(id=>typeof id==='string'));
}
function api(request,url){
  if(url.pathname==='/api/data'){
    assert.equal(request.method(),'GET');
    return respond(projectCategories(data));
  }
  assert.equal(request.method(),'POST');
  if(request.headers()['x-qingzhang-session'])assert.equal(request.headers()['x-qingzhang-session'],session);
  const action=url.pathname.slice(5);
  assert.ok(['tag','tagging'].includes(action),'unexpected action '+action);
  const body=request.postDataJSON();
  mutating.push({action,body});
  assert.equal(body.revision,data.revision);
  const id='QZ-'+randomUUID();
  const {changes,result}=plan(data,action,body,id,day());
  assert.ok(changes.length);
  apply(changes,action,body);
  return respond({ok:true,revision:data.revision,...result});
}
async function checkWidth(page){
  const overflow=await page.locator('html,main,#stage,.tablewrap,dialog[open],dialog[open] :is(#panel,.dbody,.dfoot)')
    .evaluateAll(nodes=>nodes.filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1)
      .map(el=>[el.id||el.className||el.tagName,el.clientWidth,el.scrollWidth]));
  assert.deepEqual(overflow,[],page.viewportSize().width+'px 横向溢出');
}
function tagByName(name,parentId){
  const found=data.tags.find(t=>t.name===name&&t.parentId===parentId);
  assert.ok(found,'missing tag '+name);
  return found;
}

async function run(){
  mkdirSync(results,{recursive:true});
  const executablePath=[process.env.QZ_CHROME,'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome']
    .find(file=>file&&existsSync(file));
  const browser=await chromium.launch({headless:true,executablePath});
  const context=await browser.newContext({viewport:{width:1280,height:860},locale:'zh-CN',serviceWorkers:'block'});
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    try{
      assert.equal(url.origin,origin);
      if(url.pathname==='/api/data'||url.pathname.startsWith('/api/'))return await route.fulfill(api(request,url));
      const file=url.pathname.slice(1)||'index.html';
      assert.match(file,/^[a-z-]+\.(js|html|css|svg)$/);
      await route.fulfill({path:fileURLToPath(new URL(file,dist)),headers});
    }catch(error){
      errors.push(error);
      await route.abort();
    }
  });
  const page=await context.newPage();
  page.on('pageerror',error=>errors.push(error));
  page.setDefaultTimeout(7000);
  const panel=()=>page.locator('#panel');
  const capture=async name=>page.screenshot({path:fileURLToPath(new URL(name+'.png',results)),fullPage:true});
  const waitDialogClosed=()=>page.locator('dialog#drawer[open]').waitFor({state:'detached'});
  async function openTagManager(){
    await page.locator('[data-go="nav:tags"]').first().click();
    await page.getByRole('heading',{name:'标签管理',exact:true}).waitFor();
  }
  async function openRows(){
    await page.locator('[data-go="nav:rows"]').first().click();
    await page.locator('tr[data-go^="bill:"]').first().waitFor();
  }
  async function addTag(name,parentId=''){
    if(parentId)await page.locator('[data-go="tgNew:'+parentId+'"]').first().click();
    else await page.locator('header [data-go="tgNew"]').click();
    await page.locator('#panel[data-purpose="tagNode"] [name="name"]').fill(name);
    await panel().locator('[type="submit"]').click();
    await waitDialogClosed();
    return tagByName(name,parentId);
  }
  try{
    await page.goto(origin);
    await page.locator('tr[data-go="bill:'+firstId+'"]').waitFor();
    await checkWidth(page);

    await openTagManager();
    await page.getByText('还没有标签，可新增标签').waitFor();
    const travel=await addTag('出行');
    const leg=await addTag('差旅',travel.id);
    const flight=await addTag('机票',leg.id);
    const food=await addTag('美食');
    const breakfast=await addTag('早餐',food.id);
    assert.equal(data.tags.length,5);
    await page.getByText('共 5 个标签').waitFor();
    await page.locator('[data-go="tgEdit:'+flight.id+'"]').first().waitFor();
    await checkWidth(page);
    await capture('tags-manager-1280');

    await openRows();
    await page.locator('tr[data-go="bill:'+firstId+'"]').click();
    await page.getByRole('button',{name:'添加标签',exact:true}).click();
    await panel().locator('.tg-assign-options').waitFor();
    const tagPanel=page.locator('#panel[data-purpose="billTags"]');
    await tagPanel.getByRole('checkbox',{name:'标签 出行 › 差旅 › 机票'}).check();
    await tagPanel.getByRole('checkbox',{name:'标签 美食 › 早餐'}).check();
    await tagPanel.getByText('已选 2 个').waitFor();
    await checkWidth(page);
    await capture('tags-assign-1280');
    await panel().locator('[type="submit"]').click();
    await waitDialogClosed();
    assert.deepEqual(data.ledger.find(r=>r.id===firstId).tagIds.slice().sort(),[flight.id,breakfast.id].sort());
    const firstRow=page.locator('tr[data-go="bill:'+firstId+'"]');
    await firstRow.getByText('机票',{exact:true}).waitFor();
    await firstRow.getByText('早餐',{exact:true}).waitFor();
    await capture('tags-rows-1280');

    await openTagManager();
    await page.locator('[data-go^="tgRows:"]').first().waitFor();
    assert.equal(await page.locator('[data-go^="tgRows:"]').count(),5);
    await page.locator('#book-scope .bk-picker-button').click();
    await page.locator('[data-go="switchBook:家庭共同开支"]').click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-go^="tgRows:"]').length===0);
    await page.locator('#book-scope .bk-picker-button').click();
    await page.locator('[data-go="switchBook:"]').click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-go^="tgRows:"]').length===5);
    await openRows();

    await page.locator('select[name="tagId"]').selectOption(travel.id);
    await page.waitForFunction(()=>document.querySelectorAll('tr[data-go^="bill:"]').length===1);
    assert.ok(await firstRow.isVisible());
    await page.locator('select[name="tagId"]').selectOption(leg.id);
    await page.waitForFunction(id=>document.querySelector('select[name="tagId"]').value===id,leg.id);
    assert.equal(await page.locator('tr[data-go^="bill:"]').count(),1);
    await page.getByRole('button',{name:'重置',exact:true}).click();
    await page.waitForFunction(()=>document.querySelectorAll('tr[data-go^="bill:"]').length===2);
    await page.locator('input[name="q"]').fill('差旅');
    await page.waitForFunction(()=>document.querySelectorAll('tr[data-go^="bill:"]').length===1);
    assert.ok(await firstRow.isVisible());
    await page.locator('input[name="q"]').fill('');
    await page.waitForFunction(()=>document.querySelectorAll('tr[data-go^="bill:"]').length===2);

    await openTagManager();
    await page.locator('[data-go="tgEdit:'+leg.id+'"]').first().click();
    await page.locator('#panel[data-purpose="tagNode"] [name="name"]').fill('商务差旅');
    await panel().locator('[type="submit"]').click();
    await waitDialogClosed();
    assert.equal(data.tags.find(t=>t.id===leg.id).name,'商务差旅');
    await page.getByText('商务差旅',{exact:true}).first().waitFor();

    await openRows();
    await page.locator('tr[data-go="bill:'+firstId+'"]').click();
    await page.locator('.detail-tag').filter({hasText:'出行 › 商务差旅 › 机票'}).waitFor();
    await checkWidth(page);
    await panel().locator('.dfoot [data-go="close"]').click();
    await waitDialogClosed();

    await page.setViewportSize({width:390,height:844});
    await page.waitForTimeout(300);
    await page.locator('tr[data-go^="bill:"]').first().waitFor();
    await checkWidth(page);
    await capture('tags-rows-390');
    await page.locator('tr[data-go="bill:'+firstId+'"]').click();
    await page.getByRole('button',{name:'编辑标签',exact:true}).click();
    await page.locator('#panel[data-purpose="billTags"] .tg-assign-options').waitFor();
    await checkWidth(page);
    await capture('tags-assign-390');
    await panel().locator('.dfoot [data-go="close"]').click();
    await waitDialogClosed();
    await page.setViewportSize({width:1280,height:860});

    assert.deepEqual(errors,[],'page errors');
    assert.ok(mutating.some(x=>x.action==='tag'),'tag mutation sent');
    assert.ok(mutating.some(x=>x.action==='tagging'),'tagging mutation sent');
    assert.deepEqual(data.ledger.find(r=>r.id===secondId).tagIds,undefined);
    console.log('标签浏览器通过：深层创建、账单多选、祖先筛选、标签搜索、重命名回显和移动端布局。');
  }catch(error){
    console.error('page errors:',errors.map(String));
    if(page)console.error((await page.locator('body').innerText()).slice(0,1200));
    throw error;
  }finally{
    await browser.close();
  }
}
await run();
