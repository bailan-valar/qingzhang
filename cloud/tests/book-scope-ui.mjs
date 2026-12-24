// The global book selector must survive navigation and never widen the scope
// on its own. All records below are synthetic; no real ledger is read or written.
import assert from 'node:assert/strict';
import {existsSync,readFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {projectCategories} from '../domain/categories.mjs';

const origin='https://qingzhang.test';
const dist=new URL('../dist/',import.meta.url);
const results=new URL('../test-results/',import.meta.url);
const headers=Object.fromEntries(readFileSync(new URL('_headers',dist),'utf8').trim().split('\n').slice(1)
 .map(line=>[line.slice(0,line.indexOf(':')).trim(),line.slice(line.indexOf(':')+1).trim()]));
const today=new Date(Date.now()+28800000).toISOString().slice(0,10);
const personal='个人支出',family='家庭共同开支',trip='周末旅行';
const books=[
 {id:'personal',name:personal,purpose:'个人日常支出',role:'owner',members:[]},
 {id:'family',name:family,purpose:'家庭共同开支',role:'owner',members:[]},
 {id:'trip',name:trip,purpose:'家庭共同开支',role:'owner',members:[]}
];
const raw={
 revision:4,accountEmail:'owner@example.test',memberCode:'00000000-0000-4000-8000-000000000009',books,
 categories:[],imports:[],batches:[],warnings:[],accountBases:[],
 review:{notes:{},warning:'',version:'4'},
 accountPrefs:[
  {name:'现金',alias:'',group:'个人资产',ownerType:'本人',owner:'',book:personal},
  {name:'家庭卡',alias:'',group:'个人资产',ownerType:'本人',owner:'',book:family},
  {name:'旅行卡',alias:'',group:'个人资产',ownerType:'本人',owner:'',book:trip},
  {name:'未归类卡',alias:'',group:'待分类',ownerType:'',owner:'',book:''}
 ],
 ledger:[
  {id:'p-food',date:today,time:'10:00',kind:'支出',amount:10000,net:10000,category:'吃',sub:'',
   purpose:'个人日常支出',book:personal,account:'现金',source:'手动记账',memo:'个人午餐',outstanding:0},
  {id:'p-salary',date:today,time:'09:00',kind:'收入',amount:200000,net:200000,category:'工资',sub:'',
   book:personal,account:'现金',source:'手动记账',memo:'个人工资',outstanding:0},
  {id:'f-goods',date:today,time:'11:00',kind:'支出',amount:30000,net:30000,category:'日用购物',sub:'',
   purpose:'家庭共同开支',book:family,account:'家庭卡',source:'手动记账',memo:'家庭购物',outstanding:0},
  {id:'t-travel',date:today,time:'12:00',kind:'支出',amount:20000,net:20000,category:'出行',sub:'',
   purpose:'家庭共同开支',book:trip,account:'旅行卡',source:'手动记账',memo:'旅行车费',outstanding:0}
 ]
};
const data=projectCategories(raw);
const errors=[];

async function open(browser){
 const context=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN',serviceWorkers:'block'});
 await context.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  try{
   assert.equal(url.origin,origin);
   if(url.pathname==='/api/data'){
    assert.equal(request.method(),'GET');
    await route.fulfill({status:200,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Qingzhang-Session':'session-test'},body:JSON.stringify(data)});
    return;
   }
   assert.ok(!url.pathname.startsWith('/api/'),'unexpected API '+url.pathname);
   const file=url.pathname.slice(1)||'index.html';
   assert.match(file,/^[a-z-]+\.(js|html|css|svg)$/);
   await route.fulfill({path:fileURLToPath(new URL(file,dist)),headers});
  }catch(e){errors.push(e);await route.abort();}
 });
 const page=await context.newPage();
 page.on('pageerror',e=>errors.push(e));
 page.setDefaultTimeout(6000);
 await page.goto(origin);
 await page.getByText('最近流水',{exact:true}).waitFor();
 return {context,page};
}

const pickerButton=page=>page.locator('#book-scope .bk-picker-button');
const pickerPanel=page=>page.locator('#book-scope #bk-picker-panel');
const pickerLabel=async page=>(await pickerButton(page).locator('.bk-picker-value').textContent()).trim();
const nav=async(page,view)=>{await page.locator('[data-go="nav:'+view+'"]').first().evaluate(el=>el.click());};
const scopeBtn=(page,name)=>pickerPanel(page).locator('[data-go="switchBook:'+name+'"]');
const pressed=page=>pickerPanel(page).locator('[data-go^="switchBook:"][aria-pressed="true"]').evaluateAll(nodes=>nodes.map(n=>n.dataset.go.slice('switchBook:'.length)||'全部账本'));
const bookParams=page=>new URL(page.url()).searchParams.getAll('book');
async function openPicker(page){
 if(!(await pickerPanel(page).count()))await pickerButton(page).click();
 await pickerPanel(page).waitFor();
}

async function run(browser){
 const {page}=await open(browser);

 // The sidebar holds one compact, closed-by-default dropdown, not an
 // always-expanded list and not a copy above the page.
 assert.equal(await page.locator('aside > #book-scope').count(),1);
 assert.equal(await page.locator('main #book-scope, main .bk-chooser, main .bk-picker').count(),0);
 assert.equal(await pickerButton(page).getAttribute('aria-expanded'),'false');
 assert.equal(await pickerPanel(page).count(),0,'账本下拉默认应收起');
 assert.equal(await pickerLabel(page),'全部账本');
 assert.equal(await page.locator('#book-scope .bk-manage-option').count(),0);
 assert.equal(await page.locator('aside nav [data-go="nav:books"]').count(),0,'账本管理不应再单列在侧栏导航');
 assert.equal(await page.locator('aside').evaluate(el=>el.scrollHeight<=el.clientHeight+1),true,'默认桌面侧栏应完整显示账本选择和全部导航');
 const navTop=await page.locator('aside nav').evaluate(el=>el.offsetTop);
 await pickerButton(page).click();
 await pickerPanel(page).waitFor();
 assert.equal(await pickerButton(page).getAttribute('aria-expanded'),'true');
 assert.equal(await page.locator('#book-scope [data-go^="switchBook:"]').count(),4);
 assert.deepEqual(await pressed(page),['全部账本']);
 assert.equal((await page.locator('#book-scope .bk-manage-option').textContent()).trim(),'账本管理');
 assert.equal(await page.locator('aside nav').evaluate(el=>el.offsetTop),navTop,'下拉应是浮层，不应把导航推下去');
 // Clicking outside dismisses the dropdown without changing the book scope.
 await page.locator('main h1').click();
 await page.waitForFunction(()=>!document.querySelector('#book-scope .bk-picker-panel'));
 assert.equal(await pickerButton(page).getAttribute('aria-expanded'),'false');
 assert.equal(await pickerLabel(page),'全部账本');
 assert.deepEqual(bookParams(page),[]);

 // Pick one book: the dropdown closes and all pages use that scope.
 await pickerButton(page).click();
 await pickerPanel(page).waitFor();
 await scopeBtn(page,'家庭共同开支').click();
 await page.getByText('家庭购物',{exact:true}).first().waitFor();
 assert.equal(await pickerLabel(page),'家庭共同开支');
 assert.equal(await pickerPanel(page).count(),0,'单选后下拉应收起');
 assert.equal(await pickerButton(page).getAttribute('aria-expanded'),'false');
 assert.deepEqual(bookParams(page),['family']);
 assert.equal(await page.getByText('个人午餐',{exact:true}).count(),0);
 await openPicker(page);
 assert.deepEqual(await pressed(page),['家庭共同开支']);
 await page.keyboard.press('Escape');
 await page.waitForFunction(()=>!document.querySelector('#book-scope .bk-picker-panel'));

 // The trigger keeps its value through navigation.
 await nav(page,'pie');
 await page.getByRole('heading',{name:'家庭共同开支构成'}).waitFor();
 assert.equal(await pickerLabel(page),'家庭共同开支');

 // A book without income must show an empty income composition. It must not
 // fall back to all books and reveal the personal salary.
 await page.locator('[data-go="statMode:income"]').click();
 await page.getByText('所选期间没有收入记录',{exact:true}).waitFor();
 let body=await page.locator('body').innerText();
 assert.ok(!body.includes('¥2,000.00'),'收入统计退回了其他账本');
 assert.ok(!body.includes('个人工资'));
 assert.equal(await pickerLabel(page),'家庭共同开支');
 assert.ok(!('收入构成'===await page.locator('.stat-panel h2').innerText()));
 await openPicker(page);
 assert.deepEqual(await pressed(page),['家庭共同开支']);
 await page.keyboard.press('Escape');

 // Category counts follow the same scope. Clicking a category count to open
 // details must not clear the book filter.
 await nav(page,'categories');
 await page.locator('.ct-manager').waitFor();
 const counts=await page.locator('.ct-row').evaluateAll(rows=>Object.fromEntries(rows.map(r=>[
  r.querySelector('.ct-label b')?.textContent??'',r.querySelector('.ct-count')?.textContent.trim()??''
 ])));
 assert.equal(counts['日用购物'],'1 笔');
 assert.equal(counts['吃'],'—','个人账本的分类笔数不应出现在家庭范围中');
 const goodsRow=page.locator('.ct-row').filter({has:page.locator('.ct-label b',{hasText:'日用购物'})}).first();
 await goodsRow.locator('.ct-count button').click();
 await page.getByRole('heading',{name:'收支明细'}).waitFor();
 assert.equal(await pickerLabel(page),'家庭共同开支');
 assert.deepEqual(bookParams(page),['family']);
 assert.ok((await page.locator('body').innerText()).includes('家庭购物'));
 assert.ok(!(await page.locator('body').innerText()).includes('个人午餐'));
 // 承担方 is its own filter, separate from book and category.
 assert.equal(await page.locator('#stage select[name="bearer"]').count(),1);
 await page.locator('#stage select[name="bearer"]').selectOption('家庭');
 await page.getByText('家庭购物',{exact:true}).first().waitFor();
 await page.locator('#stage select[name="bearer"]').selectOption('本人');
 await page.waitForTimeout(50);
 assert.equal(await page.getByText('家庭购物',{exact:true}).count(),0);

 // Multi-select lives inside the same dropdown. It stays open while checking
 // books; 「完成」 closes it and the URL restores the merged scope on reload.
 await page.locator('[data-go="reset"]').click();
 await openPicker(page);
 await page.locator('#book-scope [data-go="bookMode"]').click();
 assert.equal(await page.locator('#book-scope .bk-mode').innerText(),'完成');
 await scopeBtn(page,'个人支出').click();
 await page.getByText('个人午餐',{exact:true}).first().waitFor();
 assert.deepEqual(await pressed(page),['个人支出','家庭共同开支']);
 assert.equal(await pickerPanel(page).count(),1,'多选期间下拉保持打开');
 await page.locator('#book-scope [data-go="bookMode"]').click();
 assert.equal(await pickerPanel(page).count(),0,'点多选完成后下拉收起');
 assert.equal(await page.locator('#book-scope .bk-mode').count(),0);
 assert.equal(await pickerLabel(page),'已选 2 本');
 assert.deepEqual(bookParams(page),['personal','family']);
 await page.reload();
 await page.getByText('最近流水',{exact:true}).waitFor();
 assert.equal(await pickerLabel(page),'已选 2 本');
 await openPicker(page);
 assert.deepEqual(await pressed(page),['个人支出','家庭共同开支']);
 assert.equal(await page.locator('#book-scope .bk-mode').innerText(),'多选');
 await scopeBtn(page,'家庭共同开支').click();
 assert.equal(await pickerLabel(page),'家庭共同开支');
 assert.deepEqual(bookParams(page),['family']);

 // Accounting pages follow the scope: a family account and unassigned accounts
 // remain visible; another book's accounts do not.
 await nav(page,'wallet');
 await page.locator('.accList').waitFor();
 let accounts=await page.locator('.accLine').allInnerTexts();
 assert.ok(accounts.some(s=>s.includes('家庭卡')));
 assert.ok(accounts.some(s=>s.includes('未归类卡')));
 assert.ok(!accounts.some(s=>s.includes('现金')));
 assert.ok(!accounts.some(s=>s.includes('旅行卡')));
 assert.match(await page.locator('.accHero .btxt').innerText(),/家庭共同开支/);

 // Account-wide pages explain their scope inside their own content, not below
 // the book picker, and keep the saved selection. Only the compact trigger is
 // shown until the dropdown is opened.
 // 测试核对 only exists while legacy test-zone review notes remain. After the
   // test-to-live promotion it is intentionally absent from the navigation.
 const accountWideNotes={brief:'公司报销按账号管理',intake:'待整理按账号查看',db:'整库备份按账号导出',inbox:'导入记录按账号查看'};
   if(await page.locator('aside [data-go="nav:check"]').count())accountWideNotes.check='核对中心按账号查看';
 for(const [accountView,note] of Object.entries(accountWideNotes)){
  await nav(page,accountView);
  await page.locator('#stage > .bk-scope-note').getByText(note).waitFor();
  assert.equal(await page.locator('#book-scope .bk-scope-note').count(),0,'范围说明不应贴在下拉框下');
  assert.equal(await pickerButton(page).count(),1,accountView+' 仍应在侧栏显示账本下拉');
  assert.equal(await pickerLabel(page),'家庭共同开支');
  assert.equal(await page.locator('#book-scope [data-go^="switchBook:"]').count(),0,'收起时不渲染选项');
  assert.equal(await page.locator('main #book-scope, main .bk-chooser').count(),0);
 }

 // The dropdown includes the book-management entry. Choosing it opens the
 // management page and leaves the active book scope untouched.
 await nav(page,'home');
 await openPicker(page);
 assert.equal((await page.locator('#book-scope .bk-manage-option').textContent()).trim(),'账本管理');
 await page.locator('#book-scope .bk-manage-option').click();
 await page.getByRole('heading',{name:'账本管理',exact:true}).waitFor();
 assert.equal(await pickerPanel(page).count(),0,'从下拉进入账本管理后下拉收起');
 await page.locator('#stage > .bk-scope-note').getByText('这里管理账号下的全部账本').waitFor();
 assert.equal(await page.locator('#book-scope .bk-scope-note').count(),0,'账本管理说明应在页内，不在下拉框下');
 assert.equal(await page.locator('aside nav [data-go="nav:books"]').count(),0,'账本管理只保留在下拉入口');
 assert.equal(await pickerLabel(page),'家庭共同开支');
 assert.equal(await page.locator('#book-scope [data-go^="switchBook:"]').count(),0);
 await nav(page,'home');
 assert.equal(await page.locator('#stage > .bk-scope-note').count(),0,'普通账目页不应出现账号级说明');

 // Width sweep: the trigger is visible in the fixed sidebar on desktop and in
 // the menu drawer on small screens. Opening the dropdown must fit the viewport
 // without pushing navigation or creating horizontal overflow.
 for(const width of [320,390,1024,1280]){
  await page.setViewportSize({width,height:width>1020?900:844});
  for(const view of ['home','pie','wallet','categories']){
   await nav(page,view);
   await page.waitForTimeout(10);
   assert.equal(await page.locator('aside > #book-scope').count(),1,width+'px 账本选择应在侧栏');
   assert.equal(await page.locator('main #book-scope, main .bk-chooser, main .bk-picker').count(),0,width+'px 页面顶部仍有账本选择');
   if(width>1020){
    assert.ok(await pickerButton(page).isVisible(),width+'px 侧栏账本下拉不可见');
    assert.equal(await pickerButton(page).getAttribute('aria-expanded'),'false');
    assert.equal(await page.locator('aside').evaluate(el=>el.scrollHeight<=el.clientHeight+1),true,width+'px 侧栏不应被撑出滚动');
    await pickerButton(page).click();
    await pickerPanel(page).waitFor();
    const pb=await pickerPanel(page).boundingBox();
    assert.ok(pb&&pb.x>=0&&pb.x+pb.width<=width,width+'px 账本下拉超出视口');
    assert.ok(await page.locator('#book-scope .bk-mode').isVisible());
    assert.ok(await page.locator('#book-scope .bk-manage-option').isVisible());
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!document.querySelector('#book-scope .bk-picker-panel'));
   }else{
    await page.locator('header [data-go="menu"]').click();
    await page.waitForFunction(()=>document.body.classList.contains('open'));
    await page.waitForTimeout(220);
    assert.ok(await pickerButton(page).isVisible(),width+'px 抽屉内账本下拉不可见');
    const box=await pickerButton(page).boundingBox();
    assert.ok(box&&box.x>=0&&box.x+box.width<=width,width+'px 抽屉内账本下拉不在视口内');
    await pickerButton(page).click();
    await pickerPanel(page).waitFor();
    const pb=await pickerPanel(page).boundingBox();
    assert.ok(pb&&pb.x>=0&&pb.x+pb.width<=width,width+'px 抽屉内下拉选项超出视口');
    assert.ok(await page.locator('#book-scope .bk-mode').isVisible(),width+'px 抽屉内多选不可见');
    assert.ok(await page.locator('#book-scope .bk-manage-option').isVisible(),width+'px 抽屉内账本管理不可见');
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!document.querySelector('#book-scope .bk-picker-panel'));
    assert.equal(await page.evaluate(()=>document.body.classList.contains('open')),true,'Esc 只关下拉，不关闭抽屉');
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!document.body.classList.contains('open'));
    await page.waitForTimeout(220);
   }
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,width+'px 横向溢出:'+view);
  }
 }

 // A narrow-screen picker is in the drawer: a single choice reveals the
 // filtered page, while multi-select stays open until 「完成」.
 await page.setViewportSize({width:390,height:844});
 await nav(page,'home');
 await page.locator('header [data-go="menu"]').click();
 await page.waitForFunction(()=>document.body.classList.contains('open'));
 await page.waitForTimeout(220);
 await pickerButton(page).click();
 await pickerPanel(page).waitFor();
 await scopeBtn(page,'个人支出').click();
 await page.waitForFunction(()=>!document.body.classList.contains('open'));
 await page.getByText('个人午餐',{exact:true}).first().waitFor();
 assert.equal(await pickerLabel(page),'个人支出');
 assert.equal(await pickerPanel(page).count(),0);
 assert.deepEqual(bookParams(page),['personal']);
 await page.locator('header [data-go="menu"]').click();
 await page.waitForTimeout(220);
 await pickerButton(page).click();
 await pickerPanel(page).waitFor();
 await page.locator('#book-scope [data-go="bookMode"]').click();
 assert.equal(await page.locator('#book-scope .bk-mode').innerText(),'完成');
 await scopeBtn(page,'家庭共同开支').click();
 assert.deepEqual(await pressed(page),['个人支出','家庭共同开支']);
 assert.equal(await page.evaluate(()=>document.body.classList.contains('open')),true,'多选时抽屉和下拉保持打开');
 await page.locator('#book-scope [data-go="bookMode"]').click();
 await page.waitForFunction(()=>!document.body.classList.contains('open'));
 assert.equal(await pickerLabel(page),'已选 2 本');
 assert.equal(await pickerPanel(page).count(),0);
 assert.deepEqual(bookParams(page),['personal','family']);
 if(errors.length)throw errors[0];
 console.log('浏览器通过侧栏账本下拉：默认收起、单选、多选、账本管理入口、跨页保持、账号级提示与窄屏抽屉。');
}
mkdirSync(results,{recursive:true});
const executablePath=[process.env.QZ_CHROME,'C:/Program Files/Google/Chrome/Application/chrome.exe',
 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe',
 '/usr/bin/chromium','/usr/bin/google-chrome'].find(p=>p&&existsSync(p));
const browser=await chromium.launch({headless:true,executablePath});
try{
 await run(browser);
}catch(e){
 for(const context of browser.contexts())for(const page of context.pages())console.error((await page.locator('body').innerText()).slice(0,1200));
 throw errors[0]||e;
}finally{await browser.close();}
