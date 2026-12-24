// Unified 往来单 view. Synthetic data only; no network or real ledger.
import assert from 'node:assert/strict';
import {existsSync,readFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {projectCategories} from '../domain/categories.mjs';
import {plan} from '../domain/logic.mjs';

const origin='https://qingzhang.test';
const dist=new URL('../dist/',import.meta.url);
const results=new URL('../test-results/',import.meta.url);
const headers=Object.fromEntries(readFileSync(new URL('_headers',dist),'utf8').trim().split('\n').slice(1)
 .map(line=>[line.slice(0,line.indexOf(':')).trim(),line.slice(line.indexOf(':')+1).trim()]));
const today=new Date(Date.now()+28800000).toISOString().slice(0,10);
const personal='个人支出',family='家庭共同开支';
const errors=[];

const raw={revision:9,accountEmail:'owner@example.test',memberCode:'00000000-0000-4000-8000-000000000009',
 books:[{id:'personal',name:personal,purpose:'个人日常支出',role:'owner',members:[]},
        {id:'family',name:family,purpose:'家庭共同开支',role:'owner',members:[]}],
 categories:[],imports:[],batches:[],warnings:[],accountBases:[],
 accountPrefs:[
  {name:'现金',alias:'',group:'个人资产',ownerType:'本人',owner:'',book:personal},
  {name:'招行卡',alias:'',group:'个人资产',ownerType:'本人',owner:'',book:personal},
  {name:'往来款·老张',alias:'',group:'往来款',ownerType:'',owner:'',book:''},
  {name:'往来款·小李',alias:'',group:'往来款',ownerType:'',owner:'',book:''},
  {name:'往来款·清零',alias:'',group:'往来款',ownerType:'',owner:'',book:''}
 ],
 review:{notes:{},warning:'',version:'9'},
 ledger:[
  {id:'adv-open',date:today,time:'09:00',kind:'支出',amount:100000,net:100000,outstanding:60000,
   purpose:'公司代报销',company:'星河公司',category:'差旅',sub:'',account:'招行卡',source:'手动记账',memo:'差旅垫付',party:'铁路',project:'项目A'},
  {id:'adv-pay',date:today,time:'10:00',kind:'报销回款',amount:40000,net:0,outstanding:0,original:'adv-open',
   category:'',sub:'',account:'招行卡',source:'手动记账',memo:'星河回款',party:'星河公司'},
  {id:'adv-settled',date:today,time:'09:10',kind:'支出',amount:20000,net:15000,outstanding:0,
   purpose:'公司代报销',company:'远山公司',category:'办公',sub:'',account:'招行卡',source:'手动记账',memo:'办公垫付',party:'文具店'},
  {id:'adv-refund',date:today,time:'10:10',kind:'退款',amount:5000,net:0,outstanding:0,original:'adv-settled',
   category:'',sub:'',account:'招行卡',source:'手动记账',memo:'部分退回',party:'文具店'},
  {id:'loan-open',date:today,time:'11:00',kind:'转账',amount:50000,net:0,transferMode:'借款',
   fromOwner:'本人',toOwner:'张三',fromBook:personal,toBook:personal,account:'招行卡',toAccount:'现金',
   source:'手动记账',memo:'借给张三',category:'',sub:''},
  {id:'loan-repay',date:today,time:'12:00',kind:'还款',amount:20000,net:0,transferMode:'还款',loanId:'loan-open',
   fromOwner:'张三',toOwner:'本人',fromBook:personal,toBook:personal,account:'现金',toAccount:'招行卡',
   source:'手动记账',memo:'张三还款',category:'',sub:''},
  {id:'legacy-borrow',date:today,time:'13:00',kind:'转账',amount:30000,net:0,account:'往来款·老张',toAccount:'现金',
   source:'手动记账',memo:'向老张借入',category:'',sub:''},
  {id:'legacy-repay',date:today,time:'13:10',kind:'转账',amount:10000,net:0,account:'现金',toAccount:'往来款·老张',
   source:'手动记账',memo:'还给老张',category:'',sub:''},
  {id:'legacy-receivable',date:today,time:'13:20',kind:'转账',amount:12345,net:0,account:'现金',toAccount:'往来款·小李',
   source:'手动记账',memo:'借给小李',category:'',sub:''},
  {id:'legacy-zero-out',date:today,time:'13:30',kind:'转账',amount:5000,net:0,account:'往来款·清零',toAccount:'现金',
   source:'手动记账',memo:'临时借入',category:'',sub:''},
  {id:'legacy-zero-back',date:today,time:'13:40',kind:'转账',amount:5000,net:0,account:'现金',toAccount:'往来款·清零',
   source:'手动记账',memo:'全额归还',category:'',sub:''}
 ]
};
let data=projectCategories(raw);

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
   if(url.pathname==='/api/account'){
    assert.equal(request.method(),'POST');
    const body=request.postDataJSON();
    assert.equal(body.revision,data.revision);
    const now=new Date(Date.now()+28800000).toISOString();
    const {changes}=plan(data,'account',body,body.name,now.slice(0,10),now.slice(11,16));
    const next=structuredClone(data);
    for(const {kind,key,value} of changes){
     const list={pref:next.accountPrefs,base:next.accountBases}[kind];
     const i=list.findIndex(x=>x.name===key);
     if(i===-1){if(value!==null)list.push(value);}else if(value===null)list.splice(i,1);else list[i]=value;
    }
    next.revision++;
    data=next;
    await route.fulfill({status:200,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Qingzhang-Session':'session-test'},body:JSON.stringify({ok:true,revision:data.revision})});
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
 return page;
}

async function run(browser){
 const page=await open(browser);
 await page.locator('[data-go="nav:dues"]').first().evaluate(el=>el.click());
 await page.getByRole('heading',{name:'往来',exact:true}).first().waitFor();
 let body=await page.locator('#stage').innerText();
 assert.ok(body.includes('往来单'));
 assert.ok(body.includes('星河公司'));
 assert.ok(body.includes('张三'));
 assert.ok(body.includes('老张'));
 assert.ok(body.includes('小李'));
 const tbody=()=>page.locator('.due-table tbody').innerText();
 assert.ok(!(await tbody()).includes('远山公司'),'已结清垫付应默认折叠');
 assert.ok(!(await tbody()).includes('清零'),'净额为零的往来款应默认折叠');
 assert.ok(body.includes('应收待结清'));
 assert.equal(await page.locator('[data-go="dueExport"]').count(),1);
 assert.ok(body.includes('¥1,023.45'),'应收待结清合计应为垫付600 + 借款300 + 历史往来123.45');
 assert.ok(body.includes('¥200.00'),'应付待结清合计应为老张200');

 // Counterparty summary: one object card aggregates its open claims, and
 // clicking it filters the claim list to that object only.
 const partyCard=page.locator('.due-party').filter({hasText:'星河公司'}).first();
 assert.ok((await partyCard.innerText()).includes('应收 ¥600.00'));
 assert.ok((await partyCard.innerText()).includes('1 张往来单'));
 await partyCard.click();
 assert.ok((await tbody()).includes('星河公司'));
 assert.ok(!(await tbody()).includes('张三'));
 await page.locator('[data-go="reset"]').click();
 // Old entry points now lead to the same 往来单 view pre-filtered by source.
 await page.locator('[data-go="nav:brief"]').first().evaluate(el=>el.click());
 await page.locator('[data-go="dueFrom:advance"]').first().click();
 await page.getByRole('heading',{name:'往来',exact:true}).first().waitFor();
 assert.ok((await tbody()).includes('星河公司'));
 assert.ok(!(await tbody()).includes('张三'));
 await page.locator('[data-go="reset"]').click();
 await page.locator('[data-go="nav:loans"]').first().evaluate(el=>el.click());
 await page.locator('[data-go="dueFrom:loan"]').first().click();
 await page.getByRole('heading',{name:'往来',exact:true}).first().waitFor();
 assert.ok((await tbody()).includes('张三'));
 assert.ok(!(await tbody()).includes('星河公司'));
 await page.locator('[data-go="reset"]').click();

 // Expanding the settled tab shows folded rows; history stays present.
 await page.locator('[data-go="dueState:settled"]').click();
 body=await tbody();
 assert.ok(body.includes('远山公司'));
 assert.ok(body.includes('清零'));
 assert.ok(!body.includes('星河公司'));
 assert.ok(body.includes('已结清'));
 await page.locator('[data-go="dueState:all"]').click();
 body=await tbody();
 assert.ok(body.includes('星河公司')&&body.includes('远山公司')&&body.includes('清零'));

 // One 往来单 links many transactions (original + repayment).
 const row=page.locator('tr[data-go^="dueShow:"]').filter({hasText:'星河公司'}).first();
 await row.click();
 const dialog=page.locator('dialog[open]');
 await dialog.getByText('关联交易（2）').waitFor();
 let text=await dialog.innerText();
 assert.ok(text.includes('差旅垫付')&&text.includes('星河回款'));
 assert.ok(text.includes('¥600.00'));
 await dialog.locator('[data-go="bill:adv-open"]').click();
 await page.getByText('流水详情',{exact:true}).waitFor();
 await page.locator('dialog[open] [data-go="close"]').last().click();
 await page.locator('dialog[open]').waitFor({state:'hidden'});

 // The legacy legacy amount is shown as a historical balance, not a bank balance.
 await page.locator('tr[data-go^="dueShow:"]').filter({hasText:'老张'}).first().click();
 await page.locator('dialog[open]').getByText('关联交易（2）').waitFor();
 assert.ok((await page.locator('dialog[open]').innerText()).includes('往来款余额'));
 await page.locator('dialog[open] [data-go="close"]').last().click();

 // Persist counterparty kind + settled status through the real account form.
 const now=new Date(Date.now()+28800000).toISOString();
 await page.locator('[data-go="nav:wallet"]').first().evaluate(el=>el.click());
 await page.locator('.accList').waitFor();
 await page.locator('.accLine').filter({hasText:'往来款·老张'}).first().click();
 await page.getByRole('button',{name:'编辑账户'}).click();
 await page.locator('#panel [name="partyKind"]').selectOption('个人');
 await page.locator('#panel [name="status"]').selectOption('settled');
 await page.locator('#panel [type="submit"]').click();
 await page.getByText('账户已保存到云端',{exact:false}).waitFor();
 const saved=data.accountPrefs.find(a=>a.name==='往来款·老张');
 assert.equal(saved.partyKind,'个人');
 assert.equal(saved.status,'settled');
 assert.equal(saved.group,'往来款');
 assert.equal(saved.ownerType,'');
 assert.equal(await page.locator('.accLine').filter({hasText:'往来款·老张'}).count(),0,'已结清账户默认应隐藏');
 await page.getByRole('button',{name:/显示已结清账户/}).click();
 assert.ok((await page.locator('.accLine').filter({hasText:'往来款·老张'}).first().innerText()).includes('个人'));
 assert.ok((await page.locator('.accLine').filter({hasText:'往来款·老张'}).first().innerText()).includes('已结清'));
 await page.locator('[data-go="nav:dues"]').first().evaluate(el=>el.click());
 await page.locator('.due-list').waitFor();
 assert.ok(!(await tbody()).includes('老张'),'标记已结清的往来款不应出现在待结清往来单');
 await page.locator('[data-go="dueState:settled"]').click();
 assert.ok((await tbody()).includes('老张'));

 for(const width of [390,320]){
  await page.setViewportSize({width,height:844});
  await page.locator('[data-go="nav:dues"]').first().evaluate(el=>el.click());
  await page.waitForTimeout(10);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,width+'px 往来页横向溢出');
 }
 assert.deepEqual(errors,[]);
 console.log('往来单视图通过：三类来源汇总、多笔关联交易、待结清/已结清折叠与金额核对。');
}

mkdirSync(results,{recursive:true});
const executablePath=[process.env.QZ_CHROME,'C:/Program Files/Google/Chrome/Application/chrome.exe',
 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe',
 '/usr/bin/chromium','/usr/bin/google-chrome'].find(p=>p&&existsSync(p));
const browser=await chromium.launch({headless:true,executablePath});
try{await run(browser);}
catch(e){for(const context of browser.contexts())for(const page of context.pages())console.error((await page.locator('body').innerText()).slice(0,1200));throw errors[0]||e;}
finally{await browser.close();}
