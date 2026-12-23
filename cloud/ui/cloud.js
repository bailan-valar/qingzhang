'use strict';

// Loaded only by the Worker build. The session lives in an HttpOnly cookie.
// The shared application calls these hooks after all deferred scripts have loaded.
const QzCloud=(()=>{
 let epoch=0,revision=0,loadedAt='',started=false,session='',resetMarker='',instant=false;
 const sessions=typeof BroadcastChannel==='function'?new BroadcastChannel('qingzhang-session'):null;
 const cancelled=()=>new DOMException('会话已变更','AbortError');
 const authFields={
  login:['登录','登录青账',''],
  signup:['注册','注册青账','注册后请验证邮箱，每个账号都有独立的空账本。'],
  resend:['验证邮箱','重新发送验证邮件','输入注册邮箱，使用最新一封邮件中的链接完成验证。'],
  forgot:['忘记密码','发送重置邮件','输入注册邮箱，我们会向符合条件的账号发送重置链接。'],
  reset:['设置新密码','保存新密码','设置成功后，请使用新密码重新登录。']
 };
 const instantHints={
  signup:'注册无需邮箱验证，提交后直接进入独立账本。请使用本人邮箱并妥善保存密码，找回密码邮件可能受限。',
  forgot:'请输入注册邮箱。目前仅部分邮箱可以接收密码重置邮件。'
 };

 function clear(){
  epoch++;revision++;session='';resetMarker='';
  dirty=false;unsaved=false;pendingAction=null;portfolio=null;editTarget=null;
  db=null;loadedFile=null;transfer=null;returnTo=null;batch=null;
  selected.clear();activeList=[];showRows=[];reviewFormIds=[];filters={};span='';pageno=1;view='home';
  if(dlg.open)dlg.close();
  dlg.replaceChildren();root.replaceChildren();
  document.body.classList.remove('open');
  $('#tip').hidden=true;$('#tip').textContent='';
  $('#toast').classList.remove('on');$('#toast').textContent='';
 }
 function accept(data){
  bindData(data);
  loadedAt=new Date().toLocaleString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'});
 }
 async function request(path,payload,expiredMessage){
  const generation=epoch;
  const protectedRoute=['data','preview','commit','logout'].includes(path);
  const headers={'Content-Type':'application/json','X-Qingzhang':'1'};
  if(protectedRoute&&session)headers['X-Qingzhang-Session']=session;
  if(path==='reset'&&resetMarker)headers['X-Qingzhang-Session']=resetMarker;
  if(!session&&['preview','commit'].includes(path))throw Error('请重新登录。');
  let response;
  try{
   response=await fetch('/api/'+path,{
    method:payload?'POST':'GET',headers,
    body:payload?JSON.stringify(payload):undefined,credentials:'same-origin',mode:'same-origin',
    cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)
   });
  }catch{
   if(generation!==epoch)throw cancelled();
   throw Error(path==='commit'?'未收到保存结果，请先刷新核对。请勿重新录入同一笔。':'连接中断，请检查网络后重试。');
  }
  const data=await response.json().catch(()=>null);
  if(generation!==epoch)throw cancelled();
  instant=response.headers.get('X-Qingzhang-Instant')==='1';
  if(response.status===401&&protectedRoute){
   const message=expiredMessage||(db?'登录已过期，请重新登录。':'');
   clear();auth('login',message);throw cancelled();
  }
  if(!response.ok||!data)throw Error(data?.error||'服务暂不可用，请稍后重试。');
  if(path==='data'){
   const next=response.headers.get('X-Qingzhang-Session');
   if(!next||(session&&next!==session)){
    clear();auth('login','会话已变更，请重新登录。');throw cancelled();
   }
   session=next;
  }
  return data;
 }

 // No email, password, or token is placed in a URL or retained in browser storage.
 function auth(action='login',message='',email='',error=false){
  const [title,submitLabel,hint]=authFields[action];
  const description=instant&&instantHints[action]||hint;
  const tabs=action==='login'||action==='signup';
  const newPassword=action==='signup'||action==='reset';
  const switchTo=(key,label)=>`<button type="button" data-auth="${key}" class="link">${label}</button>`;
  const password=(name,label)=>`<label>${label}<input type="password" name="${name}" autocomplete="${newPassword?'new-password':'current-password'}" required></label>`;
  root.innerHTML=`<main class="qz-auth"><section class="qz-box" aria-label="青账账户">
   <div class="qz-landscape"><div class="qz-mark"><img src="logo.svg" width="39" alt="">青账</div>
    <div class="qz-intro"><strong>独立云账本</strong><span>试用版</span></div>
    <p>手机和电脑共用一本账。<br>云端与本机分开，原有流水不会自动上传。</p>
   </div>
   <form method="post" class="qz-form">
    ${tabs?`<div class="qz-tabs">${['login','signup'].map(k=>`<button type="button" data-auth="${k}" aria-pressed="${k===action}">${authFields[k][0]}</button>`).join('')}</div>`:`<h1>${title}</h1>`}
    ${description?`<p class="hint">${description}</p>`:''}
    ${message?`<p class="${error?'warn':'advice'}" role="status">${esc(message)}</p>`:''}
    ${action!=='reset'?'<label>邮箱<input name="email" type="email" inputmode="email" placeholder="name@example.com" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="254"></label>':''}
    ${action==='login'||newPassword?password('password',newPassword?'设置密码':'密码'):''}
    ${newPassword?`<small>至少 10 个字符，最多 72 个 UTF-8 字节。</small>${password('confirmPassword','确认密码')}`:''}
    <div class="error" role="alert"></div>
    <button type="submit" class="primary">${submitLabel}</button>
    <div class="qz-links">${action==='login'?(instant?'':switchTo('resend','重发验证邮件'))+switchTo('forgot','忘记密码？'):switchTo('login','返回登录')+(action==='reset'?switchTo('forgot','重新申请链接'):'')}</div>
   </form>
  </section></main>`;
  const form=$('.qz-form'),fields=form.elements;
  if(fields.email)fields.email.value=email;
  form.onclick=e=>{
   const next=e.target.closest('[data-auth]')?.dataset.auth;
   if(next&&next!==action)auth(next,'',fields.email?.value.trim()||'');
  };
  form.onsubmit=async e=>{
   e.preventDefault();
   if(form.getAttribute('aria-busy')==='true')return;
   const email=fields.email?.value.trim(),password=fields.password?.value;
   const alert=form.querySelector('.error'),primary=form.querySelector('[type=submit]');
   alert.textContent='';
   if(newPassword){
    if([...password].length<10||new TextEncoder().encode(password).length>72){
     alert.textContent='密码需至少 10 个字符，且不能超过 72 个 UTF-8 字节。';return;
    }
    if(password!==fields.confirmPassword.value){alert.textContent='两次输入的密码不一致。';return}
   }
   form.setAttribute('aria-busy','true');
   form.querySelectorAll('button,input').forEach(b=>b.disabled=true);
   primary.textContent='请稍候…';
   try{
    const result=await request(action,{email,password});
    if(!result.ok)throw Error('请求未完成，请稍后再试。');
    if(action==='login'||(action==='signup'&&result.signedIn===true)){
     session='';sessions?.postMessage('changed');
     form.reset();root.replaceChildren();
     await open();
    }else if(action==='reset'){
     resetMarker='';sessions?.postMessage('changed');
     auth('login','密码已更新，请使用新密码登录。');
    }else if(action==='forgot'){
     const eligible=instant?'如果该邮箱已注册且支持收信':'如果该邮箱已注册';
     auth('login',eligible+'，请查收密码重置邮件。在此浏览器中打开最新链接。',email);
    }else if(instant){
     auth('login','未能自动登录，请使用邮箱和密码登录。',email);
    }else{
     auth('login','如果需要验证，请在此浏览器打开邮箱中最新的验证链接，完成后再登录。',email);
    }
   }catch(err){
    if(err.name!=='AbortError')alert.textContent=err.message;
   }finally{
    form.setAttribute('aria-busy','false');
    form.querySelectorAll('button,input').forEach(b=>b.disabled=false);
    primary.textContent=submitLabel;
   }
  };
 }

 function retry(message,command){
  root.innerHTML=`<div class="loading" role="alert">${esc(message)}${btn(command,command==='logout'?'重新退出':'重新读取','primary')}</div>`;
 }
 async function logout(){
  // Keep this session's identifier until logout succeeds, including retries.
  const signingOut=session;
  clear();session=signingOut;
  root.innerHTML='<div class="loading">正在退出…</div>';
  try{
   const result=await request('logout',{});
   if(!result.ok)throw Error();
   session='';sessions?.postMessage('changed');auth('login','已退出登录。');
  }catch(err){
   if(err.name!=='AbortError')retry('未能确认退出，请联网后重试。','logout');
  }
 }
 async function open(){
  root.innerHTML='<div class="loading"><img src="logo.svg" alt="">正在读取云账本…</div>';
  try{
   accept(await request('data'));
   setDefault();draw();
  }catch(err){
   if(err.name!=='AbortError')retry(err.message,'retry');
  }
 }
 function idle(){
  return db&&!document.hidden&&!busy&&!dlg.open&&!dirty&&
   !document.activeElement?.matches('input,textarea,select');
 }
 async function refresh(automatic=false){
  // Revalidate on foreground even while editing. Replace the view only when idle.
  if(!db||busy||(!automatic&&(dlg.open||dirty)))return;
  const version=++revision;
  try{
   const data=await request('data');
   if(version!==revision||!idle())return;
   accept(data);draw();
   if(!automatic)toast('已读取最新云账本');
  }catch(err){
   if(err.name!=='AbortError')toast('刷新失败，当前显示上次读取的账本。');
  }
 }
 async function afterCommit(){
  revision++;
  try{
   accept(await request('data',undefined,'已保存，登录已过期。请重新登录查看，勿重复提交。'));
   return true;
  }catch(err){
   if(err.name!=='AbortError'){
    clear();retry('流水已保存，刷新失败。请重新读取，勿重复提交。','retry');
   }
   return false;
  }
 }
 async function start(){
  if(!started){
   started=true;
   document.title='青账 · 独立云账本';
   document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh(true)});
   window.addEventListener('pagehide',()=>{clear()});
   window.addEventListener('pageshow',e=>{if(e.persisted)start()});
   if(sessions)sessions.onmessage=()=>{
    clear();auth('login','其他页面已更改登录状态，请重新登录。');
   };
  }
  const query=new URLSearchParams(location.search),fragment=new URLSearchParams(location.hash.slice(1));
  const status=query.get('auth'),codes=query.getAll('code');
  if(location.search||location.hash)history.replaceState(null,'',location.pathname);
  const invalid=[query,fragment].some(p=>p.has('error')||p.has('error_code')||p.has('access_token')||p.has('refresh_token'));
  // Strip the Site URL query immediately and pass only one URL-safe code.
  if(!invalid&&codes.length===1&&/^[A-Za-z0-9_-]{24,256}$/.test(codes[0])){
   return location.replace('/confirm#code='+codes[0]);
  }
  // These callbacks skip open(). Ask for the public mode without ever
  // sending the login/recovery cookies or reading an existing ledger.
  if(invalid||codes.length||['reset','confirmed','invalid'].includes(status)){
   const generation=epoch;
   try{
    const info=await fetch('/api/data',{headers:{'X-Qingzhang':'1'},credentials:'omit',
     mode:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
    if(generation!==epoch)return;
    instant=info.headers.get('X-Qingzhang-Instant')==='1';
   }catch{if(generation!==epoch)return}
  }
  if(invalid||codes.length||status==='invalid'){
   return auth('login','链接无效或已过期，请重新申请。','',true);
  }
  if(status==='reset'){
   resetMarker=sessionStorage.getItem('qz-reset-marker');
   sessionStorage.removeItem('qz-reset-marker');
   if(!resetMarker)return auth('forgot','请重新申请密码重置链接。','',true);
   sessions?.postMessage('changed');
   return auth('reset');
  }
  if(status==='confirmed')return auth('login','邮箱已验证，请登录。');
  return open();
 }

 function duplicate(entry,reason){
  panel('核对疑似重复',
   `<p class="warn">${esc(reason)}</p>`+detailLines(Object.entries(entry).map(([k,v])=>[k,nameOf(v)]))+
   '<p class="hint">请核对已有流水。如果确实是另一笔，重新预览后再确认记账。</p>',
   btn('editBack','返回修改','border')+submit('确认另笔，重新预览'),'duplicate');
 }
 function firstEntry(){
  return `<article class="cardStart"><h2>从第一笔流水开始</h2>
   <p>这是你的独立云账本。确认提交的流水会保存在云端，试用期间的记录也会保留。账本与本机分开。</p>
   <div class="actions">${btn('new','记第一笔','primary','add')}${btn('nav:db','数据管理','border','db')}</div></article>
   <div class="bookChoices">
    <button data-go="nav:wallet">${icon('wallet',24)}<b>账户明细</b><small>记账时填写支付或到账账户，之后可按账户核对每笔变动。</small></button>
    <button data-go="nav:pie">${icon('pie',24)}<b>分类统计</b><small>按消费分类和支出用途查看净支出，退款冲减原消费月份。</small></button>
    <button data-go="nav:brief">${icon('brief',24)}<b>报销管理</b><small>公司垫付单独统计。收到报销款后，从原单登记回款。</small></button>
   </div>`;
 }
 function summary(rows){
  const outstanding=sumRows(rows.filter(advantages),'outstanding');
  return `<article class="progress qz-summary">
   <div class="cardtitle"><h2>期间流水</h2>${btn('nav:rows',rows.length+' 笔','action')}</div>
   <button data-go="nav:brief"><span>待报销</span><strong>${yuan(outstanding)}</strong></button>
   <p class="hint">按垫付日期统计，已扣除退款和回款。</p>
  </article>`;
 }
 function accountTop(list){
  return `<div class="tiles"><article><span>账户数</span><strong>${list.length} 个</strong></article>
   <article><span>期间流入</span><strong>${yuan(sumRows(list,'income'))}</strong></article>
   <article><span>期间流出</span><strong>${yuan(sumRows(list,'out'))}</strong></article>
   </div><p class="hint qz-account-note">转账和还款计入两端账户的流入与流出。这里只统计变动，尚未盘点账户余额。</p>`;
 }
 function identity(){
  const email=esc(db.accountEmail||'');
  return `<div class="qz-user"><span title="${email}">${email}</span>${view==='db'?'':btn('logout','退出登录','link')}</div>`;
 }
 function settings(){
  return `<div class="datawide">
   <article><div class="cardtitle"><h2>独立云账本</h2>${tag('试用版','green')}</div>
   ${db.accountEmail?`<p class="qz-address">当前账号　${esc(db.accountEmail)}</p>`:''}
   <p>本账号的 ${db.ledger.length} 笔流水保存在云端。网页回到前台时会尝试刷新，编辑时请先完成当前操作。</p>
   <p>与本机 SQLite 账本和 Obsidian 分开。当前只支持手动记账，不会读取本机文件或导入历史流水。</p>
   <small>最近读取于 ${esc(loadedAt)}（北京时间）</small></article>
   <article><h2>导出账本副本</h2><p>JSON 副本包含本次读取到的全部云端流水及关联信息。收支明细页还可以导出筛选后的 CSV。导出的文件未经加密，请妥善保管。</p>
   ${btn('snapshot','导出 JSON 副本','border','file')}</article>
   <article><h2>统计口径</h2><p>净支出按原消费月扣减退款。转账与还款不计入收支。公司垫付及报销回款单独跟踪。账本结余不代表账户余额。</p></article>
  </div>`;
 }
 return {start,request,refresh,logout,afterCommit,duplicate,firstEntry,summary,accountTop,settings,identity};
})();
