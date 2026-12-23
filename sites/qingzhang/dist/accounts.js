'use strict';

// The portfolio is derived exclusively from booked entries and day-end balances.
// Import-only accounts remain visible for reconciliation, with no posted movements.
const GROUPS=['个人资产','负债','家庭共同','往来款','借款来源','待分类'];
const groupInfo=['wallet','bill','life','swap','layers','flag'];
const groupColor=['#148875','#c96942','#7170b8','#4c75ba','#a06b20','#6b8583'];
function defaultGroup(name){
 if(/往来|代付|报销|应付|应收|押金/.test(name))return '往来款';
 if(/信用卡|花呗|白条|借呗|贷款/.test(name))return '负债';
 if(/储蓄卡|借记卡|现金|零钱|余额|存款|理财通/.test(name))return '个人资产';
 return '待分类';
}
const validDay=d=>typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&!isNaN(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const validAcct=s=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=150;
function validateAccounts(obj){
 for(const [key,valid] of [
   ['accountBases',x=>validDay(x.date)&&Number.isSafeInteger(x.amount)],
   ['accountPrefs',x=>GROUPS.includes(x.group)&&typeof x.alias==='string'&&x.alias.length<=64]
 ]){
  const items=obj[key]??[], names=new Set();
  if(!Array.isArray(items))throw Error('账户列表格式不正确');
  for(const x of items){
   if(!x||!validAcct(x.name)||!valid(x)||names.has(x.name))throw Error('账户资料无效或重复，请检查副本');
   names.add(x.name);
  }
 }
}
function accountBook(data,period,today=chinaDay()){
 const all=new Map();
 function get(name){
  if(!name)return;
  if(!all.has(name))all.set(name,{name,alias:'',group:defaultGroup(name),base:null,flow:[],pending:[],income:0,out:0,change:0,balance:null,posted:false});
  return all.get(name);
 }
 for(const x of data.accountBases||[])get(x.name).base=x;
 for(const r of data.ledger){
  const move=['转账','还款'].includes(r.kind);
  const amount=move||r.kind==='支出'?-r.amount:['报销回款','收入','退款'].includes(r.kind)?r.amount:0;
  function add(name,value){
   if(!name||!value)return;
   const a=get(name);a.posted=true;
   if(r.date.startsWith(period)){
    if(value>0)a.income+=value;else a.out-=value;
    a.flow.push({r,value});
   }
   if(a.base&&r.date>a.base.date&&r.date<=today)a.change+=value;
  }
  add(r.account,amount);
  if(move)add(r.toAccount,r.amount);
 }
 // Only use terms present in this file's own review notes. No private names in source.
 const sources=new Map(),family=new Map(),pending=data.reviewRows.filter(r=>r.status==='待审核');
 const pocketName=r=>[r.review?.summary,r.account,r.party].map(s=>String(s||'').match(/小荷包[「(（][?？]*([^」)）]+)[」)）]/)?.[1]).find(Boolean);
 for(const r of pending){
  const summary=r.review?.summary||'',pocket=pocketName(r);
  if(r.review?.stage!=='已答')continue;
  const who=summary.match(/^向(.{1,16}?)借入/)?.[1];
  if(who&&/银行.+卡/.test(r.account))sources.set(r.account,who);
  if(pocket&&/家庭共同/.test(summary))family.set(pocket,'支付宝小荷包（'+pocket+'）');
 }
 for(const r of pending){
  const set=new Set(),pocket=pocketName(r);
  if(family.has(pocket)){
   const a=get(family.get(pocket));a.group='家庭共同';set.add(a);
  }
  if(sources.has(r.account)){
   const a=get(r.account);a.group='借款来源';a.owner=sources.get(r.account);set.add(a);
  }
  if(['余额宝','花呗','支付宝余额','账户余额'].includes(r.account))set.add(get(r.account==='账户余额'?'支付宝余额':r.account));
  else if(all.has(r.account))set.add(all.get(r.account));
  for(const a of set)a.pending.push(r);
 }
 for(const x of data.accountPrefs||[]){
  const a=get(x.name);a.alias=x.alias;
  if(!a.owner)a.group=x.group;
 }
 for(const a of all.values()){
  if(a.base&&a.base.date<=today)a.balance=a.base.amount+a.change;
  a.net=a.income-a.out;
  a.total=a.flow.length;
  a.unposted=!a.posted&&!a.base&&a.pending.length>0;
 }
 const list=[...all.values()].sort((a,b)=>Number(a.unposted)-Number(b.unposted)||b.total-a.total||a.name.localeCompare(b.name,'zh-CN'));
 list.forEach((a,i)=>a.index=i);
 const counted=list.filter(x=>['个人资产','负债'].includes(x.group)&&!x.unposted);
 const measured=counted.filter(x=>x.balance!==null);
 const sum=f=>measured.length?measured.reduce((s,x)=>s+f(x.balance),0):null;
 return {list,counted:counted.length,measured:measured.length,positive:sum(v=>Math.max(0,v)),debt:sum(v=>Math.max(0,-v)),net:sum(v=>v)};
}
let portfolio,editTarget=null;
const accountTitle=a=>a.alias||a.name;
const delta=v=>(!hiddenMoney&&v>0?'+':'')+yuan(v);
const valueText=v=>v===null?'未盘点':yuan(v);
function acctIcon(a){
 const i=GROUPS.indexOf(a.group),color=groupColor[i];
 return `<i class="accIcon" style="background:${color}14;color:${color}">${icon(groupInfo[i],21)}</i>`;
}
function accountPage(){
 portfolio=accountBook(db,span);
 const {list,counted,measured,net,positive,debt}=portfolio;
 const selectedAccount=list.find(x=>x.name===filters.detail);
 if(selectedAccount)return accountStatement(selectedAccount);
 const rows=list.filter(x=>matches(filters.q,x.name,x.alias,x.owner,x.group)&&fmatch('group',x.group)&&(
  !filters.coverage||({open:!x.unposted&&x.balance===null,known:x.balance!==null,import:x.unposted,moved:x.total>0})[filters.coverage]));
 if(filters.order==='balance')rows.sort((a,b)=>(b.balance??-Infinity)-(a.balance??-Infinity));
 if(filters.order==='move')rows.sort((a,b)=>Math.abs(b.net)-Math.abs(a.net));
 const amountLabel=v=>v===null?'—':yuan(v);
 const unknown=list.filter(a=>!a.unposted&&a.balance===null).length;
 const recorded=list.filter(a=>!a.unposted).length;
 const periodLabel=span.length===4?'年度':'本月';
 const row=a=>`<button class="accLine" data-go="acct:${a.index}">
 <span class="accName">${acctIcon(a)}<span><strong>${esc(accountTitle(a))}</strong><small>${esc(a.group)} · ${a.owner?esc(a.owner)+' · ':''}${a.unposted?'仅待审 '+a.pending.length+' 笔':a.total+' 笔流水'}</small></span></span>
 <span class="accValue">${a.unposted?'—':yuan(a.income)}</span><span class="accValue">${a.unposted?'—':yuan(a.out)}</span>
 <span class="accChange ${a.net>0?'positive':''}"><small>净变动 </small>${a.unposted?'—':delta(a.net)}</span>
 <span class="accBal">${a.unposted?tag('未入账'):a.balance===null?tag('未盘点','amber'):yuan(a.balance)}</span></button>`;
 const top=cloud?cloud.accountTop(list):`<div class="accTop">
 <article class="balance accHero"><div class="btxt">${measured===counted&&measured?'个人净资产':'已盘点净资产'} <span>（元）</span></div>
 <div class="big ${net===null?'noBase':''}">${net===null?'待盘点':yuan(net)}</div>
 <div class="pair"><button data-go="acctGroup:个人资产"><span>资产余额</span><strong>${amountLabel(positive)}</strong></button>
 <button data-go="acctGroup:负债"><span>负债余额</span><strong>${amountLabel(debt)}</strong></button></div></article>
 <article class="accStatus"><div class="cardtitle"><h2>账户盘点</h2>${btn('accOpen','查看未盘点','action')}</div>
 <div class="accMeter"><strong>${recorded-unknown} <small>/ ${recorded} 个账户已盘点</small></strong>${tag('仅待审 '+(list.length-recorded)+' 个')}</div>
 <div class="bar"><i style="background:#159782;width:${100*(recorded-unknown)/(recorded||1)}%"></i></div>
 <p class="hint">个人资产与负债已盘点 ${measured}/${counted} 个。家庭、往来、借款来源和待分类账户单列。${mode==='md'?'核对单没有正式流水，请打开完整副本。':'余额截至今天，日期筛选只影响流水。'}</p></article></div>`;
 return `${top}
 <article class="content accList"><div class="states">${['',...GROUPS].map(g=>tab('acctGroup:'+g,(g||'全部账户')+' '+list.filter(a=>!g||a.group===g).length,(filters.group||'')===g)).join('')}</div>
 <div class="filters">${search('搜索账户、别名或卡尾号')}${cloud?pick('order','按笔数排序',[['move','按变动幅度排序']]):pick('coverage','全部状态',[['open','未盘点'],['known','已盘点'],['import','仅待审'],['moved','有流水']])+pick('order','按笔数排序',[['balance','按余额排序'],['move','按变动幅度排序']])}${btn('reset','重置','link')}${btn('accCSV','导出账户','border','file')}</div>
 <div class="accHead"><span>账户 · ${rows.length} 个</span><span>${periodLabel}流入</span><span>${periodLabel}流出</span><span>净变动</span><span>当前余额</span></div>
 ${rows.map(row).join('')||empty(list.length?'没有符合条件的账户':cloud?'记账时填写实际资金账户，保存后会显示在这里。':'暂无账户。打开完整副本，或新建一个账户。')}</article>`;
}

function accountStatement(a){
 const pending=filters.scope==='pending'||(a.unposted&&!filters.scope);
 const desc=a.owner?'借款来源 · '+a.owner+'，不计入个人资产':a.unposted?'只有待审记录，不计入账户流量和资产':a.base?'基准日 '+a.base.date+' 日终 '+yuan(a.base.amount)+'，仅累加之后的入账变动':'尚未设置基准余额，当前余额未知';
 const detail=pending?a.pending.filter(r=>matches(filters.q,r.party,r.product,r.id)):a.flow.filter(({r,value})=>matches(filters.q,r.party,r.memo,r.id,r.account,r.toAccount)&&(!filters.direct||(value>0?'in':'out')===filters.direct));
 const render=arr=>arr.map(item=>{
  const r=pending?item:item.r;
  const other=r.toAccount?(item.value>0?'转自 '+r.account:'转至 '+r.toAccount):r.kind;
  return `<button class="accItem" data-go="${pending?'card:'+esc(primaryKey(r)):'bill:'+esc(r.id)}"><span class="accName">${avatar(r)}<span><strong>${esc(pending?(r.party||r.product):labelBill(r))}</strong>
  <small>${esc(r.date)} · ${esc(pending?'待审核 · '+r.kind:other)} · ${esc(r.source)}</small></span></span><b class="${!pending&&item.value>0?'positive':''}">${pending?yuan(r.amount):delta(item.value)}</b></button>`;
 }).join('')||empty('此范围暂无记录');
 return `<div class="accBack">${btn('accBack','全部账户','link')}<span>/</span>${esc(accountTitle(a))}</div>
 <article class="accSingle"><div class="cardtitle"><div class="accName">${acctIcon(a)}<span><h2>${esc(accountTitle(a))}</h2><small>${esc(a.group)} ${a.alias?' · '+esc(a.name):''}</small></span></div>
 ${live?btn('nav:db','数据管理','border'):btn('accEdit:'+a.index,a.unposted?'设置账户':'编辑账户','border','gear')}</div>
 <div class="accMoney">${[['当前余额',a.unposted?'未入账':valueText(a.balance)],['期间流入',a.unposted?'—':yuan(a.income)],['期间流出',a.unposted?'—':yuan(a.out)],['净变动',a.unposted?'—':delta(a.net)]].map(([k,v])=>`<span>${k}<b>${v}</b></span>`).join('')}</div>
 <p class="hint">${cloud?'仅统计云端流水，账户实际余额尚未盘点。':esc(desc)+'。'+(live?'本机版以正式账本为准。':'')}</p></article>
 <article class="content accList"><div class="states">${tab('acctScope:posted','期间流水 '+a.total,!pending)}${cloud?'':tab('acctScope:pending','待审关联 '+a.pending.length,pending)}</div>
 <div class="filters">${search('搜索交易或流水编号')}${pending?'':pick('direct','全部方向',[['in','流入'],['out','流出']])}${btn('accReset','重置','link')}</div>
 <div class="subbar">${pending?'全部期间的支付宝待审资料仅作线索，优惠、退款和组合付款可能影响实扣。':'按实际收付日期统计。转账和还款在两个账户各显示一次，共用原流水编号。'}</div>
 ${pages(detail,render)}</article>`;
}
function editAccount(a){
 if(live)return;
 editTarget=a;
 const b=a?.base;
 panel(a?'编辑账户':'新增账户',`<div class="fields">
 ${field('账户名称',input('name','required placeholder="如银行名称及卡尾号" '+(a?'readonly':''),a?.name||''),true)}
 ${field('账户分组',select('group',a?.owner?['借款来源']:GROUPS,a?.group||'个人资产','账户分组'))}
 ${field('显示别名',input('alias','placeholder="选填"',a?.alias||''))}
 ${field('基准日',input('date','type="date" max="'+chinaDay()+'"',b?.date||''))}
 ${field('日终余额（元）',input('amount','type="number" step="0.01" placeholder="未盘点留空"',b?(b.amount/100).toFixed(2):''))}
 </div><p class="hint">基准日和余额一同填写或一同留空。欠款填负数，余额为零请填 0。只计算基准日之后的入账变动。${b?'同时清空两项可撤销本副本的盘点。':''}</p>
 <p class="advice">仅调整当前副本，保留原账户名和交易明细。请在「数据管理」中保存。不要填写完整卡号。</p>`,
 btn('close','取消','border')+submit('保存到副本'),'account');
}
function saveAccount(data){
 if(live)throw Error('只能在副本中调整账户');
 const name=editTarget?.name||data.name.trim(),alias=data.alias.trim(),group=editTarget?.owner?'借款来源':data.group;
 if(!validAcct(name)||!GROUPS.includes(group)||alias.length>64)throw Error('请填写账户名称和分组，别名最长 64 字');
 if(/\d{10,}/.test((name+' '+alias).replace(/[\s-]+/g,'')))throw Error('请只保留卡号后四位');
 if(!editTarget&&portfolio.list.some(a=>a.name===name))throw Error('已有同名账户，请打开原账户编辑');
 if(Boolean(data.date)!==Boolean(data.amount))throw Error('请同时填写基准日和日终余额，或同时留空');
 const cents=Math.round(Number(data.amount)*100);
 if(data.date&&(!validDay(data.date)||data.date>chinaDay()||!Number.isSafeInteger(cents)||!/^[-+]?\d+(\.\d{1,2})?$/.test(data.amount)))throw Error('请检查基准日期和余额，金额最多两位小数');
 const prefs=(db.accountPrefs||[]).filter(x=>x.name!==name),bases=(db.accountBases||[]).filter(x=>x.name!==name);
 if(data.date)bases.push({name,date:data.date,amount:cents});
 prefs.push({name,alias,group});
 db.accountBases=bases;db.accountPrefs=prefs;unsaved=true;editTarget=null;
 navigate('wallet',{detail:name});toast('已更新副本账户，未改动正式账本');
}
function accountCSV(){
 if(hiddenMoney)return toast('请先显示金额再导出');
 const fmt=n=>n==null?'':(n/100).toFixed(2);
 exportRows([['账户','别名','分组','期间','流入','流出','净变动','基准日','基准日余额','当前余额','状态'],...portfolio.list.map(a=>[a.name,a.alias,a.group,span,...[a.income,a.out,a.net].map(n=>a.unposted?'':fmt(n)),a.base?.date,fmt(a.base?.amount),fmt(a.balance),a.unposted?'仅待审':a.balance===null?'未盘点':'已盘点'])]);
}
function portfolioAction(k,v){
 if(k==='acct')navigate('wallet',{detail:portfolio.list[+v].name});
 if(k==='accBack')navigate('wallet');
 if(k==='accOpen')navigate('wallet',{coverage:'open'});
 if(k==='acctGroup')navigate('wallet',{group:v});
 if(k==='acctScope')navigate('wallet',{detail:filters.detail,scope:v});
 if(k==='accReset')navigate('wallet',{detail:filters.detail,scope:filters.scope});
 if(k==='accEdit')editAccount(v===undefined?null:portfolio.list[+v]);
 if(k==='accCSV')accountCSV();
}

function chooseBook(){
 return `<article class="cardStart"><h2>打开你的账本</h2><p>选择青账导出的 JSON 副本，查看账户余额、流水和待核对账单。也可以打开 Obsidian 核对单。文件只在当前浏览器读取。</p>
 <div class="actions">${btn('load','打开账本文件','primary','inbox')}<a class="border" href="${LOCAL_URL}" target="_blank" rel="noopener noreferrer">本机版</a></div></article>
 <div class="bookChoices"><button data-go="nav:wallet">${icon('wallet',24)}<b>账户管理</b><small>管理资产、负债、家庭与往来账户。未盘点的余额留空。</small></button>
 <button data-go="blank">${icon('add',24)}<b>新建空白副本</b><small>从空白账本开始，新增账户和流水后导出保存。</small></button>
 <button data-go="demo">${icon('pie',24)}<b>查看示例</b><small>用虚构数据体验账本功能，与自己的数据分开。</small></button></div>`;
}
// Device-only convenience copy. The user's exported file remains the portable source.
let kept=false;
async function deviceBook(op,value){
 if(live)throw Error('本机版直接读取账本');
 const conn=await new Promise((ok,no)=>{
  const req=indexedDB.open('qingzhang-local-copy',1);
  req.onupgradeneeded=()=>req.result.createObjectStore('copies');
  req.onsuccess=()=>ok(req.result);req.onerror=()=>no(req.error);
 });
 try{
  return await new Promise((ok,no)=>{
   const tx=conn.transaction('copies',op==='read'?'readonly':'readwrite'),store=tx.objectStore('copies');
   const req=op==='read'?store.get('current'):op==='keep'?store.put(value,'current'):store.delete('current');
   tx.oncomplete=()=>ok(req.result);tx.onabort=()=>no(tx.error);
  });
 }finally{conn.close()}
}
function deviceSettings(){
 if(live||mode==='demo')return '';
 return `<article><h2>此设备的副本</h2><p>${kept?'此浏览器已保留一份副本，重新打开时会读取上次保留的版本。':'仅在个人设备上使用。保留后，这个浏览器下次打开时会自动读取。'}修改后需重新保存。清除浏览器数据会移除此副本，请另行导出备份。</p>
 <div class="actions">${mode!=='md'&&(mode!=='blank'||db.ledger.length||db.accountPrefs?.length)?btn('keep',kept?'更新设备副本':'保留在此设备','border','wallet'):''}${kept?btn('forget','移除设备副本','link'):''}</div></article>`;
}
async function deviceAction(k){
 if(live||mode==='demo')return;
 if(k==='keep'){
  if(!confirm(kept?'用当前账本替换此浏览器上次保留的副本吗？':'将账本保留在这个浏览器中吗？能使用此浏览器的人也可能看到数据。只在自己的设备上保留。'))return;
  await deviceBook('keep',snapshotObject());kept=true;unsaved=false;mode='snapshot';draw();toast('已保留在此浏览器，未上传');
 }else if(k==='forget'&&kept&&confirm('移除此浏览器保存的副本吗？当前页面仍可导出，不会删除原文件。')){
  await deviceBook('forget');kept=false;draw();toast('已移除设备副本');
 }
}
