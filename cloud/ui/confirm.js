'use strict';
// Custom templates deliver a token hash. Default templates redirect through
// Supabase first and deliver a one-use PKCE code via the app's Site URL.
const params = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, '', location.pathname);
const type = params.get('type'), token_hash = params.get('token_hash');
const code = params.get('code'), pkce = code !== null;
const button = document.querySelector('button'), statusLine = document.querySelector('p');
if (pkce ? params.size!==1 || !/^[A-Za-z0-9_-]{24,256}$/.test(code) :
    !['signup','recovery'].includes(type) || !token_hash) {
  location.replace('/?auth=invalid');
} else {
  const reset = type === 'recovery';
  document.querySelector('h1').textContent = pkce ? '完成邮箱验证' : reset ? '找回青账密码' : '确认注册青账';
  statusLine.textContent = pkce ? '请在申请邮件的浏览器继续。验证后可登录或设置新密码。' :
    reset ? '验证通过后，你可以为账户设置新密码。' : '确认邮箱后，你可以登录并创建第一笔流水。';
  button.textContent = pkce ? '继续验证' : reset ? '继续重设密码' : '确认邮箱';
  button.disabled = false;
  button.onclick = async () => {
    button.disabled = true;
    try {
      const response = await fetch(pkce ? '/api/exchange' : '/api/verify', {
        method:'POST', cache:'no-store', mode:'same-origin', credentials:'same-origin', redirect:'error',
        headers:{'Content-Type':'application/json','X-Qingzhang':'1'},
        body:JSON.stringify(pkce ? {code} : {type,token_hash})
      });
      if (response.ok && (await response.json()).ok===true) {
        // Bind this tab's reset form to its own HttpOnly recovery cookie.
        // Only the Worker knows the PKCE flow's purpose.
        const marker=response.headers.get('X-Qingzhang-Session');
        if (!pkce && reset!==Boolean(marker)) throw Error();
        if (marker) {
          try { sessionStorage.setItem('qz-reset-marker',marker); }
          catch {
            statusLine.textContent = '浏览器禁止保存临时标识，请允许站点存储后重新申请密码重置邮件。';
            button.remove();
            return;
          }
        }
        location.replace('/?auth='+(marker?'reset':'confirmed'));
      }
      else if (pkce && [400,404].includes(response.status)) {
        statusLine.textContent = '请在申请邮件的浏览器打开最新链接。注册后可先尝试登录，找回密码请重新申请。';
        button.remove();
      }
      else if (response.status === 400) location.replace('/?auth=invalid');
      else throw Error();
    } catch {
      statusLine.textContent = '暂时无法验证，请稍后重试。';
      button.disabled = false;
    }
  };
}
