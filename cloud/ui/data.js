
'use strict';
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sumRows=(array,field='amount')=>array.reduce((s,row)=>s+row[field],0);
const money=n=>(n/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const yuan=n=>(hiddenMoney?'••••••':(n<0?'−':'')+'¥'+money(Math.abs(n)));
const cash=r=>r.kind==='支出'&&r.purpose!=='公司代报销';
const income=r=>r.kind==='收入';
// 承担方 is who ultimately bears an expense; it is independent from the
// consumption category and from the book used for filtering.
const expenseBearer=r=>{
 if(r.kind!=='支出'||r.transferMode||r.transferId)return '';
 if(r.bearer==='公司')return r.company?'公司 · '+r.company:'公司 · 待确认';
 if(r.bearer==='家庭')return '家庭';
 if(r.bearer==='本人')return '本人';
 if(r.purpose==='公司代报销')return r.company?'公司 · '+r.company:'公司 · 待确认';
 if(r.purpose==='家庭共同开支'||r.book==='家庭共同开支')return '家庭';
 if(['个人日常支出','fucking money'].includes(r.purpose)||r.book)return '本人';
 return '';
};
const bearerKind=r=>{const value=expenseBearer(r);return value.startsWith('公司')?'公司':value==='家庭'?'家庭':value==='本人'?'本人':''};
const uniq=arr=>[...new Set(arr.filter(Boolean))];
const matches=(word,...values)=>!word||values.join(' ').toLowerCase().includes(word.toLowerCase().trim());
const primaryKey=r=>r.scope+'-'+r.id;
const chinaMinute=()=>new Date(Date.now()+28800000).toISOString().slice(0,16);
const chinaDay=()=>chinaMinute().slice(0,10);
const compareDate=(a,b)=>(b.date+b.time).localeCompare(a.date+a.time);
let db,hiddenMoney=false;
function api(path,payload,expiredMessage){
 return QzCloud.request(path,payload?{...payload,revision:db.revision}:undefined,expiredMessage);
}
function bindData(data){
 if(!data||!Number.isSafeInteger(data.revision)||!Array.isArray(data.ledger)||!Array.isArray(data.imports)||
    !Array.isArray(data.batches)||!data.review?.notes||data.demo)throw Error('数据不完整，请刷新重试。');
 if(db&&data.revision<db.revision)throw Error('云端版本尚未更新，请稍后刷新。');
 const books=data.books??defaultBooks;
 if(!Array.isArray(books)||!books.length||
    (data.shareId&&(books.length!==1||!['viewer','editor'].includes(books[0]?.role))))throw Error('账本权限信息不完整，请刷新重试。');
 validateAccounts(data,books.map(b=>b.name));
 if(data.tags!==undefined&&!Array.isArray(data.tags))throw Error('数据不完整，请刷新重试。');
 data.warnings??=[];
 data.tags??=[];
  data.importRules??=[];
  if(!Array.isArray(data.importRules))throw Error('数据不完整，请刷新重试。');
 data.ledger.sort(compareDate);data.imports.sort(compareDate);
 data.catalog=new Map(data.imports.map(r=>[primaryKey(r),r]));
 data.bank=new Map(data.ledger.map(r=>[r.id,r]));
 data.reviewRows=data.imports.filter(r=>r.scope==='test'&&r.source==='支付宝导入'&&data.review.notes[r.id]);
 data.reviewRows.forEach(r=>r.review=data.review.notes[r.id]);
 useBookCatalog(books);
 db=data;
}
function reviewState(r){
 const n=r.review;
 if(!n)return r.status;
 if(n.edit)return n.edit.status;
 if(n.held)return '待查';
 if(n.stage==='初判')return n.group?'待核对':'其他初判';
 return n.stage==='已答'?'已核对':n.stage;
}
const reviewCounts=()=>db.reviewRows.reduce((d,r)=>{let k=reviewState(r);d[k]=(d[k]||0)+1;return d},{});
function saveBlob(name,txt,type='application/json'){
 const url=URL.createObjectURL(new Blob([txt],{type})),a=document.createElement('a');
 a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
}
function snapshotObject(){
  const {ledger,imports,batches,review,tags=[],accountBases=[],accountPrefs=[],importRules=[]}=db;
  const books=db.books?.map(({id,name,purpose})=>({id,name,purpose}));
  return {format:'qingzhang-1',revision:db.revision,books,categories:db.categories||[],tags,importRules,accountBases,accountPrefs,ledger,imports:imports.map(({review,...row})=>row),batches,review,warnings:[]};
}
function snapshot(){
 saveBlob('青账-'+chinaDay()+'.json',JSON.stringify(snapshotObject()));
}
function exportRows(rows){
 const cell=v=>'"'+String(v??'').replace(/^[\s=+\-@]/,"'$&").replaceAll('"','""')+'"';
 const text=rows.map(r=>r.map(cell).join(',')).join('\r\n');
 saveBlob('青账明细-'+chinaDay()+'.csv','\uFEFF'+text,'text/csv;charset=utf-8');
}
