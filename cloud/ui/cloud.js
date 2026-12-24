'use strict';

// Both cloud deployments use the same session facade. Login tokens stay in
// HttpOnly cookies and every ledger write must match this tab's session.
const QzCloud=(()=>{
 let epoch=0,refreshId=0,started=false,session='',resetMarker='',instant=false;
 let pendingRefresh=false,refreshTimer=0,refreshing=false;
 let recovery=null;
 let launchParams=new URLSearchParams(),shareId='';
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
  epoch++;refreshId++;session='';resetMarker='';shareId='';
  pendingRefresh=false;if(refreshTimer){clearInterval(refreshTimer);refreshTimer=0}refreshing=false;
  // Discard all projections, category indexes and detached draft forms, not
  // just visible markup. Another account may have identical record IDs.
  if(db){
   launchParams=new URLSearchParams();
   // An embedded browser may disallow history updates. Still clear all data.
   if(location.search||location.hash){
    try{history.replaceState(null,'',location.pathname)}catch{}
   }
  }
  dirty=false;pendingAction=null;portfolio=null;editTarget=null;
  db=null;batch=null;assistance=null;pos=0;
  selectedBooks.clear();movingBills=[];multiSelecting=false;useBookCatalog();
  indexedBook=null;catIndex=null;catKind='支出';catOpen=null;assignIds=[];
  indexedTagBook=null;indexedTagScope='';tagIndexCache=null;tagOpen=null;tagAssignIds=[];
  claimNames=[];claimIds=[];trend='支出';groupBy='category';hiddenMoney=false;
  selected.clear();activeList=[];showRows=[];reviewFormIds=[];filters={};span='';pageno=1;view='home';
  if(dlg.open)dlg.close();
  dlg.replaceChildren();root.replaceChildren();
  document.body.classList.remove('open');
  $('#tip').hidden=true;$('#tip').textContent='';
  $('#toast').classList.remove('on');$('#toast').textContent='';
 }
 async function request(path,payload,expiredMessage){
  const generation=epoch;
  const protectedRoute=!Object.hasOwn(authFields,path);
  const saving=protectedRoute&&payload&&path!=='preview'&&path!=='logout';
  if(saving)refreshId++;
  const headers={'Content-Type':'application/json','X-Qingzhang':'1'};
  if(protectedRoute&&session)headers['X-Qingzhang-Session']=session;
  if(protectedRoute&&shareId&&path!=='logout')headers['X-Qingzhang-Share']=shareId;
  if(path==='reset'&&resetMarker)headers['X-Qingzhang-Session']=resetMarker;
  if(protectedRoute&&path!=='data'&&!session)throw Error('请重新登录。');
  let response;
  try{
   response=await fetch('/api/'+path,{
    method:payload?'POST':'GET',headers,
    body:payload?JSON.stringify(payload):undefined,credentials:'same-origin',mode:'same-origin',
    cache:'no-store',redirect:'error',signal:AbortSignal.timeout(45000)
   });
  }catch{
   if(generation!==epoch)throw cancelled();
   throw Error(saving?'未收到保存结果，请先刷新核对。请勿重新录入同一笔。':'连接中断，请检查网络后重试。');
  }
  const data=await response.json().catch(()=>null);
  if(generation!==epoch)throw cancelled();
  instant=response.headers.get('X-Qingzhang-Instant')==='1';
  if((response.status===401||response.status===403)&&protectedRoute){
   const message=expiredMessage||(db?'登录已过期，请重新登录。':'');
   clear();auth('login',message);throw cancelled();
  }
  if(shareId&&response.status===404){
   // Revoke visible and detached drafts before fetching our own workspace.
   await switchShare('');
   if(db)toast('共享权限已失效，已返回我的账本。');
   throw cancelled();
  }
  if(response.status===409)throw Error(data?.error||'另一台设备已修改账本，请刷新后再处理。');
  if(!response.ok||!data)throw Error(data?.error||(saving?'保存结果未确认，请刷新核实。':'服务暂不可用，请稍后重试。'));
  if(path==='data'){
   if((data.shareId||'')!==shareId)throw Error('账本身份不符，请重新读取。');
   const next=response.headers.get('X-Qingzhang-Session');
   if(!next||(session&&next!==session)){
    clear();auth('login','会话已变更，请重新登录。');throw cancelled();
   }
   session=next;
  }
  return data;
 }

  // Ask Chromium's password manager to save a successful login. Passwords are
  // never written to localStorage/sessionStorage or sent anywhere else.
  function rememberPassword(email,password){
   try{
    if(typeof PasswordCredential!=='function'||!navigator.credentials?.store)return;
    const credential=new PasswordCredential({id:email,password,name:email});
    Promise.resolve(navigator.credentials.store(credential)).catch(()=>{});
   }catch{}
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
    <p>手机和电脑同步记账。<br>每本账都可以单独管理，按需与他人共享。</p>
   </div>
   <form method="post" action="/api/${action}" autocomplete="on" class="qz-form">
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
  if(action==='login')form.addEventListener('keydown',e=>{
   if(e.key!=='Enter'||e.isComposing||e.keyCode===229||e.ctrlKey||e.metaKey||e.altKey||e.repeat)return;
   if(!e.target.matches('input[name="email"],input[name="password"]'))return;
   e.preventDefault();
   if(form.getAttribute('aria-busy')!=='true')form.requestSubmit();
  });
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
    if((action==='login'||action==='signup')&&result.ok)rememberPassword(email,password);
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
   await reloadData();
   launchBoard(launchParams);
   launchParams=new URLSearchParams();
  }catch(err){
   if(err.name!=='AbortError')retry(err.message,'retry');
  }
 }
 async function switchShare(next){
  // Invalidate pending reads, but keep the tab binding across the switch.
  const binding=session;
  clear();
  session=binding;
  shareId=next;
  await open();
 }
 function idle(){
  return db&&!document.hidden&&!busy&&!dlg.open&&!dirty&&
   !document.activeElement?.matches('input,textarea,select');
 }
 function waitForIdle(){
  pendingRefresh=true;
  if(refreshTimer)return;
  refreshTimer=setInterval(()=>{
   if(!pendingRefresh){clearInterval(refreshTimer);refreshTimer=0;return}
   if(idle()&&!selected.size&&!multiSelecting)refresh();
  },2000);
 }
 function refreshed(){pendingRefresh=false;if(refreshTimer){clearInterval(refreshTimer);refreshTimer=0}}
 async function refresh(){
  // Revalidate on foreground even while editing. Replace the view only when idle.
  if(!db||busy||refreshing)return;
  const version=++refreshId;
  refreshing=true;
  try{
   const data=await api('data');
   if(version!==refreshId||!db)return;
   if(shareId&&data.books?.[0]?.role!==sharedBook().role){
    await switchShare(shareId);
    if(db)toast('共享权限已变更，已重新读取账本。');
    return;
   }
   if(!idle()||selected.size||multiSelecting||data.revision<db.revision){waitForIdle();return}
   // Grants from another owner do not increment our private revision.
   if(data.revision===db.revision&&JSON.stringify(data.sharedBooks)===JSON.stringify(db.sharedBooks)){refreshed();return}
   acceptData(data);refreshed();draw();
  }catch(err){
   refreshed();
   if(err.name!=='AbortError')toast('刷新失败，当前显示上次读取的账本。');
  }finally{
   refreshing=false;
  }
 }
 function savedButStale(){
  recovery={shareId,view,filters:{...filters},span,books:[...selectedBooks]};
  clear();
  retry('已保存到云端，未能刷新最新数据。请重新读取，不要重复提交。','retry');
 }
 async function start(){
  shareId=recovery?.shareId||'';
  if(!started){
   started=true;
   document.title='青账 · 独立云账本';
   document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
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
  // Only non-sensitive view and book selectors may survive sign-in.
  launchParams=new URLSearchParams();
  for(const key of ['view','book'])for(const value of query.getAll(key)){
   if(/^[a-z,]{1,40}$/.test(value)||(key==='book'&&/^[a-f0-9-]{36}$/.test(value)))launchParams.append(key,value);
  }
  const done=await open();
  if(recovery&&db){
   const r=recovery;recovery=null;
   setBookScope(r.books);span=r.span||span;
   navigate(r.view||'home',r.filters||{});
  }
  return done;
 }

 function identity(){
  const email=esc(db.accountEmail||'');
  return `<div class="qz-user"><span title="${email}">${email}</span>${view==='db'?'':btn('logout','退出登录','link')}</div>`;
 }
 return {start,request,logout,savedButStale,identity,switchShare};
})();
