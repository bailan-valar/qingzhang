// Per-user in-memory ledgers, a local Auth double and a private Chromium profile.
// No external services, real user files, Supabase keys or local ledger are used.
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,readFileSync,mkdirSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {handle} from '../worker.mjs';
import {plan} from '../domain/logic.mjs';
import {projectCategories} from '../domain/categories.mjs';

const user='00000000-0000-4000-8000-000000000001';
const user2='00000000-0000-4000-8000-000000000002';
const reviewer='00000000-0000-4000-8000-000000000003';
const email='reader@example.invalid', other='other@example.invalid';
const reviewEmail='reviewer@example.invalid';
const addressFor=id=>id===user?email:id===reviewer?reviewEmail:other;
const password='local-Only-1223', secondPassword='replace-Test-1223';
const json=(obj,status=200)=>Response.json(obj,{status});
const assets=new URL('../dist/',import.meta.url);
const allowed=readFileSync(new URL('_headers',assets),'utf8').trim().split('\n').slice(1);
const resultDir=new URL('../test-results/',import.meta.url);
const instant=process.argv.includes('--instant');
const reviewOnly=process.env.QZ_REVIEW_ONLY==='1';
const pkce=instant||process.argv.includes('--pkce');
const env={
  QZ_INSTANT_SIGNUP:instant?'1':undefined,
  AUTH_EMAIL_MODE:pkce?'pkce':undefined,
  SUPABASE_URL:'https://isolated.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_simulated',
  AUTH_LIMIT:{limit:async()=>({success:true})},
  ASSETS:{fetch(req){
    let name=new URL(req.url).pathname.slice(1)||'index.html';
    if (name==='confirm') name='confirm.html';
    if(!/^[a-z-]+\.(js|html|css|svg)$/.test(name)||!existsSync(new URL(name,assets)))return new Response(null,{status:404});
    const headers=new Headers();
    for (const entry of allowed) {
      const n=entry.indexOf(':'); headers.set(entry.slice(0,n).trim(),entry.slice(n+1).trim());
    }
    headers.set('Content-Type',({html:'text/html',js:'text/javascript',css:'text/css',svg:'image/svg+xml'})[name.split('.')[1]]+'; charset=utf-8');
    return new Response(readFileSync(new URL(name,assets)),{headers});
  }}
};

// Use the production planner on raw rows. Project categories only for reads,
// and never take the ledger owner from a request parameter.
function fakeLedger() {
  const books=new Map();
  function book(id) {
    if(!books.has(id))books.set(id,{
      revision:1,touched:new Date().toISOString(),ledger:[],categories:[],imports:[],batches:[],
      review:{notes:{},warning:'',version:'1'},accountBases:[],accountPrefs:[],warnings:[]
    });
    return books.get(id);
  }
  function execute(owner,{action,payload}){
    const data=book(owner);
    if(action==='data')return json({...projectCategories(data),accountEmail:addressFor(owner)});
    if(payload.revision!==data.revision)return json({error:'账本已在其他页面更新，请刷新后再提交。'},409);
    const id='QZ-'+randomUUID();
    const now=new Date(Date.now()+8*3600000).toISOString();
    let operation;
    try{operation=plan(data,action,payload,id,now.slice(0,10),now.slice(11,16));}
    catch(error){return json({error:error.message},400);}
    const {changes,result}=operation;
    if(action==='preview'){
      assert.equal(changes.length,0);
      return json({...result,revision:data.revision});
    }
    assert.ok(changes.length);
    const next=structuredClone(data);
    for(const {kind,key,value} of changes){
      if(kind==='note'){next.review.notes[key]=value;continue;}
      if(kind==='import'||kind==='batch'){
        const list=kind==='import'?next.imports:next.batches;
        const index=list.findIndex(row=>row.scope+'-'+row.id===key);
        if(index!==-1)list.splice(index,1);
        if(value!==null)list.push(value);
        continue;
      }
      const list={ledger:next.ledger,category:next.categories,base:next.accountBases,pref:next.accountPrefs}[kind];
      const index=list.findIndex(row=>(row.id??row.name)===key);
      if(index!==-1)list.splice(index,1);
      if(value!==null)list.push(value);
    }
    next.revision++;
    next.touched=new Date().toISOString();
    next.review.version=String(next.revision);
    books.set(owner,next);
    return json({ok:true,revision:next.revision,...result,...(action==='manual'?{id}:{})});
  }
  return {book,execute};
}

function fakeAuth() {
  const states=new Map([[other,{password,id:user2,verified:true}]]);
  states.set(reviewEmail,{password,id:reviewer,verified:true});
  const sessions=new Map(), mailbox=new Map();
  const {book,execute}=fakeLedger();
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
    sessions.set(token,account);
    return json({access_token:token,expires_in:3600,user:{id:account.id,email:addressFor(account.id),
      email_confirmed_at:new Date().toISOString(),is_anonymous:false}});
  };
  const transport=async (url,opts)=>{
    assert.equal(new URL(url).origin,env.SUPABASE_URL);
    assert.equal(opts.headers.apikey,env.SUPABASE_PUBLISHABLE_KEY);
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
      return session(member);
    }
    if(path==='/auth/v1/token')return account?.verified&&account.password===data.password?session(account):json({},400);
    if(path==='/auth/v1/verify') {
      const letter=mailbox.get(data.token_hash);
      if (!letter||letter.type!==data.type) return json({},400);
      mailbox.delete(data.token_hash);
      const member=states.get(letter.address);
      member.verified=true;
      return session(member);
    }
    if(path==='/auth/v1/recover'||path==='/auth/v1/resend') {
      if(account)sendLink(path.endsWith('resend')?'signup':'recovery',data.email,data);
      return json({});
    }
    if(!current)return json({},401);
    if(path==='/auth/v1/logout'){
      if(new URL(url).searchParams.get('scope')==='global'){
        for(const [key,member] of sessions)if(member===current)sessions.delete(key);
      }else sessions.delete(token);
      return new Response(null,{status:204});
    }
    if(path==='/auth/v1/user'&&opts.method==='PUT'){current.password=data.password;return json({});}
    if(path!=='/functions/v1/qz-ledger')return json({},404);
    assert.equal(opts.method,'POST');
    assert.equal(opts.headers.Authorization,'Bearer '+token);
    assert.deepEqual(Object.keys(data).sort(),['action','payload']);
    return execute(current.id,data);
  };
  return {transport,mailbox,book};
}


function seedIntake(data){
  data.imports=[
    {id:901,row:1,scope:'live',status:'待审核',source:'招商银行信用卡导入',batch:'CMBC-9001',date:'2026-12-20',time:'',kind:'支出',amount:12345,party:'模拟咖啡店',product:'模拟咖啡消费',state:'银行对账单',account:'招商银行信用卡(2255)',suggestion:'银行消费候选',issues:['与待审核的其他来源记录 902 同日同额，核对是否同一笔。'],posted:[],links:[],tradeHash:'a'.repeat(64)},
    {id:902,row:1,scope:'live',status:'待审核',source:'支付宝导入',batch:'ALI-9001',date:'2026-12-20',time:'10:00:00',kind:'支出',amount:12345,party:'模拟咖啡店',product:'模拟咖啡店订单',state:'交易成功',account:'招商银行信用卡(4543)',suggestion:'支付宝支出候选',issues:[],posted:[],links:[],tradeHash:'b'.repeat(64)},
  ];
  data.batches=[
    {id:'CMBC-9001',source:'招商银行信用卡导入',scope:'live',date:'2026-12-20',total:1,added:1,ids:[901]},
    {id:'ALI-9001',source:'支付宝导入',scope:'live',date:'2026-12-20',total:1,added:1,ids:[902]},
  ];
}

async function main(){
  mkdirSync(resultDir,{recursive:true});
  const {transport,book}=fakeAuth();
  seedIntake(book(reviewer));
  const server=http.createServer(async (req,res)=>{
    try{
      const chunks=[];for await(const part of req)chunks.push(part);
      const url='http://127.0.0.1:'+server.address().port+req.url;
      const request=new Request(url,{method:req.method,headers:req.headers,body:chunks.length?Buffer.concat(chunks):undefined});
      const response=await handle(request,env,transport);
      res.statusCode=response.status;
      for(const [key,value] of response.headers)if(key!=='set-cookie')res.setHeader(key,value);
      if(response.headers.getSetCookie().length)res.setHeader('Set-Cookie',response.headers.getSetCookie());
      res.end(Buffer.from(await response.arrayBuffer()));
    }catch(err){console.error(err.message);res.writeHead(500).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  let browser,page;
  try{
    const executablePath=[process.env.QZ_CHROME,'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(f=>f&&existsSync(f));
    browser=await chromium.launch({headless:true,executablePath});
    const context=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN'});
    await context.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
    page=await context.newPage();
    const errors=[];
    page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
    page.setDefaultTimeout(7000);
    const requests=[];
    page.on('request',r=>{if(r.method()==='POST'&&r.url().startsWith(origin+'/api/'))requests.push({url:r.url(),body:r.postDataJSON()});});
    await page.goto(origin);
    await page.locator('input[name="email"]').fill(reviewEmail);
    await page.locator('input[name="password"]').fill(password);
    await page.getByRole('button',{name:'登录青账',exact:true}).click();
    await page.getByText('最近流水',{exact:false}).first().waitFor();
    await page.locator('aside [data-go="nav:intake"]').click();
    await page.getByText('导入待整理',{exact:false}).first().waitFor();
    assert.equal(await page.locator('.intake-table tbody tr').count(),2);
    assert.match(await page.locator('.intake-summary').innerText(),/待整理/);
    await page.locator('.intake-table tbody tr').filter({hasText:'CMBC-9001'}).first().click();
    let panel=page.locator('#panel[data-purpose="intake"]');
    await panel.waitFor();
    assert.equal(await panel.locator('select[name="intakeType"]').inputValue(),'支出');
    assert.equal(await panel.locator('select[name="intakeBook"]').isVisible(),true);
    await panel.locator('select[name="intakeBook"]').selectOption('个人支出');
    const picker=panel.locator('.ct-picker:visible').first();
    await picker.locator('summary').click();
    await picker.locator('.ct-pick-row:not([hidden]) .ct-option').first().click();
    const saveButton=panel.locator('[data-go^="intakeSave:"]');
    await saveButton.click();
    await panel.waitFor({state:'hidden'});
    let state=book(reviewer);
    assert.equal(state.imports.find(r=>r.id===901).triage.stage,'待确认');
    const saveReq=requests.find(r=>r.url.endsWith('/api/review')&&r.body.op==='save');
    assert.ok(saveReq);
    assert.equal(saveReq.body.id,901);
    assert.equal(saveReq.body.draft.type,'支出');
    assert.ok(saveReq.body.draft.categoryId);
    await page.locator('.intake-table tbody tr').filter({hasText:'CMBC-9001'}).first().click();
    panel=page.locator('#panel[data-purpose="intake"]');
    await panel.waitFor();
    assert.equal(await panel.locator('select[name="intakeType"]').inputValue(),'支出');
    await panel.locator('[type=submit]').click();
    await panel.waitFor({state:'hidden'});
    state=book(reviewer);
    const postedImport=state.imports.find(r=>r.id===901);
    assert.equal(postedImport.status,'已入账');
    assert.equal(postedImport.posted.length,1);
    const ledger=state.ledger.find(r=>r.id===postedImport.posted[0]);
    assert.ok(ledger);
    assert.equal(ledger.source,'招商银行信用卡导入');
    assert.equal(ledger.importId,901);
    assert.equal(ledger.amount,12345);
    assert.equal(ledger.time,'');
    assert.ok(ledger.categoryId);
    const manualReq=requests.find(r=>r.url.endsWith('/api/manual'));
    assert.ok(manualReq);
    assert.equal(manualReq.body.importId,901);
    await page.locator('.intake-table tbody tr').filter({hasText:'ALI-9001'}).first().click();
    panel=page.locator('#panel[data-purpose="intake"]');
    await panel.waitFor();
    const choice=await panel.locator('input[name="duplicateChoice"]:checked').inputValue();
    assert.equal(choice,'ledger:'+ledger.id);
    await panel.locator('[data-go^="intakeDuplicate:"]').click();
    await panel.waitFor({state:'hidden'});
    state=book(reviewer);
    const evidence=state.imports.find(r=>r.id===902);
    assert.equal(evidence.status,'重复佐证');
    assert.deepEqual(evidence.duplicateOf,{kind:'ledger',id:ledger.id});
    assert.equal(state.ledger.length,1);
    await page.locator('select[name="state"]').selectOption('已完成');
    await page.waitForFunction(()=>document.querySelectorAll('.intake-table tbody tr').length===2);
    assert.equal(await page.locator('.intake-table tbody tr').count(),2);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.screenshot({path:decodeURIComponent(new URL('intake-ui.png',resultDir).pathname).replace(/^\/([A-Za-z]:)/,'$1'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log('intake-ui ok');
  } finally { await browser?.close(); server.close(); }
}
await main();
