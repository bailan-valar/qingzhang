'use strict';
// Each paired posting belongs to one book. Unclassified historical income stays global.
const BOOKS=['个人支出','家庭共同开支'];
const selectedBooks=new Set();
let multiSelecting=false,movingBills=[];
const bookKeys=new Map([['personal',BOOKS[0]],['family',BOOKS[1]]]);
const singleBook=()=>selectedBooks.size===1?[...selectedBooks][0]:'';
const bookScope=()=>selectedBooks.size>1?'合并支出':singleBook();
function setBookScope(books){
 const next=new Set(books);
 selectedBooks.clear();
 for(const b of BOOKS)if(next.has(b))selectedBooks.add(b);
}
function readBookScope(params){
 const ids=params.getAll('book').flatMap(key=>key.split(','));
 setBookScope(ids.map(k=>bookKeys.get(k)));
}
function rememberBookScope(){
 if(!window.history?.replaceState)return;
 const url=new URL(window.location.href);
 url.searchParams.delete('book');
 for(const [key,name] of bookKeys)if(selectedBooks.has(name))url.searchParams.append('book',key);
 // Some embedded browsers restrict history updates. Filtering must still work.
 if(url.href!==window.location.href){
  try{window.history.replaceState(window.history.state,'',url)}catch{/* session-only selection */}
 }
}
function hasBookIncome(){
 return db?.ledger?.some(r=>r.kind==='收入'&&r.transferMode==='收支'&&BOOKS.includes(r.book));
}
function rowBook(r){
 if(!r)return '';
 const src=r.original?db.bank.get(r.original)||r:r;
 if(src.kind==='收入'&&src.transferMode==='收支'&&BOOKS.includes(src.book))return src.book;
 if(src.kind!=='支出'||src.purpose==='公司代报销')return '';
 return bookOf(src);
}
function bookOf(r){
 if(BOOKS.includes(r?.book))return r.book;
 if(r?.purpose==='家庭共同开支')return BOOKS[1];
 return ['个人日常支出','fucking money','个人支出'].includes(r?.purpose)?BOOKS[0]:'';
}
function bookLabel(r){
 if(r.transferMode&&r.transferMode!=='收支')return r.transferMode+' · '+r.fromBook+' 至 '+r.toBook;
 return rowBook(r)||(r.purpose==='公司代报销'?'公司代报销':'');
}
function bookRows(rows,scope=selectedBooks){
 // Filter once so a loan touching two selected books is still one movement.
 const chosen=scope instanceof Set?scope:new Set(scope?[scope]:[]);
 return chosen.size?rows.filter(r=>chosen.has(rowBook(r))||
  (r.transferMode&&r.transferMode!=='收支'&&(chosen.has(r.fromBook)||chosen.has(r.toBook)))):rows;
}
function bookTotals(rows,book){
 const list=bookRows(rows,book).filter(cash);
 const gross=sumRows(list),net=sumRows(list,'net');
 return {gross,net,returned:gross-net,count:list.filter(r=>r.net>0).length};
}
function bookModeButton(){
 return `<button class="bk-mode ${multiSelecting?'action':'border'}" data-go="bookMode" aria-pressed="${multiSelecting}">${icon(multiSelecting?'done':'many',16)}${multiSelecting?'完成':'多选'}</button>`;
}
function bookBar(rows,detailed=false,incoming=false){
 const checking=multiSelecting||selectedBooks.size>1;
 const buttons=['',...BOOKS].map((v,i)=>{
  const receipts=incoming?bookRows(rows,v).filter(income):null;
  const total=receipts?{net:sumRows(receipts,'net'),count:receipts.length}:detailed?bookTotals(rows,v):null;
  const on=v?selectedBooks.has(v):selectedBooks.size===0;
  const mark=checking&&v?`<i class="bk-check" aria-hidden="true">${on?icon('done',13):''}</i>`:icon(['layers','person','household'][i],17);
  return `<button data-go="switchBook:${v}" aria-pressed="${on}" class="bk-choice" ${v?'':'title="清除账本筛选，查看全部流水"'}>
  <span class="bk-name">${mark}${v||'全部账本'}</span>
  ${total?`<span class="bk-amount">${yuan(total.net)}</span><small>${total.count} 笔${incoming?'收入':'净支出'}</small>`:''}</button>`;
 });
 const choices=`<div role="group" aria-label="筛选账本" class="book-bar ${detailed?'bk-summary':'bk-compact'}">${buttons.join('')}</div>`;
 return detailed?choices:`<div class="bk-chooser">${choices}${bookModeButton()}</div>`;
}
function toggleBookMode(){
 multiSelecting=!multiSelecting;
 stage();
 root.querySelector('[data-go="bookMode"]')?.focus({preventScroll:true});
}
function switchBook(book){
 if(book&&!BOOKS.includes(book))return;
 if(!book)setBookScope([]);
 else if(!multiSelecting)setBookScope([book]);
 else if(selectedBooks.has(book))selectedBooks.delete(book);
 else selectedBooks.add(book);
 rememberBookScope();
 selected.clear();pageno=1;trend='支出';
 if(view==='rows'){
  if(selectedBooks.size){
   if(!['净支出','支出','退款','转账','还款','收入'].includes(filters.kind)||(filters.kind==='收入'&&!hasBookIncome()))delete filters.kind;
   if(filters.categoryId&&categoryNode(filters.categoryId)?.kind==='收入'&&!hasBookIncome()){
    delete filters.categoryId;delete filters.direct;
   }
  }
 }else if(view==='pie'){
  if(groupBy==='income'&&hasBookIncome())trend='收入';else groupBy='category';
  if(!multiSelecting)delete filters.statNode;
 }
 stage();
 root.querySelector(`[data-go="switchBook:${book}"]`)?.focus({preventScroll:true});
}
function bookBalance(rows,full){
 const t=bookTotals(rows,selectedBooks),receipts=bookRows(rows).filter(income);
 return `<article class="balance">
 <div class="btxt">${singleBook()||'已选 '+selectedBooks.size+' 本'} · ${full?'年度':'本月'}净支出</div>
 <div class="big">${yuan(t.net)}</div>
 ${receipts.length?`<button data-go="kind:收入" class="bk-incoming">账本转入收入 <b>${yuan(sumRows(receipts,'net'))}</b></button>`:''}
 <div class="pair bk-pair"><button data-go="kind:支出"><span>支出原额</span><strong>${yuan(t.gross)}</strong></button>
 <div><span>已退回原单</span><strong>${yuan(t.returned)}</strong></div></div></article>`;
}
function bookField(name,src,optional=false){
 const chosen=src?.purpose==='公司代报销'?src.purpose:bookOf(src);
 const opts=BOOKS.map(v=>opt(v,v,chosen)).join('');
 return field('所属账本',`<select name="${name}" aria-label="所属账本">
 ${opt('',optional?'不指定':'请选择账本',chosen)}
 <optgroup label="支出账本">${opts}</optgroup>
 <optgroup label="单独核算">${opt('公司代报销','公司代报销',chosen)}</optgroup></select>`,!optional);
}
function toBookPayload(obj,manual=false){
 const key=manual?'支出用途':'purpose';
 if(BOOKS.includes(obj[key])){
  obj[manual?'账本':'book']=obj[key];delete obj[key];
 }
 return obj;
}
function showBookDialog(id){
 const rows=id?[db.bank.get(id)]:showRows.filter(r=>selected.has(r.id));
 if(!rows.length||rows.some(r=>r?.kind!=='支出'||r.transferId||!rowBook(r)))return toast('只能移动个人或家庭支出原单。');
 movingBills=rows.map(r=>r.id);
 const from=uniq(rows.map(rowBook));
 const targets=from.length===1?BOOKS.filter(x=>x!==from[0]):BOOKS;
 const lines=rows.map(r=>`<p>${esc(r.date)} · ${esc(labelBill(r))} · ${yuan(r.amount)}<br>${rowBook(r)} › ${esc(pathText(r))}</p>`).join('');
 const content=rows.length===1?lines:`<details><summary>查看选中的 ${rows.length} 笔原单</summary>${lines}</details>`;
 panel('移动到其他账本',`<div class="claim-preview">${content}</div><div class="fields">
 ${field('目标账本',select('book',targets.length>1?[['','请选择目标账本'],...targets]:targets,targets.length===1?targets[0]:'','目标账本'),true)}
 </div><p class="hint">关联退款随原单一起移动。分类、金额、付款账户和项目保持不变。</p>`,
 btn('close','取消','border')+submit('确认移动'),'moveBook');
}
async function saveBookMove(data){
 const book=data.book;
 if(!BOOKS.includes(book))throw Error('请选择目标账本。');
 const ids=movingBills.filter(id=>rowBook(db.bank.get(id))!==book);
 if(!ids.length)throw Error('账本没有变化。');
 await commitChange('book',{ids,book});
 delete filters.selection;dlg.close();draw();
 toast('已将 '+ids.length+' 笔支出移至「'+book+'」');
}
