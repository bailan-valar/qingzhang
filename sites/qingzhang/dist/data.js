
'use strict';
// A cloud build must never try a device copy if its session script is unavailable.
const cloud=typeof QzCloud==='undefined'?null:QzCloud;
const cloudBuild=!!cloud||(typeof document!=='undefined'&&!!document.querySelector('script[src="cloud.js"]'));
const LOCAL_URL='http://127.0.0.1:17652/', live=cloudBuild||location.origin+'/'===LOCAL_URL;
const PURPOSES=['个人日常支出','家庭共同开支','公司代报销','fucking money'];
const CATEGORIES=['吃','出行','住','日用购物','健康','娱乐文化','人情往来','工作','金融费用','其他'];
const nameOf=s=>s==='fucking money'?'个人娱乐':s;
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sumRows=(array,field='amount')=>array.reduce((s,row)=>s+row[field],0);
const money=n=>(n/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const yuan=n=>(hiddenMoney?'••••••':(n<0?'−':'')+'¥'+money(Math.abs(n)));
const cash=r=>r.kind==='支出'&&r.purpose!=='公司代报销';
const income=r=>r.kind==='收入';
const uniq=arr=>[...new Set(arr.filter(Boolean))];
const matches=(word,...values)=>!word||values.join(' ').toLowerCase().includes(word.toLowerCase().trim());
const primaryKey=r=>r.scope+'-'+r.id;
const chinaDay=()=>new Date(Date.now()+28800000).toISOString().slice(0,10);
const compareDate=(a,b)=>(b.date+b.time).localeCompare(a.date+a.time);
let db,mode=cloudBuild?'cloud':live?'local':'blank',hiddenMoney=false;
async function api(path,payload){
 if(cloudBuild)return cloud.request(path,payload);
 const r=await fetch('/api/'+path,{method:payload?'POST':'GET',headers:{'Content-Type':'application/json','X-Qingzhang':'1'},body:payload?JSON.stringify(payload):undefined,cache:'no-store'});
 const obj=await r.json();
 if(!r.ok)throw Error(obj.error||'服务暂不可用');
 return obj;
}
function bindData(data){
 db=data;
 db.ledger.sort(compareDate);db.imports.sort(compareDate);
 db.catalog=new Map(db.imports.map(r=>[primaryKey(r),r]));
 db.bank=new Map(db.ledger.map(r=>[r.id,r]));
 db.reviewRows=db.imports.filter(r=>r.scope==='test'&&r.source==='支付宝导入'&&db.review.notes[r.id]);
 db.reviewRows.forEach(r=>r.review=db.review.notes[r.id]);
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
 const {ledger,imports,batches,review,accountBases=[],accountPrefs=[]}=db;
 return {format:'qingzhang-1',demo:mode==='demo'||!!db.demo,accountBases,accountPrefs,ledger,imports:imports.map(({review,...row})=>row),batches,review,warnings:[]};
}
function snapshot(){
 saveBlob('青账-'+chinaDay()+'.json',JSON.stringify(snapshotObject()));
}
function checkSnapshot(x){
 if(x.format!=='qingzhang-1'||!x.review?.notes||!Array.isArray(x.batches)||!Array.isArray(x.imports)||!Array.isArray(x.ledger))throw Error('请选择由青账导出的 JSON 账本。');
 for(const r of x.ledger.concat(x.imports)){
  if(!Number.isSafeInteger(r.amount)||!/^\d{4}-\d\d-\d\d$/.test(r.date)||typeof r.time!=='string'||!(/^[\w-]+$/).test(r.id))throw Error('账本明细格式不正确');
 }
 if(x.batches.some(b=>!Array.isArray(b.ids)))throw Error('批次信息不完整');
 validateAccounts(x);
 x.warnings=[];return x;
}
function readMarkdown(text){
 const src=text.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n'),section=src.split('\n## 全量分类\n')[1]?.split('\n## 定稿前检查')[0];
 const year=src.match(/^\*\*(\d{4}) 年 /m)?.[1];
 if(!section||!year)throw Error('请选择 Obsidian 中的支付宝对话核对单.md');
 const topics=Object.fromEntries([...src.matchAll(/^### 疑点 (\d+) (.+)$/gm)].map(m=>[m[1],m[2]]));
 const held=new Set([...src.matchAll(/^\*\*(\d+) 号暂跳过\*\*/gm)].map(m=>m[1]));
 for(const m of src.matchAll(/另有 \d+ 笔暂跳过，([^。\n]*)/g))for(const h of m[1].matchAll(/(\d+) 号/g))held.add(h[1]);
 const notes={},imports=[],batches=[],map=new Map(),source='支付宝导入',scope='test';
 const re=/^> - \*\*(\d+) 号\*\*　(\d\d-\d\d) (\d\d:\d\d(?::\d\d)?)　(支出|收入|不计收支) ¥([\d,.]+)　(.+)　(ALI-\d+)　原表 (\d+) 行 *\n>   (已答|初判|已有草稿|已排除) · (.+)$/gm;
 for(const m of section.matchAll(re)){
  const [_,key,md,time,kind,v,more,batch,num,stage,raw]=m,id=Number(key),date=year+'-'+md,row=Number(num),amount=Math.round(Number(v.replaceAll(',',''))*100);
  const vals=more.split('　'),state=vals.pop(),account=vals.pop(),product=vals.join(' ');
  const [line,advice='']=raw.split(' · 复核建议'),group=line.match(/ · 疑点 (\d+)$/)?.[1]||'',summary=line.replace(/ · 疑点 \d+$/,'');
  if(notes[id]||!Number.isSafeInteger(amount))throw Error('核对单有重复编号或金额异常。');
  notes[id]={batch,row,date,amount,stage,group,summary,topic:topics[group]||'',advice:advice.trim(),held:held.has(key),edit:null};
  imports.push({id,scope,batch,source,row,date,time,kind,amount,party:'',product,account,state,status:stage==='已排除'?'已排除':'待审核',issues:[],links:[],suggestion:summary,posted:[]});
  if(!map.has(batch))map.set(batch,{id:batch,source,scope,date:'',total:0,added:0,ids:[]});
  const b=map.get(batch);b.total++;b.added++;b.ids.push(id);
 }
 if(!imports.length||imports.length!==(section.match(/^> - \*\*/gm)||[]).length)throw Error('核对单明细不完整，未加载。');
 const opinion=src.split('<!-- ledger-site-review:start v1 -->')[1]?.split('<!-- ledger-site-review:end -->')[0]||'';
 for(const line of opinion.split('\n').filter(l=>/^\| \d+ \|/.test(l))){
  const [id,,,,,status,purpose,category,note]=line.slice(2,-2).split(' | ').map(s=>s.replace(/&#(\d{1,3});/g,(_,n)=>String.fromCharCode(+n)));
  if(notes[id])notes[id].edit={status,purpose,category,note};
 }
 batches.push(...map.values());
 return {ledger:[],imports,batches,review:{version:'file',warning:'',notes},warnings:[]};
}
function exportRows(rows){
 const cell=v=>'"'+String(v??'').replace(/^[\s=+\-@]/,"'$&").replaceAll('"','""')+'"';
 const text=rows.map(r=>r.map(cell).join(',')).join('\r\n');
 saveBlob('青账明细-'+chinaDay()+'.csv','\uFEFF'+text,'text/csv;charset=utf-8');
}
