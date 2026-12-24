// Local Playwright contexts have independent synthetic identities. Every request,
// including the document and static assets, is intercepted before network access.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {projectCategories} from '../domain/categories.mjs';
import {plan} from '../domain/logic.mjs';
import {checkMemberEntry,management,sharedView} from '../domain/sharing.mjs';

const origin = 'https://qingzhang.test';
const dist = new URL('../dist/',import.meta.url);
const results = new URL('../test-results/',import.meta.url);
const headers = Object.fromEntries(readFileSync(new URL('_headers',dist),'utf8').trim().split('\n').slice(1)
  .map(line=>[line.slice(0,line.indexOf(':')).trim(),line.slice(line.indexOf(':')+1).trim()]));
const day = () => new Date(Date.now()+28800000).toISOString().slice(0,10);
const family = '家庭共同开支', trip = '家庭旅行', wallet = '旅行零钱';
const bookId = randomUUID(), emptyId = randomUUID(), shareId = randomUUID(), secondCode = randomUUID();
const errors = [], requests = [];
function account(name,revision) {
  const books = [
    {id:'personal',name:'个人支出',purpose:'个人日常支出'},
    {id:'family',name:family,purpose:family}
  ].map(b=>({...b,role:'owner',members:[]}));
  return {memberCode:randomUUID(),accountEmail:name+'@example.test',books,revision,
    accountPrefs:[],accountBases:[],imports:[],batches:[],categories:[],review:{notes:{}},
    ledger:[{id:'private-'+name,account:'现金',amount:1800,net:1800,date:day(),time:'09:40',memo:name+'个人事项',
      purpose:'个人日常支出',book:'个人支出',kind:'支出',category:'吃',source:'手动记账',outstanding:0}]};
}
const owner = account('owner',3), member = account('member',80);
owner.books.push({id:emptyId,name:'空白示例',purpose:family,role:'owner',members:[]});
const custom = () => owner.books.find(b=>b.id===bookId);
function snapshot(actor,share) {
  const book = custom();
  const role = book?.members.find(m=>m.code===actor.memberCode)?.role;
  const sharedBooks = role ? [{id:shareId,ownerCode:owner.memberCode,name:book.name,purpose:book.purpose,role}] : [];
  if(!share) return {...actor,sharedBooks};
  if(!role || share!==shareId) return null;
  const scoped = {...owner,ledger:owner.ledger.filter(r=>r.book===book.name)};
  return sharedView(scoped,{book:sharedBooks[0]},{...actor,sharedBooks});
}

// Keep the manager double deliberately narrow. Unexpected roles, scopes, and
// payloads fail the test instead of being treated as successful UI actions.
function manage(body) {
  const {op,id,name,purpose,code,alias,role} = management(owner,body);
  if(op==='delete'){
    assert.equal(id,emptyId);
    owner.books=owner.books.filter(b=>b.id!==emptyId);
    return;
  }
  if(op==='create'){
    assert.equal(purpose,family);
    assert.ok(!custom());
    owner.books.push({id:bookId,name,purpose,role:'owner',members:[]});
    return;
  }
  assert.equal(id,bookId);
  const book = custom();
  if(op==='rename'){ book.name=name; return; }
  assert.ok(['grant','revoke'].includes(op));
  assert.ok([member.memberCode,secondCode].includes(code));
  book.members = book.members.filter(m=>m.code!==code);
  if(op==='grant'){
    assert.ok(['editor','viewer'].includes(role));
    book.members.push({code,alias,role});
  }
}
function api(actor,request,action) {
  const share = request.headers()['x-qingzhang-share'];
  const data = snapshot(actor,share);
  const session = 'session-'+actor.memberCode;
  const respond = (json,status=200) => ({json,status,headers:{'X-Qingzhang-Session':session,'Cache-Control':'no-store'}});
  const scope = share?{shareId:share}:{};
  requests.push({actor,action,share});
  if(!data) return respond({error:'共享权限已撤销。'},404);
  if(action==='data'){
    assert.equal(request.method(),'GET');
    return respond(share?data:projectCategories(data));
  }
  assert.equal(request.headers()['x-qingzhang-session'],session);
  assert.equal(request.method(),'POST');
  const body = request.postDataJSON();
  assert.equal(body.revision,data.revision);
  const id = action==='manage'?(body.id||bookId):randomUUID();
  if(!share) assert.equal(actor,owner);
  else {
    checkMemberEntry(data,action,body.entry);
    assert.equal(body.entry.账本,body.entry.类型==='退款'?undefined:trip);
    assert.equal(body.entry.账户,wallet);
  }
  if(action==='manage') manage(body);
  else {
    assert.ok(['account','preview','manual'].includes(action));
    const {changes,result} = plan(data,action,body,id,day());
    if(action==='preview') return respond({...result,revision:data.revision,...scope});
    for(const {kind,key,value} of changes) {
      if(kind==='pref') owner.accountPrefs.push(value);
      else if(kind==='ledger') {
        const i = owner.ledger.findIndex(row=>row.id===key);
        if(i===-1)owner.ledger.push(value);
        else owner.ledger[i]=value;
      }
      else assert.deepEqual([kind,value],['base',null]);
    }
  }
  return respond({ok:true,revision:++owner.revision,id,...scope});
}

async function open(browser,actor) {
  const context = await browser.newContext({viewport:{width:1320,height:900},locale:'zh-CN',serviceWorkers:'block'});
  await context.route('**/*',async route=>{
    const request=route.request(), url=new URL(request.url());
    try{
      assert.equal(url.origin,origin);
      if(url.pathname.startsWith('/api/'))return await route.fulfill(api(actor,request,url.pathname.slice(5)));
      const file = url.pathname.slice(1)||'index.html';
      assert.match(file,/^[a-z-]+\.(js|html|css|svg)$/);
      await route.fulfill({path:fileURLToPath(new URL(file,dist)),headers});
    }catch(e){errors.push(e);await route.abort();}
  });
  const page = await context.newPage();
  page.on('pageerror',e=>errors.push(e));
  page.setDefaultTimeout(6000);
  await page.goto(origin);
  await page.locator('tr[data-go="bill:'+actor.ledger[0].id+'"]').first().waitFor({state:'attached'});
  return page;
}
const button = (page,key) => page.locator('[data-go="'+key+'"]').first();
const click = (page,key) => button(page,key).click();
const field = (page,name) => page.locator('#panel [name="'+name+'"]');
async function openBookManagement(page) {
  await page.locator('#book-scope .bk-picker-button').click();
  await page.locator('#book-scope .bk-manage-option').click();
  await page.getByRole('heading',{name:'账本管理',exact:true}).waitFor();
}
async function submit(page) {
  await page.locator('#panel [type="submit"]').click();
  await page.locator('dialog[open]').waitFor({state:'hidden'});
}
async function checkWidth(page) {
  const overflow=await page.locator('html,main,#stage,.bm-layout,.bm-book,.bm-head,.bm-member,.bm-foot,.bm-code,dialog[open],dialog[open] :is(#panel,.dbody,.dfoot)')
    .evaluateAll(nodes=>nodes.filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1)
      .map(el=>[el.id||el.className||el.tagName,el.clientWidth,el.scrollWidth]));
  assert.deepEqual(overflow,[],page.viewportSize().width+'px 横向溢出');
}
async function grant(page,code,alias,role,edit=false) {
  await click(page,edit?'bookMember:'+bookId+':'+code:'bookAdd:'+bookId);
  if(!edit){
    await field(page,'code').fill(code);
    assert.equal(await field(page,'role').inputValue(),'viewer');
  }
  await field(page,'alias').fill(alias);
  await field(page,'role').selectOption(role);
  const confirm = page.locator('#panel .confirmExtra input');
  assert.ok(await confirm.evaluate(el=>el.required&&!el.checked));
  await confirm.check();
  await checkWidth(page);
  await submit(page);
  assert.deepEqual(custom().members.find(m=>m.code===code),{code,alias,role});
}
async function post(page,shared) {
  await click(page,'new');
  if(shared) {
    await field(page,'类型').selectOption('收入');
    assert.equal(await field(page,'账本').inputValue(),trip);
    assert.deepEqual(await field(page,'账户').locator('option').allTextContents(),['请选择实际账户',wallet]);
    await field(page,'账户').selectOption(wallet);
  }else{
    await field(page,'支出用途').selectOption(trip);
    await field(page,'账户').fill(wallet);
  }
  await field(page,'金额').fill(shared?'36.01':'28.04');
  await field(page,'备注').fill(shared?'旅行补贴':'景区午餐');
  const picker=page.locator('#panel .ct-picker');
  await picker.locator('summary').click();
  await picker.getByRole('button',{name:shared?'其他收入':'吃',exact:true}).click();
  const before = owner.ledger.length;
  await page.locator('#panel [type="submit"]').click();
  await page.locator('#panel[data-purpose="commit"]').waitFor();
  assert.equal(owner.ledger.length,before);
  await submit(page);
  assert.equal(owner.ledger.length,before+1);
  assert.equal(owner.ledger.at(-1).book,trip);
  assert.equal(owner.ledger.at(-1).kind,shared?'收入':'支出');
}

async function run(browser) {
  const a=await open(browser,owner), b=await open(browser,member);
  await openBookManagement(a);
  assert.equal(await button(a,'bookDelete:personal').count(),0);
  await click(a,'bookDelete:'+emptyId);
  await submit(a);
  assert.deepEqual(owner.books.map(b=>b.id),['personal','family']);
  await click(a,'bookCreate');
  await field(a,'name').fill('周末出游');
  await field(a,'purpose').selectOption(family);
  await submit(a);
  assert.equal(custom().name,'周末出游');
  await click(a,'bookRename:'+bookId);
  await field(a,'name').fill(trip);
  await submit(a);
  assert.equal(custom().name,trip);
  await click(a,'nav:wallet');
  await click(a,'accEdit');
  await field(a,'name').fill(wallet);
  await field(a,'ownerType').selectOption('本人');
  await field(a,'book').selectOption(trip);
  await submit(a);
  await openBookManagement(a);
  await click(a,'bookOpen:'+bookId);
  assert.equal((await a.locator('#book-scope .bk-picker-value').innerText()).trim(),trip);
  await a.locator('#book-scope .bk-picker-button').click();
  assert.equal(await button(a,'switchBook:'+trip).getAttribute('aria-pressed'),'true');
  await a.keyboard.press('Escape');
  await post(a,false);
  await openBookManagement(a);
  await grant(a,member.memberCode,'晓宁','viewer');
  await grant(a,secondCode,'小满','editor');
  assert.equal(custom().members.length,2);
  await a.locator('#toast.on').waitFor({state:'hidden'});
  for(const width of [1320,390,320]){
    await a.setViewportSize({width,height:width===1320?900:844});
    await checkWidth(a);
    if(width!==320)await a.screenshot({path:fileURLToPath(new URL('sharing-'+width+'.png',results)),fullPage:true,animations:'disabled'});
  }
  await grant(a,secondCode,'成员备注'.repeat(8),'viewer',true);
  await checkWidth(a);
  await a.setViewportSize({width:1320,height:900});
  await openBookManagement(b);
  await click(b,'refresh');
  await click(b,'bookEnter:'+shareId);
  await b.getByText('景区午餐',{exact:true}).first().waitFor();
  assert.doesNotMatch(await b.locator('body').textContent(),/个人事项/);
  for(const key of ['chat','new','nav:wallet','nav:check','nav:categories','nav:db','bookCreate']){
    assert.equal(await button(b,key).count(),0,key);
  }
  const expenseId=owner.ledger.at(-1).id;
  await click(b,'bill:'+expenseId);
  for(const action of ['credit','moveBook','ctAssign'])assert.equal(await button(b,action+':'+expenseId).count(),0);
  await click(b,'close');
  assert.ok(!b.url().includes(shareId));
  await click(b,'bookReturn');
  await button(b,'bill:private-member').waitFor({state:'attached'});
  await openBookManagement(b);
  await click(b,'bookEnter:'+shareId);
  await b.getByText('景区午餐',{exact:true}).first().waitFor();
  await grant(a,member.memberCode,'晓宁','editor',true);
  await click(b,'refresh');
  assert.equal(await button(b,'chat').count(),0);
  await post(b,true);
  await click(b,'bill:'+expenseId);
  await click(b,'credit:'+expenseId);
  await field(b,'金额').fill('3.04');
  await field(b,'备注').fill('示例退款');
  await field(b,'账户').selectOption(wallet);
  await b.locator('#panel [type="submit"]').click();
  await b.locator('#panel[data-purpose="commit"]').waitFor();
  await submit(b);
  assert.equal(owner.ledger.at(-1).original,expenseId);
  assert.equal(owner.ledger.find(row=>row.id===expenseId).net,2500);
  assert.equal(member.ledger.length,1);
  assert.deepEqual(requests.filter(q=>q.actor===member&&q.action!=='data').map(q=>[q.action,q.share]),
    [['preview',shareId],['manual',shareId],['preview',shareId],['manual',shareId]]);

  // A downgrade invalidates an open editor, but keeps the book readable.
  const foreground = () => b.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await click(b,'new');
  await field(b,'备注').fill('权限变更前的草稿');
  await click(a,'refresh');
  await grant(a,member.memberCode,'晓宁','viewer',true);
  await foreground();
  await b.locator('dialog[open]').waitFor({state:'hidden'});
  await b.getByText('景区午餐',{exact:true}).first().waitFor();
  assert.equal(await button(b,'new').count(),0);
  await grant(a,member.memberCode,'晓宁','editor',true);
  await foreground();

  // Revoke access while a member is drafting. Foreground revalidation must
  // remove the old records and detached form, even if the private revision differs.
  await click(b,'new');
  await field(b,'备注').fill('临时草稿');
  await click(a,'bookRemove:'+bookId+':'+member.memberCode);
  await submit(a);
  assert.deepEqual(custom().members.map(m=>m.code),[secondCode]);
  await foreground();
  await button(b,'bill:private-member').waitFor({state:'attached'});
  assert.equal(await b.locator('#drawer *').count(),0);
  assert.doesNotMatch(await b.locator('body').textContent(),/景区午餐|旅行补贴|临时草稿|家庭旅行/);
  await openBookManagement(b);
  assert.equal(await button(b,'bookEnter:'+shareId).count(),0);
  assert.deepEqual(errors,[]);
}

mkdirSync(results,{recursive:true});
const executablePath = [process.env.QZ_CHROME,'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(f=>f&&existsSync(f));
const browser = await chromium.launch({headless:true,executablePath});
try{
  await run(browser);
  console.log('青账浏览器通过新增及改名、空账本删除、多人授权、共享收支与退款、权限切换、撤权清屏和窄屏布局测试。');
}catch(e){
  for(const context of browser.contexts())for(const page of context.pages())console.error((await page.locator('body').innerText()).slice(0,800));
  throw errors[0]||e;
}finally{await browser.close();}
