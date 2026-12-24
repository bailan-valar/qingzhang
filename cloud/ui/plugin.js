'use strict';

// This page intentionally loads neither the ledger scripts nor /api/data.
(() => {
  const root = document.getElementById('view');
  const query = location.search;
  const authorizing = location.pathname === '/oauth/authorize' || Boolean(query);
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('qingzhang-session') : null;
  const permissions = {
    'ledger.read':['读取账本','查看流水、收支汇总、账户、分类和可核对账单。','M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0'],
    'ledger.write':['手动记账','预览并保存单笔手动记账，保存前需要确认。','M13 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7 M17 3l4 4L11 17H7v-4Z'],
    'review.write':['填写核对意见','保存单笔核对意见，不会直接入账。','M7 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2 M8 3h8v4H8Z M8 14l3 3 6-6'],
    'rule.write':['管理导入规则','查看、试算、新增、修改、停用或删除导入规则；只预填待整理草稿，不会直接入账。','M4 7h16M4 12h16M4 17h10 M17 15l3 3-3 3']
  };
  const find = selector => root.querySelector(selector);
  const escape = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const sessionHeader = 'X-Qingzhang-Session';
  let version = 0, session = '', busy = false;
  function scopes(text){
    const list = typeof text === 'string' ? text.split(' ') : [];
    if(!list.length || list.some(key=>!Object.hasOwn(permissions,key)) || new Set(list).size!==list.length)throw Error();
    return list;
  }
  function show(html){
    version++;
    busy = false;
    root.innerHTML = html;
    root.removeAttribute('aria-busy');
  }
  function lock(){
    busy = true;
    root.setAttribute('aria-busy','true');
    root.querySelectorAll('button,input').forEach(el=>el.disabled=true);
    return version;
  }
  async function request(path,body,protectedAction=false){
    const headers = {'X-Qingzhang':'1'};
    if(body)headers['Content-Type']='application/json';
    if(protectedAction){
      if(!session)throw 401;
      headers[sessionHeader]=session;
    }
    const response = await fetch(path,{
      method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,headers,
      credentials:'same-origin',mode:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',
      redirect:'error',signal:AbortSignal.timeout(25000)
    });
    if(!response.ok)throw response.status;
    return {data:await response.json(),marker:response.headers.get(sessionHeader)};
  }
  function problem(message,retry=false){
    session='';
    show('<h1>连接未完成</h1><p role="alert">'+escape(message)+'</p><div class="links">'+
      (retry?'<button type="button" class="link">重新检查</button>':'')+
      '<a href="/plugin.html">管理连接</a><a href="/">返回青账</a></div>');
    if(retry)find('button').onclick=()=>start();
  }
  function login(message='',email=''){
    session='';
    show('<h1>登录青账</h1><p>'+(authorizing?'登录后请核对账号和权限，再决定是否授权 ChatGPT。':'登录后可查看或撤销 ChatGPT 连接。')+
      '</p><form method="post"><label>青账邮箱<input type="email" name="email" required autocomplete="username" inputmode="email" maxlength="254" spellcheck="false" autocapitalize="none"></label>'+
      '<label>密码<input type="password" name="password" required autocomplete="current-password"></label>'+
      '<button class="primary" type="submit">登录青账</button></form>'+
      '<p class="message" role="alert">'+escape(message)+'</p>'+
      '<div class="links"><a href="/" target="_blank" rel="noopener noreferrer">注册或找回密码</a>'+
      (authorizing?'<button type="button" class="link" id="stop">取消连接</button>':'<a href="/">返回青账</a>')+'</div>');
    const form=find('form');
    form.elements.email.value=email;
    if(find('#stop'))find('#stop').onclick=()=>problem('已取消。你可以关闭此页，返回 ChatGPT。');
    form.onsubmit=async event=>{
      event.preventDefault();
      if(busy)return;
      const address=form.elements.email.value.trim();
      const payload={email:address,password:form.elements.password.value};
      form.elements.password.value='';
      const current=lock();
      try{
        const {data}=await request('/api/login',payload);
        if(current!==version)return;
        if(!data?.ok)throw Error();
        channel?.postMessage('changed');
        start();
      }catch(status){
        if(current!==version)return;
        login(status===429?'操作频繁，请稍后再试。':[400,401,403].includes(status)?
          '登录失败，请核对邮箱、密码和邮箱验证状态。':'连接中断，请稍后重新登录。',address);
      }
    };
  }
  function identity(email){
    return '<div class="account"><div><small>当前青账账号</small><b dir="ltr">'+escape(email)+'</b></div>'+
      '<button type="button" class="link" id="switch">切换账号</button></div>';
  }
  function safeRedirect(value){
    // Match the entire raw authority and path. Do not normalize a supplied path first.
    return typeof value==='string' && /^https:\/\/chatgpt\.com\/(?:connector_platform_oauth_redirect|connector\/oauth\/[a-zA-Z0-9_-]{1,180})(?:\?[^\s#\\]*)?$/.test(value);
  }
  async function action(kind,body){
    if(busy)return;
    const current=lock();
    try{
      const {data}=await request('/api/'+kind,body,true);
      if(current!==version)return;
      if(kind==='plugin-consent'){
        if(!safeRedirect(data?.redirect))return problem('返回地址未通过检查，已阻止跳转。请在管理连接中核对授权状态。');
        session='';
        show('<p role="status">正在返回 ChatGPT…</p>');
        location.replace(data.redirect);
      }else if(kind==='logout'){
        if(!data?.ok)throw Error();
        channel?.postMessage('changed');
        login('已退出原账号，请登录需要连接的青账账号。');
      }else{
        if(!data?.ok)throw Error();
        start('已撤销这项连接。');
      }
    }catch(status){
      if(current!==version)return;
      if(status===401)return login('登录已过期或账号已切换，请重新登录。');
      if(kind==='plugin-consent')problem('无法确认授权结果。请先检查已连接的应用，如有需要，再从 ChatGPT 重新发起连接。');
      else problem('未能确认操作结果，请重新检查账号和连接。',true);
    }
  }
  function consent(email,list){
    const rows=list.map(key=>{
      const [title,detail,path]=permissions[key];
      return '<li><svg aria-hidden="true" width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+path+'"/></svg>'+
        '<div><strong>'+title+'</strong><p>'+detail+'</p></div></li>';
    }).join('');
    show('<h1>允许 ChatGPT 访问青账吗？</h1>'+identity(email)+
      '<p>授权后，ChatGPT 可对这个账号执行以下操作。</p><ul class="access">'+rows+'</ul>'+
      '<p class="hint">授权自首次连接成功起最长有效 30 天。你可以随时在青账「数据管理」中撤销。若这次连接并非你本人发起，请取消。</p>'+
      '<label class="consent"><input type="checkbox" id="confirm" autocomplete="off">我已核对青账邮箱和上述权限</label>'+
      '<div class="actions"><button type="button" id="deny">取消</button><button type="button" id="allow" class="primary" disabled>同意并连接</button></div>');
    const check=find('#confirm'),allow=find('#allow');
    check.checked=false;
    check.onchange=()=>allow.disabled=busy||!check.checked;
    allow.onclick=()=>{if(check.checked)action('plugin-consent',{query,decision:'allow'});};
    find('#deny').onclick=()=>action('plugin-consent',{query,decision:'deny'});
  }
  function date(value){
    const d=new Date(value);
    return Number.isFinite(d.getTime())?d.toLocaleString('zh-CN',{dateStyle:'medium',timeStyle:'short'}):'时间未知';
  }
  function manage(email,connections,message){
    const rows=connections.map((c,i)=>{
      let labels;
      try{labels=scopes(c.scope).map(key=>permissions[key][0]).join('、');}
      catch{labels='权限信息不完整，请检查此连接';}
      return '<div class="connection"><div><b>ChatGPT</b><p>'+labels+'</p><small>连接于 '+date(c.created_at)+
        '<br>到期于 '+date(c.expires_at)+'</small></div><button class="danger" data-revoke="'+i+'">撤销</button></div>';
    }).join('');
    show('<h1>管理 ChatGPT 连接</h1>'+identity(email)+'<p class="message" role="status">'+escape(message)+'</p>'+
      '<h2>已连接</h2>'+(rows?'<p class="chat-start"><a href="https://chatgpt.com/" target="_blank" rel="noopener noreferrer">打开 ChatGPT 对话 ↗</a>输入 @ 并选择「青账」</p>'+rows:'<p>这个账号还没有连接 ChatGPT。</p>')+
      '<h2>如何连接青账</h2><ol><li>打开 <a href="https://chatgpt.com/plugins" target="_blank" rel="noopener noreferrer">ChatGPT 插件页</a>，点击「＋」，选择添加自定义 MCP 服务器。</li>'+
      '<li>名称填「青账」，复制下方地址作为服务器网址。认证选 OAuth 动态注册，无需手填密钥。</li>'+
      '<li>阅读风险提示，创建插件并检查工具。登录青账后，核对邮箱与权限，再决定是否授权。</li></ol>'+
      '<div class="address"><textarea rows="2" aria-label="青账 MCP 地址" readonly></textarea><button id="copy">复制地址</button></div>'+
      '<p class="hint">插件入口受账号和工作区设置限制。请勿把青账密码或授权链接发到对话中。</p>'+
      '<div class="links"><a href="/">返回青账</a><button type="button" id="reload" class="link">刷新连接</button></div>');
    const address=find('.address textarea'),copy=find('#copy');
    address.value='https://'+location.host+'/mcp';
    copy.onclick=async()=>{
      try{await navigator.clipboard.writeText(address.value);copy.textContent='已复制';}
      catch{address.focus();address.select();copy.textContent='请手动复制';}
    };
    find('#reload').onclick=()=>start();
    root.querySelectorAll('[data-revoke]').forEach(button=>{
      const connection=connections[Number(button.dataset.revoke)];
      button.onclick=()=>{
        if(busy)return;
        find('.confirm')?.remove();
        const confirm=document.createElement('div');
        confirm.className='confirm';
        confirm.innerHTML='<p>撤销后，这项连接将无法继续访问青账。已经发送到对话的内容不会被删除。</p>'+
          '<div class="actions"><button id="keep">保留连接</button><button class="danger" id="revoke">确认撤销</button></div>';
        button.parentElement.after(confirm);
        find('#keep').focus();
        find('#keep').onclick=()=>{confirm.remove();button.focus();};
        find('#revoke').onclick=()=>action('plugin-revoke',{id:connection.id});
      };
    });
  }
  async function start(message=''){
    session='';
    show('<p role="status">正在检查连接…</p>');
    const current=version;
    if(window.top!==window || location.hash || (location.protocol!=='https:'&&!['localhost','127.0.0.1'].includes(location.hostname))){
      return problem('请从 ChatGPT 或青账的数据管理页面打开安全连接。');
    }
    let list;
    if(authorizing){
      try{
        if(!query)throw Error();
        const {data}=await request('/oauth/request'+query);
        if(current!==version)return;
        list=scopes(data?.scope);
      }catch{
        if(current===version)problem('请求无效、已过期或暂时无法验证。请返回 ChatGPT 重新发起连接。');
        return;
      }
    }
    try{
      const {data,marker}=await request('/api/plugin-session');
      if(current!==version)return;
      if(!marker||typeof data?.email!=='string'||!data.email||!Array.isArray(data.connections))throw Error();
      session=marker;
      if(authorizing)consent(data.email,list);
      else manage(data.email,data.connections,message);
      find('#switch').onclick=()=>action('logout',{});
    }catch(status){
      if(current!==version)return;
      if(status===401)login();
      else if(status===404)problem('当前站点未启用 ChatGPT 连接，请联系站点管理员。');
      else problem('暂时无法核实青账账号，请检查网络后重试。',true);
    }
  }
  if(channel)channel.onmessage=()=>start();
  window.addEventListener('pagehide',()=>{session='';show('');});
  window.addEventListener('pageshow',e=>{if(e.persisted)start();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&session&&!busy)start();});
  start();
})();
