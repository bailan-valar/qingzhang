'use strict';

// Amounts are cents. A loan has a single direction, and only repayments naming
// its ID reduce the principal. A matching reverse transfer is never inferred.
function loanRegister(rows){
 const paid=new Map();
 for(const row of rows)if(row.transferMode==='还款'&&row.loanId){
  const list=paid.get(row.loanId)||[];list.push(row);paid.set(row.loanId,list);
 }
 return rows.filter(row=>row.transferMode==='借款').map(row=>{
  const payments=paid.get(row.id)||[],repaid=sumRows(payments);
  return {row,payments,repaid,left:row.amount-repaid};
 });
}
function sideName(r,from){
 const owner=from?r.fromOwner:r.toOwner,book=from?r.fromBook:r.toBook;
 return [owner,book].filter(Boolean).join(' · ');
}
function loanName({row:r,left}){
 return r.date+'　'+sideName(r,true)+' 借给 '+sideName(r,false)+'　未还 '+yuan(left)+' · '+r.memo;
}
function loanRole(r){
 return r.fromOwner==='本人'?(r.toOwner==='本人'?'本人跨账本':'本人借出'):r.toOwner==='本人'?'本人借入':'他人往来';
}
function loanPage(){
 const all=loanRegister(db.ledger);
 const scoped=all.filter(({row:r})=>
  (!selectedBooks.size||selectedBooks.has(r.fromBook)||selectedBooks.has(r.toBook))&&
  fmatch('role',loanRole(r))&&matches(filters.q,r.account,r.toAccount,r.fromOwner,r.toOwner,r.id,r.memo));
 const open=scoped.filter(n=>n.left>0),closed=scoped.filter(n=>n.left===0);
 const list=filters.state==='open'?open:filters.state==='closed'?closed:scoped;
 const book=singleBook();
 const sums=book?[
  ['本账本应收',sumRows(open.filter(n=>n.row.fromBook===book),'left')],
  ['本账本应还',sumRows(open.filter(n=>n.row.toBook===book),'left')],
  ['已还本金',sumRows(scoped,'repaid')]
 ]:[
  ['借款本金',sumRows(scoped.map(n=>n.row))],
  ['已还本金',sumRows(scoped,'repaid')],
  ['未还本金',sumRows(open,'left')]
 ];
 const render=records=>records.map(({row:r,left,repaid,payments})=>`<div class="loan-item">
  <button data-go="bill:${esc(r.id)}" class="loan-main">
   <span>${tag(left?repaid?'部分还款':'未还':'已结清',left?'amber':'green')} <small>${esc(r.date)} · ${esc(r.memo)}</small></span>
   <b>${esc(sideName(r,true))} <em>借给</em> ${esc(sideName(r,false))}</b>
   <small>${esc(r.account)} 转至 ${esc(r.toAccount)} · ${payments.length} 次还款</small>
  </button>
  <div class="loan-numbers"><b>未还 ${yuan(left)}</b><small>本金 ${yuan(r.amount)} · 已还 ${yuan(repaid)}</small></div>
  ${left?btn('loanPay:'+r.id,'登记还款','action'):btn('bill:'+r.id,'查看详情','border')}</div>`).join('')||empty(all.length?'没有符合筛选的借款':'暂无借款。登记借款后，可在这里查看未还本金和每次还款。');
 return `<div class="loan-summary">${sums.map(([label,n])=>`<article><span>${label}</span><strong>${yuan(n)}</strong></article>`).join('')}</div>
 <article class="content loan-content"><div class="filters">
  ${search('搜索持有人、账户或事项')}${pick('role','所有借还方向',['本人借出','本人借入','本人跨账本','他人往来'])}${btn('dueFrom:loan','按往来单查看','link')}
 ${btn('reset','重置','link')}${btn('nav:wallet','账户管理','link','wallet')}</div>
 <div class="states">${[['','全部',scoped],['open','未结清',open],['closed','已结清',closed]].map(([v,t,a])=>tab('loanState:'+v,t+' '+a.length,(filters.state||'')===v)).join('')}</div>
 <p class="hint">按借款原单汇总所有期间，部分还款只冲减本金。${book?'同一账本内不同持有人之间的借款，分别计入应收和应还。':'双方都在筛选范围内时，本金只计一次。'}借还不计收支。</p>
 ${pages(list,render)}</article>`;
}
const transferModes=['收支','借款','还款','内部转账'];
function transferChoices(){
 return (db.accountPrefs||[]).filter(x=>BOOKS.includes(x.book)&&['本人','他人'].includes(x.ownerType)&&(x.ownerType==='本人'||x.owner))
  .map(x=>[x.name,[x.book,x.owner||'本人',x.alias?x.alias+'（'+x.name+'）':x.name].join(' · ')]);
}
function transferNote(mode){
 return ({
  '收支':'转出账本记支出，转入账本记收入。两端分别选分类，共用一个转账编号。',
  '借款':'转出方借出，转入方借入。生成一笔未结清借款，不计收支。',
  '还款':'选择借款原单后自动反向填写账户。可分次偿还本金，不计收支。',
  '内部转账':'只更新两端账户余额，不计收支，也不产生欠款。'
 })[mode]||'请按这次转账的实际用途选择一种记法。';
}
function transferForm(snap={}){
 const mode=snap['转账性质']||'',loanId=snap['借款原单']||'';
 const loans=loanRegister(db.ledger).filter(n=>n.left>0),loan=loans.find(n=>n.row.id===loanId);
 const pay=mode==='还款',choices=transferChoices();
 const missing=pay?!loans.length:choices.length<2;
 const canSetup=view==='wallet'&&portfolio;
 const fixed=(k,v)=>field(k,input(k,'readonly',v),true);
 const endpoint=k=>field(k,`<select required name="${k}" aria-label="${k}">${options([['','请选择'+k],...choices],snap[k])}</select>`,true);
 const from=pay?loan?.row.toAccount:snap['转出账户'],to=pay?loan?.row.account:snap['转入账户'];
 const accounts=pay?
  field('借款原单',`<select name="借款原单" aria-label="借款原单" required>${options([['','请选择未结清的借款'],...loans.map(n=>[n.row.id,loanName(n)])],loanId)}</select>`,true)+
  (loan?`<div class="xf-info wide">${esc(loanName(loan))}</div>`+fixed('转出账户',from)+fixed('转入账户',to):'')
  :endpoint('转出账户')+endpoint('转入账户');
 const types=`<fieldset class="xf-modes wide"><legend>转账性质</legend>${transferModes.map(m=>`<label><input name="转账性质" type="radio" value="${m}" required ${mode===m?'checked':''}><span>${m}</span></label>`).join('')}</fieldset>`;
 const help=pay?'没有可关联的未结清借款。请先登记借款。':'转账需要两个已设置持有人和所属账本的账户。请在账户管理中编辑已有账户，或新增账户。';
 const amountHint=loan?'最多 '+yuan(loan.left):'0.00';
 panel('账户转账',`<div class="fields xf-form">
 ${types}<div class="xf-info wide">${esc(transferNote(mode))}</div>
 ${missing?`<div class="wide xf-setup">${help}${pay?btn('loans','查看借还明细','link'):`<div class="xf-actions">${btn('nav:wallet','前往账户管理','action','wallet')}${canSetup?btn('accEdit','新增账户','border','add'):''}</div>`}</div>`:
 accounts+
 field('金额（元）',input('金额',`type="number" min="0.01" step="0.01" inputmode="decimal" required placeholder="${amountHint}"${loan?' max="'+(loan.left/100).toFixed(2)+'"':''}`,snap['金额']),true)+
 (mode==='收支'?categoryPicker('支出分类编号','支出',snap['支出分类编号'])+categoryPicker('收入分类编号','收入',snap['收入分类编号']):'')+
 field('日期',input('日期',`type="date" required max="${chinaDay()}" ${loan?'min="'+loan.row.date+'"':''}`,snap['日期']||chinaDay()))+
 field('时间',input('时间','type="time"',snap['时间']))+
 field('事项说明',input('备注','required placeholder="填写这笔款项的用途"',snap['备注']||''),true)}
 </div><p class="hint">只在青账登记已发生的交易，不会发起实际转款。</p>`,
 btn('close','取消','border')+(missing?'':submit('预览账单')),'transfer');
}
function changeTransfer(target){
 if(!['转账性质','借款原单'].includes(target.name))return;
 const form=target.form,values=Object.fromEntries(new FormData(form));
 if(target.name==='借款原单'){
  delete values['金额'];
 }else if(target.name==='转账性质'){
  if(values['借款原单'])for(const f of ['转入账户','转出账户','金额','借款原单'])delete values[f];
  if(!values['转入账户']&&!values['转出账户']&&!values['金额']&&!values['备注'])dirty=false;
 }
 transferForm(values);
 dlg.querySelector('[name="'+target.name+'"]'+(target.type==='radio'?':checked':''))?.focus({preventScroll:true});
}
function transferEntry(values){
 const mode=values['转账性质'];
 if(!transferModes.includes(mode))throw Error('请选择转账性质。');
 if(!values['转出账户']||!values['转入账户'])throw Error('请先选择双方账户。');
 if(mode==='收支'){
  if(!values['支出分类编号']||!values['收入分类编号'])throw Error('请分别选择转出方的支出分类和转入方的收入分类。');
  const book=name=>db.accountPrefs.find(a=>a.name===name)?.book;
  if(book(values['转出账户'])===book(values['转入账户']))throw Error('记为收支时，请选择两个不同账本的账户。');
 }
 return {...values,类型:mode==='还款'?'还款':'转账'};
}
function transferPreview(entry){
 const mode=entry['转账性质'],amount=Math.round(Number(entry['金额'])*100);
 const side=(name,sign)=>{
  const a=db.accountPrefs.find(x=>x.name===name);
  return `<div><span>${esc(a.book)} · ${esc(a.owner||'本人')}<small>${esc(a.name)}</small></span><b>${hiddenMoney?'':sign}${yuan(amount)}</b></div>`;
 };
 let note=transferNote(mode);
 if(mode==='还款'){
  const loan=loanRegister(db.ledger).find(n=>n.row.id===entry['借款原单']);
  if(loan)note='原借款 '+loan.row.date+' · '+loan.row.memo+'，本次还款后剩余 '+yuan(loan.left-amount)+'。';
 }
 return `<div class="xf-review">${side(entry['转出账户'],'−')}${side(entry['转入账户'],'+')}<p>${esc(note)}</p></div>`;
}
function transferDetail(r){
 // The shared projection intentionally omits the other book, holder and account.
 if(db.shareId)return [['转账性质',r.transferMode],['资金账户',r.account],['转账编号',r.transferId]];
 const outbound=r.transferMode!=='收支'||r.kind==='支出';
 const from=outbound?r.account:r.peerAccount,to=outbound?r.toAccount||r.peerAccount:r.account;
 return [['转账性质',r.transferMode],['转出方',sideName(r,true)+' · '+from],['转入方',sideName(r,false)+' · '+to],['转账编号',r.transferId]];
}
