'use strict';

const bookRole=role=>role==='editor'?'可记账':'只读';
function sharedBanner(book){
 return `<div class="bm-banner">
  ${icon('household',19)}<span><strong>${esc(book.name)}</strong><small>共享账本 · ${bookRole(book.role)}</small></span>
  ${btn('bookReturn','返回我的账本','link')}</div>`;
}
function sharedOverview(rows){
 return `<article class="progress"><div class="cardtitle"><h2>流水笔数</h2>${btn('nav:books','切换账本','action')}</div>
 <div class="meters">${['收入','支出','退款'].map(k=>`<button data-go="kind:${k}"><span>${k}</span><strong>${rows.filter(r=>r.kind===k).length}<small> 笔</small></strong></button>`).join('')}</div>
 <small>${canPost()?'可新增收支和登记退款。':'当前为只读权限。'}仅显示这本账的收支与退款。</small></article>`;
}

function ownBookCard(book){
 const {id,name,purpose,members=[]}=book;
 const fixed=defaultBooks.some(b=>b.id===id);
 const customActions=fixed?'':ib('bookRename:'+id,'重命名 '+name,'edit',16)+ib('bookDelete:'+id,'删除 '+name,'trash',16);
 return `<article class="bm-book">
  <div class="bm-head">
   <i class="ava ${purpose==='个人日常支出'?'wallet':'fun'}">${icon(id==='personal'?'person':id==='family'?'household':'books',20)}</i>
   <div><h3>${esc(name)}</h3><small>${esc(purpose)} · ${members.length?'已共享给 '+members.length+' 人':'仅自己'}</small></div>
   <div class="bm-actions">${customActions}</div>
  </div>
  ${members.length?`<div class="bm-members">${members.map(m=>`<div class="bm-member">
   <div><strong>${esc(m.alias)}</strong><small title="${esc(m.code)}">成员码尾号 ${esc(m.code.slice(-6))}</small></div>
   ${tag(bookRole(m.role),m.role==='editor'?'green':'')}
   ${btn('bookMember:'+id+':'+m.code,'权限','link')}${btn('bookRemove:'+id+':'+m.code,'移除','bm-danger')}
  </div>`).join('')}</div>`:''}
  <div class="bm-foot">${btn('bookOpen:'+id,'查看账本','link','rows')}${btn('bookAdd:'+id,'添加成员','action','add')}</div>
 </article>`;
}
function sharedBookCard(book){
 const current=db.shareId===book.id;
 return `<div class="bm-head bm-shared">
  <i class="ava wallet">${icon('household',20)}</i>
  <div><h3>${esc(book.name)}</h3><small title="${esc(book.ownerCode)}">${bookRole(book.role)} · 所有者成员码尾号 ${esc(book.ownerCode?.slice(-6))}</small></div>
  ${current?btn('nav:home','当前账本','action'):btn('bookEnter:'+book.id,'进入账本','border')}
 </div>`;
}
function bookManagement(){
 if(!db.books)return '<article><p class="hint">当前云端版本尚未开放账本管理，请在服务更新后刷新。</p></article>';
 const shared=db.sharedBooks||[];
 return `<div class="bm-layout">
  <div class="bm-main">
   ${db.shareId?'':`<section><h2>我的账本 <small>${db.books.length} 本</small>${btn('bookCode','我的成员码','link bm-code-link','person')}</h2>
    <div class="bm-cards">${db.books.map(ownBookCard).join('')}</div></section>`}
   <section><h2>共享给我 <small>${shared.length} 本</small></h2>
    <article class="bm-list">${shared.length?shared.map(sharedBookCard).join(''):'<p class="hint">暂时没有共享账本。把你的成员码发给账本所有者，等对方添加后刷新即可查看。</p>'}</article>
   </section>
  </div>
  <article class="bm-code">
   <h2>${icon('person',19)}我的成员码</h2>
   <p class="hint">想加入别人的账本时，把这串成员码发给对方。</p>
   <code>${esc(db.memberCode)}</code>
   ${btn('bookCopy','复制成员码','border','copy')}
   <p class="hint">添加成员时，请对方发来成员码。每个账本独立授权，你可以随时修改权限或移除成员。</p>
  </article>
 </div>`;
}

async function manageBooks(action,id,code){
 if(action==='bookCode'){
  root.querySelector('.bm-code').scrollIntoView({block:'center'});
  root.querySelector('[data-go="bookCopy"]').focus({preventScroll:true});
  return;
 }
 if(action==='bookCopy'){
  const original=db;
  try{
   await navigator.clipboard.writeText(db.memberCode);
   if(original===db)toast('成员码已复制');
  }catch{if(original===db)toast('无法自动复制，请选中成员码手动复制。')}
  return;
 }
 if(action==='bookEnter'&&db.sharedBooks?.some(b=>b.id===id))return QzCloud.switchShare(id);
 if(action==='bookReturn')return QzCloud.switchShare('');
 if(db.shareId||!db.books)return;
 const book=db.books.find(b=>b.id===id);
 if(action==='bookCreate')return bookNameDialog();
 if(!book)return toast('账本已更新，请刷新。');
 if(action==='bookOpen'){setBookScope([book.name]);navigate('home');return}
 if(action==='bookRename')return bookNameDialog(book);
 if(action==='bookDelete'){
  return managementDialog('删除空账本',{op:'delete',id},
   detailLines([['账本名称',book.name],['支出用途',book.purpose]])+
   '<p class="warn">删除后无法恢复。仅可删除没有流水、账户、核对意见和成员的自建账本。</p>','确认删除');
 }
 const member=book.members?.find(m=>m.code===code);
 if(action==='bookAdd')return memberDialog(book);
 if(!member)return toast('成员信息已更新，请刷新。');
 if(action==='bookMember')return memberDialog(book,member);
 if(action==='bookRemove'){
  return managementDialog('移除成员',{op:'revoke',id,code},
   detailLines([['账本名称',book.name],['成员备注',member.alias],['成员码',member.code],['权限',bookRole(member.role)]])+
   '<p class="warn">移除后，该成员将无法继续访问这本账，已保存的流水会保留。</p>','确认移除');
 }
}
function managementDialog(title,params,content,confirmLabel){
 const hidden=Object.entries(params).map(([key,value])=>`<input type="hidden" name="${key}" value="${esc(value)}">`).join('');
 panel(title,hidden+content,btn('close','取消','border')+submit(confirmLabel),'manage');
 dlg.querySelector('.fields input:not([readonly])')?.focus();
}
function bookNameDialog(book){
 const name=field('账本名称',`<input name="name" required maxlength="24" value="${esc(book?.name)}" placeholder="例如家庭旅行" autocomplete="off">`,true);
 const purpose=book?'':field('支出用途',select('purpose',[['','请选择支出用途'],...defaultBooks.map(b=>b.purpose)],'','支出用途'),true);
 const help=book?'重命名会同步更新已有流水、核对意见和账户的账本名称。成员权限保持不变。':'这本账的支出按所选用途统计。创建后可修改名称、添加成员，支出用途固定。';
 managementDialog(book?'重命名账本':'新建账本',book?{op:'rename',id:book.id}:{op:'create'},
  `<div class="fields">${name}${purpose}</div><p class="hint">${help}</p>`,book?'保存名称':'创建账本');
}
function memberDialog(book,member){
 const code=field('对方的成员码',`<input name="code" required autocomplete="off" spellcheck="false" ${member?'readonly':''} value="${esc(member?.code)}" placeholder="粘贴对方提供的成员码">`,true);
 const alias=field('成员备注',`<input name="alias" required maxlength="32" autocomplete="off" value="${esc(member?.alias)}" placeholder="填写姓名或称呼">`,true);
 const role=field('成员权限',select('role',[['viewer','只读'],['editor','可记账']],member?.role||'viewer','成员权限'),true);
 const accounts=db.accountPrefs.filter(x=>x.book===book.name).map(x=>x.name);
 const body=`<div class="bm-target">${icon('books')}<strong>${esc(book.name)}</strong></div>
  <div class="fields">${code}${alias}${role}</div>
  <p class="advice">两种权限都能查看本账本过去和今后的收支与退款，包括备注、分类和账户名。盘点余额、导入记录、其他账本和跨账本内部往来不共享。</p>
  <p class="hint">可记账成员还能用本账本的账户新增收支、登记退款。只有所有者能管理成员。</p>
  <p class="hint">${accounts.length?'本账本的账户有 '+esc(accounts.join('、'))+'。':'尚无可用账户。记账前请先到「账户管理」设置账户的所属账本。'}</p>
  <label class="confirmExtra"><input type="checkbox" required>已核对对方的成员码和共享范围</label>`;
 managementDialog(member?'修改成员权限':'添加成员',{op:'grant',id:book.id},body,member?'保存权限':'确认授权');
}
async function saveBookManagement(data){
 for(const key of ['name','code','alias'])if(key in data)data[key]=data[key].trim();
 if(data.op==='create'&&!data.purpose)throw Error('请选择支出用途。');
 if(data.op==='grant'){
  data.code=data.code.toLowerCase();
  if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(data.code))throw Error('请粘贴完整的成员码。');
  if(data.code===db.memberCode)throw Error('你已是账本所有者。');
  if(!dlg.querySelector('[name=code]').readOnly&&db.books.find(b=>b.id===data.id)?.members?.some(m=>m.code===data.code)){
   throw Error('已添加这个成员，请在成员列表中修改权限。');
  }
 }
 await commitChange('manage',data);
 dlg.close();
 rememberBookScope();
 draw();
 toast({create:'账本已创建',rename:'账本已重命名',delete:'空账本已删除',grant:'成员权限已保存',revoke:'成员已移除'}[data.op]);
}
