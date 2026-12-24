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

// Synthetic, unposted items for a dedicated review account. Re-seed for each viewport.
function seedReviews(data){
  const batch='TEST-01',source='支付宝导入',scope='test';
  data.imports=['模拟书店','模拟文具店','模拟早餐铺'].map((party,i)=>({
    id:701+i,batch,source,scope,party,row:i+2,kind:'支出',state:'交易成功',status:'待审核',
    date:'2020-06-0'+(3-i),time:'09:00:00',amount:[2580,650,990][i],account:'测试余额',
    product:['阅读笔记本','签字笔','早餐套餐'][i],issues:['模拟记录，待确认用途']
  }));
  data.batches=[{id:batch,source,scope,date:'2020-06-04',total:3,added:3,ids:data.imports.map(r=>r.id)}];
  data.review.notes=Object.fromEntries(data.imports.map(({id,row,date,amount})=>[id,{
    batch,row,date,amount,stage:'初判',group:'T1',topic:'待确认用途',advice:'请核实账本和分类后填写核对意见。'
  }]));
  return data.imports;
}

async function run(){
  mkdirSync(resultDir,{recursive:true});
  const {transport,mailbox,book}=fakeAuth();
  // The in-memory ledger starts with default roots only; add a small real
  // hierarchy so the category picker's tree browsing and search can be tested.
  const pickerData=book(user);
  const eat=projectCategories(pickerData).categories.find(n=>n.kind==='支出'&&!n.parentId&&n.name==='吃');
  pickerData.categories.push(
    {id:'test-coffee',kind:'支出',name:'咖啡',parentId:eat.id},
    {id:'test-snacks',kind:'支出',name:'零食饮料',parentId:eat.id}
  );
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
    async function emptyBook(){
      await msg('最近流水');
      assert.equal(await page.locator('[data-go^="bill:"]').count(),0);
    }
    async function chooseCategory(label){
      const picker=page.locator('#panel .ct-picker');
      await picker.locator('summary').click();
      await picker.getByRole('button',{name:label,exact:true}).click();
    }
    async function reviewOne(width){
      await context.clearCookies();
      await page.setViewportSize({width,height:width===390?844:820});
      const current=()=>book(reviewer);
      const rows=seedReviews(current());
      const requests=[];
      const collect=request=>{
        if(request.method()==='POST'&&request.url()===origin+'/api/review')requests.push(request.postDataJSON());
      };
      page.on('request',collect);
      const panel=page.locator('#panel[data-purpose="review"]');
      const note=panel.locator('[name="note"]');
      const edit='button[data-go^="editReview:"]';
      const rowButton=i=>page.locator('.review-table tr').filter({hasText:rows[i].party}).locator(edit);
      async function checkLayout(){
        await checkWidth();
        const overflow=await page.locator('.tablewrap,dialog[open],dialog[open] :is(#panel,.dbody,.dfoot)').evaluateAll(
          nodes=>nodes.filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName)
        );
        assert.deepEqual(overflow,[],width+'px 核对页面横向溢出');
      }
      async function verifyEditor(i,status='',text=''){
        await panel.getByText(rows[i].party,{exact:false}).first().waitFor();
        await note.waitFor();
        const states=await panel.locator('[name=status]').evaluateAll(nodes=>nodes.map(n=>[n.type,n.value,n.checked]));
        assert.ok(states.every(([type])=>type==='radio'));
        for(const value of ['已核对','待查','已标记'])assert.equal(states.filter(s=>s[1]===value).length,1);
        assert.deepEqual(states.filter(s=>s[2]).map(s=>s[1]),status?[status]:[]);
        assert.equal(await note.inputValue(),text);
        await checkLayout();
      }
      async function fillReview(status,text){
        const input=panel.locator('input[name=status][value="'+status+'"]');
        const label=panel.locator('label').filter({has:input});
        if(await label.count())await label.first().click();
        else await input.check();
        assert.ok(await input.isChecked());
        await note.fill(text);
      }
      async function save(i,status,text,next=false){
        const before=structuredClone(current()),count=requests.length;
        await fillReview(status,text);
        await panel.locator(next?'[data-go="saveNext"]':'[type=submit]').click();
        if(next)await verifyEditor(i+1);
        else await panel.waitFor({state:'hidden'});
        assert.equal(requests.length,count+1);
        const {revision,changes}=requests.at(-1);
        assert.equal(revision,before.revision);
        assert.deepEqual(changes.map(c=>[c.id,c.status,c.note]),[[rows[i].id,status,text]]);
        assert.equal(current().revision,before.revision+1);
        const {edit:saved}=current().review.notes[rows[i].id];
        assert.equal(saved.status,status);
        assert.equal(saved.note,text);
        before.review.notes[rows[i].id].edit=saved;
        assert.deepEqual(current().review.notes,before.review.notes);
        assert.deepEqual(current().imports,before.imports);
        assert.deepEqual(current().ledger,[]);
      }
      async function cancel(discard){
        let question;
        const handle=async dialog=>{
          question=dialog.message();
          if(discard)await dialog.accept();else await dialog.dismiss();
        };
        page.on('dialog',handle);
        try{await panel.locator('[data-go=close]').last().click();}
        finally{page.off('dialog',handle);}
        assert.match(question,/放弃|未保存/);
        await panel.waitFor({state:discard?'hidden':'visible'});
      }
      async function openReview(){
        await page.locator('main [data-go="nav:check"]').first().click();
        await msg('支付宝核对单');
      }
      try{
        await page.goto(origin);
        await login(reviewEmail,password);
        await openReview();
        await rowButton(0).waitFor();
        assert.equal(await page.locator(edit).count(),3);
        await checkLayout();await capture('review-list-'+width);
        // An existing batch selection must not become part of this single-row write.
        const another=page.locator('input[name=row][value="703"]');
        await another.click();
        assert.ok(await another.isChecked());
        await rowButton(0).click();
        await verifyEditor(0);await capture('review-edit-'+width);
        await panel.locator('[type=submit]').click();
        await panel.getByText('请选择核对状态').waitFor();
        assert.equal(requests.length,0);
        await panel.locator('input[value="公司代报销"]').check();
        await panel.locator('input[name=company]').fill('虚构公司');
        await panel.locator('input[value="家庭共同开支"]').check();
        assert.ok(await panel.locator('input[name=company]').isDisabled());
        await panel.locator('.ct-picker summary').click();
        await panel.getByRole('button',{name:'日用购物',exact:true}).click();
        await panel.locator('[data-go=aiStart]').click();
        await page.locator('[data-go=aiBack]').click();
        assert.ok(await panel.locator('input[value="家庭共同开支"]').isChecked());
        await save(0,'已核对','测试记录，已确认');
        assert.equal(requests[0].changes[0].book,'家庭共同开支');
        assert.ok(requests[0].changes[0].categoryId);
        assert.ok(!requests[0].changes[0].company);
        assert.ok(await another.isChecked());
        await rowButton(1).click();
        await verifyEditor(1);
        await save(1,'待查','待核实模拟用途',true);
        const beforeCancel=structuredClone(current());
        await fillReview('已标记','这条草稿不会保存');
        await cancel(false);
        await verifyEditor(2,'已标记','这条草稿不会保存');
        await cancel(true);
        assert.equal(requests.length,2);
        assert.deepEqual(current(),beforeCancel);
        await page.reload();
        await openReview();
        await rowButton(2).click();await verifyEditor(2);
        await panel.locator('[data-go=close]').last().click();
        for(const [i,status,text] of [[0,'已核对','测试记录，已确认'],[1,'待查','待核实模拟用途']]){
          await page.locator('.states [data-go="state:'+status+'"]').click();
          await rowButton(i).click();await verifyEditor(i,status,text);
          if(i===0){
            assert.ok(await panel.locator('input[value="家庭共同开支"]').isChecked());
            assert.match(await panel.locator('.ct-value-label').textContent(),/日用购物/);
            page.once('dialog',dialog=>dialog.dismiss());
            await panel.locator('[data-go=clearReview]').click();
            await verifyEditor(i,status,text);
          }
          await panel.locator('[data-go=close]').last().click();
        }
        assert.equal(requests.length,2);
        assert.deepEqual(current(),beforeCancel);
        assert.deepEqual(errors,[]);
        console.log(width+'px 单条核对通过，保存、继续、取消、回填均未改动其他核对单或新增流水。');
      }finally{page.off('request',collect);}
    }
    async function testReviews(){
      for(const width of [320,390,1280])await reviewOne(width);
    }
    if(reviewOnly)return await testReviews();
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
      await click('注册青账');await emptyBook();
      await observing.getByText('其他页面已更改登录状态',{exact:false}).waitFor({timeout:6000});
      await observing.close();
      assert.equal(mailbox.size,0);
      assert.equal(await page.evaluate(()=>document.cookie),'');
      await page.reload();await emptyBook();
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
    await login(email,password);await emptyBook();
    await checkWidth();await capture('empty-mobile');
    // Only mock the connection status. No prompts, account details or links
    // are sent to ChatGPT by the browser during these checks.
    let linkState = 'none';
    const statusURL=origin+'/api/plugin-session';
    await page.route(statusURL,async route=>{
      assert.equal(route.request().method(),'GET');
      assert.ok(route.request().headers()['x-qingzhang-session']);
      if(linkState==='error')return route.fulfill({status:503,json:{}});
      return route.fulfill({json:{connections:linkState==='linked'?[{scope:'ledger.read'}]:[]}});
    });
    const previousPeriod=await page.locator('[name=period]').inputValue();
    for(const width of [320,390,550,551,680,681,1020,1021,1280]){
      await page.setViewportSize({width,height:width===320?568:820});
      await checkWidth();
      const entry=page.getByRole('button',{name:'AI 对话',exact:true});
      assert.equal(await entry.count(),1);
      assert.ok(await entry.isVisible());
      if(width===390||width===1280)await capture('chat-entry-'+width);
      linkState=width===320?'none':width===550?'error':'linked';
      await entry.click();
      await msg(linkState==='none'?'还没连接':linkState==='error'?'暂时无法确认授权状态':'青账已授权');
      const dialog=page.locator('dialog[open]');
      const launch=dialog.locator('a[href="https://chatgpt.com/"]');
      assert.equal(await launch.getAttribute('target'),'_blank');
      assert.match(await launch.getAttribute('rel'),/noreferrer/);
      assert.equal(await dialog.locator('a[href="/plugin"]').count(),1);
      assert.equal(await dialog.getByRole('button',{name:/复制.*示例/}).count(),3);
      assert.ok(await dialog.locator('.dbody').evaluate(d=>d.scrollWidth<=d.clientWidth));
      if([320,390,1280].includes(width))await capture('chat-panel-'+width);
      if(width===390){
        await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>{window.sample=t;}}}));
        await click('复制查账示例');await msg('已复制');
        assert.match(await page.evaluate(()=>window.sample),/^这个月收支/);
        await page.evaluate(()=>{delete navigator.clipboard;delete window.sample;});
      }
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      assert.equal(await page.locator('[name=period]').inputValue(),previousPeriod);
    }
    await page.unroute(statusURL);
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(()=>document.cookie), '');
    async function record(dupe=false){
      await page.locator('[data-go="new"]').first().click();
      await type('金额','28.01');
      await page.locator('[name="支出用途"]').selectOption('个人支出');
      await chooseCategory('吃');
      await type('账户','现金');await type('备注','模拟午餐');
      await click('预览账单');
      await msg('核对新增流水');
      assert.equal(book(user).ledger.length,dupe?1:0);
      if(dupe){
        await msg('可能重复');
        await page.locator('[name=confirmDuplicate]').check();
      }else assert.equal(await page.locator('[name=confirmDuplicate]').count(),0);
      await click('确认记账');
      await msg(dupe?'共 2 笔':'共 1 笔');
      assert.equal(book(user).ledger.length,dupe?2:1);
    }
    await record();await checkWidth();
    {
      // Category selection is a searchable tree: browse level by level or
      // search an arbitrary depth without losing the selected full path.
      const before=JSON.stringify(book(user));
      await page.locator('[data-go="new"]').first().click();
      const picker=page.locator('#panel .ct-picker');
      await picker.locator('summary').click();
      const option=name=>picker.locator('.ct-option[aria-label="'+name+'"]');
      assert.equal(await option('咖啡').isVisible(),false);
      assert.equal(await option('吃').isVisible(),true);
      await picker.getByRole('button',{name:'展开或收起 吃 的子分类',exact:true}).click();
      assert.equal(await option('咖啡').isVisible(),true);
      await option('咖啡').click();
      assert.equal(await picker.locator('.ct-value-label').innerText(),'吃 › 咖啡');
      await picker.locator('summary').click();
      assert.equal(await option('咖啡').isVisible(),true);
      assert.equal(await option('咖啡').getAttribute('aria-pressed'),'true');
      await picker.locator('.ct-search').fill('零食');
      assert.equal(await option('零食饮料').isVisible(),true);
      assert.equal(await option('咖啡').isVisible(),false);
      assert.match(await picker.locator('.ct-opt-path:visible').first().innerText(),/吃 › 零食饮料/);
      await picker.locator('.ct-search').press('Enter');
      assert.equal(await picker.locator('.ct-value-label').innerText(),'吃 › 零食饮料');
      assert.equal(await picker.locator('details').evaluate(el=>el.open),false);
      page.once('dialog',dialog=>dialog.accept());
      await page.locator('#panel [data-go="close"]').last().click();
      await page.locator('#panel').waitFor({state:'hidden'});
      assert.equal(JSON.stringify(book(user)),before);
    }
    await page.setViewportSize({width:1280,height:820});
    await record(true);
    await page.locator('[data-go="nav:home"]').first().click();
    await msg('最近流水');await page.locator('#toast.on').waitFor({state:'hidden'});await capture('dashboard');
    await page.locator('[data-go="nav:wallet"]').first().click();
    await page.locator('[data-go^="acct:"]').filter({hasText:'现金'}).click();
    await msg('期间流出');
    await click('编辑账户');
    await page.locator('#panel [name=ownerType]').selectOption('本人');
    await page.locator('#panel [name=book]').selectOption('个人支出');
    await type('alias','模拟零钱');
    const snapshot={name:'现金',date:'2021-03-08',time:'09:05',amount:13207};
    await type('date',snapshot.date);await type('time',snapshot.time);await type('amount','132.07');
    await click('保存账户');
    await msg('账户已保存到云端');
    assert.equal(book(user).accountPrefs[0].alias,'模拟零钱');
    assert.deepEqual(book(user).accountBases,[snapshot]);
    await msg('09:05');await msg('76.05');
    await click('编辑账户');
    assert.equal(await page.locator('#panel [name=time]').inputValue(),snapshot.time);
    await page.setViewportSize({width:390,height:844});
    await checkWidth();await capture('balance-time-mobile');
    await click('取消');
    await page.setViewportSize({width:1280,height:820});
    const otherTab=await context.newPage();
    await otherTab.goto(origin);await otherTab.getByText('最近流水').waitFor({timeout:6000});
    await page.locator('[data-go="logout"]').first().click();
    await msg('已退出登录');await otherTab.getByText('其他页面已更改登录状态',{exact:false}).waitFor({timeout:5000});
    assert.equal(await otherTab.getByText('模拟午餐',{exact:false}).count(),0);
    await otherTab.close();
    await login(other,password);await emptyBook();
    assert.equal(await page.getByText('模拟午餐',{exact:false}).count(),0);
    await page.locator('[data-go="nav:wallet"]').first().click();
    await msg('暂无账户');
    assert.equal(await page.getByText('模拟零钱',{exact:false}).count(),0);
    assert.equal(book(user2).revision,1);
    await page.locator('[data-go="logout"]').first().click();await msg('已退出登录');
    await click('忘记密码？');
    if(instant)await msg('目前仅部分邮箱可以接收密码重置邮件');
    await type('email',email);await click('发送重置邮件');await msg('请查收密码重置邮件');
    await verify('recovery');await msg('设置新密码');
    await type('password',secondPassword);await type('confirmPassword',secondPassword);
    await click('保存新密码');await msg('密码已更新');
    await login(email,secondPassword);await msg('最近流水');
    await page.reload();await msg('最近流水');
    {
      // Manual import: choose a local WeChat export, preview, confirm, and read back
      // one pending batch. Re-uploading the same file only adds an empty batch.
      const beforeRev=book(user).revision,ledgerCount=book(user).ledger.length;
      const fixture=readFileSync(new URL('./fixtures/synthetic-wechat.xlsx',import.meta.url));
      await page.locator('[data-go="nav:inbox"]').first().click();
      await msg('导入记录');
      assert.equal(await page.getByRole('button',{name:'导入账单',exact:true}).count(),1);
      await page.locator('#importFile').setInputFiles({name:'synthetic-wechat.xlsx',
        mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:fixture});
      const importPanel=page.locator('#panel[data-purpose="importConfirm"]');
      await importPanel.waitFor();
      const previewText=await importPanel.innerText();
      assert.match(previewText,/微信导入/);assert.match(previewText,/4 笔/);
      assert.match(previewText,/32\.50/);assert.match(previewText,/28\.00/);
      assert.match(previewText,/文件内标记疑点/);
      await capture('import-preview-1280');
      assert.equal(book(user).imports.length,0);
      await importPanel.getByRole('button',{name:'确认导入',exact:true}).click();
      await page.getByText(/WX-0001/).first().waitFor();
      assert.equal(book(user).revision,beforeRev+1);
      assert.equal(book(user).ledger.length,ledgerCount);
      assert.equal(book(user).imports.length,4);
      assert.equal(book(user).batches.length,1);
      const wx=book(user).batches[0];
      assert.equal(wx.id,'WX-0001');assert.equal(wx.added,4);assert.equal(wx.total,4);
      assert.ok(book(user).imports.every(row=>row.status==='待审核'&&row.source==='微信导入'&&row.amount>0));
      await capture('import-batch-1280');
      await page.getByRole('button',{name:'导入账单',exact:true}).click();
      await page.locator('#importFile').setInputFiles({name:'synthetic-wechat.xlsx',
        mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:fixture});
      await importPanel.waitFor();
      await importPanel.getByRole('button',{name:'确认导入',exact:true}).click();
      await page.getByText('未新增记录',{exact:false}).first().waitFor();
      assert.equal(book(user).revision,beforeRev+2);
      assert.equal(book(user).ledger.length,ledgerCount);
      assert.equal(book(user).imports.length,4);
      const duplicateBatch=book(user).batches.find(b=>b.id==='WX-0002');
      assert.ok(duplicateBatch);assert.equal(duplicateBatch.added,0);assert.equal(duplicateBatch.total,4);
      await page.locator('[data-go="nav:home"]').first().click();
      await msg('最近流水');
      await page.reload();await msg('最近流水');
    }
    await page.locator('[data-go^="bill:"]').first().click();
    await click('登记退款');
    await type('金额','3.01');await type('账户','现金');await type('备注','模拟退款');
    await click('预览账单');await click('确认记账');await msg('共 3 笔');
    await msg('53.01');
    const refund=book(user).ledger.find(r=>r.kind==='退款');
    const original=page.locator('[data-go="bill:'+refund.original+'"]').first();
    await original.click();await click('更改分类');
    await page.locator('#panel .ct-picker summary').click();
    await click('新增分类');
    await page.getByLabel('新分类名称').fill('模拟餐饮');
    await click('创建并选中');await msg('已新增分类');
    await click('更新 1 笔');await msg('已更新 1 笔原单的分类');
    await original.click();await click('移动账本');await click('确认移动');
    await msg('已将 1 笔支出移至「家庭共同开支」');
    await msg('共 1 笔');
    await page.locator('#book-scope .bk-picker-button').click();
    await page.locator('[data-go="switchBook:家庭共同开支"]').click();
    await msg('共 2 笔');
    await msg('25.00');
    await page.locator('[data-go="nav:db"]').first().click();
    const file=page.waitForEvent('download');
    await page.locator('[data-go="snapshot"]').first().click();
    const copy=JSON.parse(readFileSync(await (await file).path(),'utf8'));
    assert.equal(copy.ledger.length,3);
    const linked=copy.ledger.filter(r=>r.id===refund.id||r.id===refund.original);
    assert.equal(linked.length,2);
    assert.ok(linked.every(r=>r.book==='家庭共同开支'&&r.category==='吃'&&r.sub==='模拟餐饮'));
    assert.equal(linked.find(r=>r.kind==='支出').net,2500);
    assert.equal(copy.accountPrefs[0].alias,'模拟零钱');
    assert.deepEqual(copy.accountBases,[snapshot]);
    assert.ok(!JSON.stringify(copy).includes(email));
    assert.deepEqual(errors,[]);
    assert.equal(book(user2).ledger.length,0);
    console.log('浏览器通过注册、独立账本、预览查重、账户归属、退款、改分类与移动账本、导出、跨标签注销、重置密码及双屏宽测试。');
    await testReviews();
  }catch(e){
    if(page)console.error((await page.locator('body').innerText()).slice(0,700));
    throw e;
  }finally{
    if(browser)await browser.close();
    server.closeAllConnections();server.close();
  }
}
await run();
