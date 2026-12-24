'use strict';

// The portfolio is derived exclusively from booked entries and balance snapshots.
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
const validBaseMinute=t=>typeof t==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t);
// A snapshot includes the whole selected minute. Imported rows may carry seconds.
const movementMinute=t=>typeof t==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(t)?t.slice(0,5):'';
const validAcct=s=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=150;
const acctKey=name=>name.replace(/[（(](\d{4})[）)]$/,'($1)');
const validOwner=({ownerType='',owner='',book=''},books=BOOKS)=>
 ['','本人','他人'].includes(ownerType)&&(book===''||books.includes(book))&&
 (ownerType==='他人'?validAcct(owner)&&owner.length<=64:owner==='');
function validateAccounts(obj,books=BOOKS){
 for(const [key,valid] of [
   ['accountBases',x=>validDay(x.date)&&(!('time' in x)||x.time===''||validBaseMinute(x.time))&&Number.isSafeInteger(x.amount)],
   ['accountPrefs',x=>obj.shareId?x.book===books[0]:GROUPS.includes(x.group)&&typeof x.alias==='string'&&x.alias.length<=64&&validOwner(x,books)&&['','个人','组织'].includes(x.partyKind||'')&&['active','settled'].includes(x.status||'active')]
 ]){
  const items=obj[key]??[], names=new Set();
  if(!Array.isArray(items))throw Error('账户列表格式不正确');
  for(const x of items){
   if(!x||!validAcct(x.name)||!valid(x)||names.has(acctKey(x.name)))throw Error('账户资料无效或重复，请刷新账本');
   names.add(acctKey(x.name));
  }
 }
}
function accountBook(data,period,today=chinaDay(),scope=null){
 const all=new Map();
 function get(name){
  if(!name)return;
  name=acctKey(name);
   if(!all.has(name))all.set(name,{name,alias:'',ownerType:'',owner:'',book:'',group:defaultGroup(name),partyKind:'',status:'active',base:null,flow:[],pending:[],income:0,out:0,change:0,balance:null,missingTime:0,posted:false});
  return all.get(name);
 }
 const configured=new Set();
 for(const x of data.accountPrefs||[]){
  const a=get(x.name);
  configured.add(a.name);
  a.alias=x.alias;a.group=x.group;
  a.ownerType=x.ownerType||'';a.owner=x.owner||'';a.book=x.book||'';a.partyKind=x.partyKind||'';a.status=x.status||'active';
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
   const b=a.base;
   if(!b||r.date>today||r.date<b.date)return;
   if(r.date===b.date){
    if(!b.time)return; // Legacy snapshots are end-of-day.
    const minute=movementMinute(r.time);
    if(!minute){a.missingTime++;return}
    if(minute<=b.time)return;
   }
   a.change+=value;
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
  if(who&&/银行.+卡/.test(r.account))sources.set(acctKey(r.account),who);
  if(pocket&&/家庭共同/.test(summary))family.set(pocket,'支付宝小荷包（'+pocket+'）');
 }
 for(const r of pending){
  const set=new Set(),pocket=pocketName(r);
  if(family.has(pocket)){
   const a=get(family.get(pocket));
   if(!configured.has(a.name))a.group='家庭共同';
   set.add(a);
  }
  const key=acctKey(r.account||'');
  if(sources.has(key)){
   const a=get(key);a.group='借款来源';a.owner=sources.get(key);a.ownerType='他人';a.ownerLocked=true;set.add(a);
  }
  if(['余额宝','花呗','支付宝余额','账户余额'].includes(r.account))set.add(get(r.account==='账户余额'?'支付宝余额':r.account));
  else if(all.has(key))set.add(all.get(key));
  for(const a of set)a.pending.push(r);
 }
 for(const a of all.values()){
  if(a.base&&a.base.date<=today&&!a.missingTime)a.balance=a.base.amount+a.change;
  a.net=a.income-a.out;
  a.total=a.flow.length;
  a.unposted=!a.posted&&!a.base&&a.pending.length>0;
 }
 const list=[...all.values()].sort((a,b)=>Number(a.unposted)-Number(b.unposted)||b.total-a.total||a.name.localeCompare(b.name,'zh-CN'));
 list.forEach((a,i)=>a.index=i);
 // Unassigned accounts stay visible so they can still be assigned to a book.
 const shown=scope instanceof Set&&scope.size?list.filter(a=>scope.has(a.book)||!a.book):list;
 // Preserve the existing group-based totals for legacy accounts until ownership is recorded.
 const counted=shown.filter(x=>x.ownerType!=='他人'&&['个人资产','负债'].includes(x.group)&&!x.unposted);
 const measured=counted.filter(x=>x.balance!==null);
 const sum=f=>measured.length?measured.reduce((s,x)=>s+f(x.balance),0):null;
 return {list,shown,counted:counted.length,measured:measured.length,positive:sum(v=>Math.max(0,v)),debt:sum(v=>Math.max(0,-v)),net:sum(v=>v)};
}
let portfolio,editTarget=null;
const accountTitle=a=>a.alias||a.name;
const accountOwnerLabel=a=>a.ownerType==='他人'?'他人 · '+a.owner:a.ownerType||'归属未设';
const accountActions=()=>`<div class="accActions">${btn('crossNew','账户转账','border','swap')}${btn('loans','借还明细','border')}</div>`;
const delta=v=>(!hiddenMoney&&v>0?'+':'')+yuan(v);
const accountState=a=>a.unposted?'仅待审':a.missingTime?'时间待核':a.balance===null?'未盘点':'已盘点';
function balanceTimeWarning(entry){
 if(entry['时间'])return '';
 const names=[entry['账户'],entry['转出账户'],entry['转入账户']].filter(Boolean).map(acctKey);
 const affected=(db.accountBases||[]).some(b=>b.time&&b.date===entry['日期']&&names.includes(acctKey(b.name)));
 return affected?'<p class="accTimeNote">这笔交易与账户盘点在同一天。请尽量填写实际收付时间（北京时间）。留空仍可记账，但相关账户余额会标记为「时间待核」。</p>':'';
}
function acctIcon(a){
 const i=GROUPS.indexOf(a.group),color=groupColor[i];
 return `<i class="accIcon" style="background:${color}14;color:${color}">${icon(groupInfo[i],21)}</i>`;
}
function accountPage(){
 portfolio=accountBook(db,span,chinaDay(),selectedBooks);
 const allShown=portfolio.shown;
 const settledCount=allShown.filter(a=>a.status==='settled').length;
 const list=filters.acctSettled?allShown:allShown.filter(a=>a.status!=='settled');
 const countedList=list.filter(x=>x.ownerType!=='他人'&&['个人资产','负债'].includes(x.group)&&!x.unposted);
 const measuredList=countedList.filter(x=>x.balance!==null);
 const counted=countedList.length,measured=measuredList.length;
 const sums=f=>measuredList.length?measuredList.reduce((s,x)=>s+f(x.balance),0):null;
 const positive=sums(v=>Math.max(0,v)),debt=sums(v=>Math.max(0,-v)),net=sums(v=>v);
 const selectedAccount=list.find(x=>x.name===filters.detail);
 if(selectedAccount)return accountStatement(selectedAccount);
 const hasOpenLoans=loanRegister(db.ledger).some(({left})=>left>0);
 const owners=uniq(list.map(a=>a.owner)).sort((a,b)=>a.localeCompare(b,'zh-CN'));
 const ownerTabs=[['','全部账户'],['本人','本人'],['他人','他人'],['unset','归属未设']];
 const rows=list.filter(x=>matches(filters.q,x.name,x.alias,x.ownerType,x.owner,x.book,x.group)&&
  fmatch('ownerType',x.ownerType||'unset')&&fmatch('holder',x.owner)&&(selectedBooks.size||fmatch('acctBook',x.book||':unset'))&&fmatch('group',x.group)&&(
  !filters.coverage||({open:!x.unposted&&x.balance===null&&!x.missingTime,check:x.missingTime>0,known:x.balance!==null,import:x.unposted,moved:x.total>0})[filters.coverage]));
 if(filters.order==='balance')rows.sort((a,b)=>(b.balance??-Infinity)-(a.balance??-Infinity));
 if(filters.order==='move')rows.sort((a,b)=>Math.abs(b.net)-Math.abs(a.net));
 portfolio.visible=rows;
 const amountLabel=v=>v===null?'—':yuan(v);
 const unknown=list.filter(a=>!a.unposted&&a.balance===null).length;
 const untimed=list.filter(a=>a.missingTime).length;
 const recorded=list.filter(a=>!a.unposted).length;
 const periodLabel=span.length===4?'年度':'本月';
 const scopeName=selectedBooks.size?(singleBook()||'已选 '+selectedBooks.size+' 本'):'';
 const row=a=>`<button class="accLine" data-go="acct:${a.index}">
  <span class="accName">${acctIcon(a)}<span><strong>${esc(accountTitle(a))}</strong>
  <small class="accOwner">${esc(accountOwnerLabel(a))} · ${esc(a.book||'账本未设')}${a.partyKind?' · '+esc(a.partyKind):''}${a.status==='settled'?' · 已结清':''}</small>
 <small>${esc(a.group)} · ${a.unposted?'仅待审 '+a.pending.length+' 笔':a.total+' 笔流水'}</small></span></span>
 <span class="accValue">${a.unposted?'—':yuan(a.income)}</span><span class="accValue">${a.unposted?'—':yuan(a.out)}</span>
 <span class="accChange ${a.net>0?'positive':''}"><small>净变动 </small>${a.unposted?'—':delta(a.net)}</span>
 <span class="accBal">${a.unposted?tag('未入账'):a.balance===null?tag(accountState(a),'amber'):yuan(a.balance)}</span></button>`;
 return `<div class="accTop">
 <article class="balance accHero"><div class="btxt">${scopeName?esc(scopeName)+' · ':''}${hasOpenLoans?'已盘点账户净额':measured===counted&&measured?'个人净资产':'已盘点净资产'} <span>（元）</span></div>
 <div class="big ${net===null?'noBase':''}">${net===null?(untimed?'时间待核':'待盘点'):yuan(net)}</div>
 ${hasOpenLoans?'<p class="accDebtHint">仅合计账户余额，未结清借还另见「借还明细」。</p>':''}
 <div class="pair"><button data-go="acctGroup:个人资产"><span>资产余额</span><strong>${amountLabel(positive)}</strong></button>
 <button data-go="acctGroup:负债"><span>负债余额</span><strong>${amountLabel(debt)}</strong></button></div></article>
 <article class="accStatus"><div class="cardtitle"><h2>账户盘点</h2>${btn('accOpen','查看未盘点','action')}</div>
 <div class="accMeter"><strong>${recorded-unknown} <small>/ ${recorded} 个账户已盘点</small></strong>${tag('仅待审 '+(list.length-recorded)+' 个')}</div>
 <div class="bar"><i style="background:#159782;width:${100*(recorded-unknown)/(recorded||1)}%"></i></div>
 ${untimed?`<p class="accTimeNote">${untimed} 个账户有基准日流水缺少时间，暂不计入余额合计。可筛选「时间待核」查看。</p>`:''}
 <p class="hint">个人资产与负债已盘点 ${measured}/${counted} 个，合计时排除他人账户。${list.some(a=>!a.ownerType)?'未设归属的旧账户沿用原分组。':''}余额截至今天，日期筛选只影响流水。${scopeName?'当前展示「'+esc(scopeName)+'」及未设账本的账户。':''}</p></article></div>
 <article class="content accList">
 <div class="accToolbar"><div class="states" role="group" aria-label="按账户归属筛选">${ownerTabs.map(([key,label])=>tab('acctOwner:'+key,label+' '+list.filter(a=>!key||(a.ownerType||'unset')===key).length,(filters.ownerType||'')===key)).join('')}</div>
 ${settledCount?btn('acctSettled',(filters.acctSettled?'隐藏':'显示')+'已结清账户 '+settledCount,'link'):''} ${accountActions()}</div>
 <div class="filters">${search('搜索名称、持有人或尾号')}
 ${filters.ownerType==='他人'&&owners.length>1?pick('holder','全部持有人',owners):''}
  ${selectedBooks.size?'':pick('acctBook','全部账本',[...BOOKS,[':unset','账本未设']])}${pick('group','全部分组',GROUPS)}
 ${pick('coverage','全部状态',[['open','未盘点'],['known','已盘点'],['check','时间待核'],['import','仅待审'],['moved','有流水']])}${pick('order','按笔数排序',[['balance','按余额排序'],['move','按变动幅度排序']])}${btn('reset','重置','link')}${btn('accCSV','导出账户','border','file')}</div>
 <div class="accHead"><span>账户 · ${rows.length} 个</span><span>${periodLabel}流入</span><span>${periodLabel}流出</span><span>净变动</span><span>当前余额</span></div>
 ${rows.map(row).join('')||empty(list.length?'没有符合条件的账户':'暂无账户，可以新建账户。')}</article>`;
}

function accountStatement(a){
 const pending=filters.scope==='pending'||(a.unposted&&!filters.scope);
 const b=a.base;
 const desc=a.unposted?'只有待审记录，不计入账户流量和资产':b?
  '基准余额 '+yuan(b.amount)+'，'+b.date+' '+(b.time?b.time+'（北京时间）起算，基准分钟内的收付已包含在余额中':'日终起算，从次日开始累加收付'):
  '尚未设置基准余额，当前余额未知';
 const detail=pending?a.pending.filter(r=>matches(filters.q,r.party,r.product,r.id)):a.flow.filter(({r,value})=>matches(filters.q,r.party,r.memo,r.id,r.account,r.toAccount,r.transferMode,r.transferId,r.peerAccount)&&(!filters.direct||(value>0?'in':'out')===filters.direct));
 const render=arr=>arr.map(item=>{
  const r=pending?item:item.r;
  const peer=r.peerAccount||(r.toAccount&&(item.value>0?r.account:r.toAccount));
  const other=[r.transferMode||r.kind,peer&&(item.value>0?'转自 ':'转至 ')+peer,r.transferId].filter(Boolean).join(' · ');
  return `<button class="accItem" data-go="${pending?'card:'+esc(primaryKey(r)):'bill:'+esc(r.id)}"><span class="accName">${avatar(r)}<span><strong>${esc(pending?(r.party||r.product):labelBill(r))}</strong>
  <small>${esc(r.date)} ${movementMinute(r.time)||(!pending&&b?.time&&r.date===b.date?tag('缺少时间','amber'):'')} · ${esc(pending?'待审核 · '+r.kind:other)} · ${esc(r.source)}</small></span></span><b class="${!pending&&item.value>0?'positive':''}">${pending?yuan(r.amount):delta(item.value)}</b></button>`;
 }).join('')||empty('此范围暂无记录');
 return `<div class="accBack">${btn('accBack','账户列表','link')}<span>/</span>${esc(accountTitle(a))}</div>
 <article class="accSingle"><div class="cardtitle"><div class="accName">${acctIcon(a)}<span><h2>${esc(accountTitle(a))}</h2>
 <small class="accOwner">${esc(accountOwnerLabel(a))} · ${esc(a.book||'账本未设')}</small>
 <small>${esc(a.group)}${a.alias?' · '+esc(a.name):''}</small></span></div>
 ${btn('accEdit:'+a.index,a.unposted?'设置账户':'编辑账户','border','gear')}</div>
 <div class="accMoney">${[['当前余额',a.unposted?'未入账':a.balance===null?accountState(a):yuan(a.balance)],['期间流入',a.unposted?'—':yuan(a.income)],['期间流出',a.unposted?'—':yuan(a.out)],['净变动',a.unposted?'—':delta(a.net)]].map(([k,v])=>`<span>${k}<b>${v}</b></span>`).join('')}</div>
 <p class="hint">${a.ownerType==='他人'?'此账户的余额不计入个人净资产。':''}${esc(desc)}。</p>
 ${a.missingTime?`<p class="accTimeNote">基准日有 ${a.missingTime} 笔流水缺少时间，无法判断收付发生在盘点前还是盘点后。流水照常统计，余额暂不计入合计。可在「编辑账户」中改用当天日终余额或之后的实查余额。</p>`:''}</article>
 <article class="content accList"><div class="states">${tab('acctScope:posted','期间流水 '+a.total,!pending)}${tab('acctScope:pending','待审关联 '+a.pending.length,pending)}</div>
 <div class="filters">${search(pending?'搜索交易或审核编号':'搜索交易、对方账户或编号')}${pending?'':pick('direct','全部方向',[['in','流入'],['out','流出']])}${btn('accReset','重置','link')}</div>
 <div class="subbar">${pending?'全部期间的支付宝待审资料仅作线索，优惠、退款和组合付款可能影响实扣。':'按实际收付日期统计。账户转账在两端各显示一次，可按同一转账编号核对。'}</div>
 ${pages(detail,render)}</article>`;
}
function editAccount(a){
 editTarget=a;
 const b=a?.base,other=a?.ownerType==='他人',locked=a?.ownerLocked;
 const openLoan=a&&loanRegister(db.ledger).some(({row,left})=>left>0&&[row.account,row.toAccount].includes(a.name));
 const owners=uniq(portfolio.list.map(x=>x.owner));
 const ownerTypes=locked||openLoan?[a.ownerType]:['本人','他人'];
 const assignment=(name,label,choices,val)=>
  `<select name="${name}" aria-label="${label}" ${!a||val?'required':''}>${options(val?choices:[['',a?'未设置':'请选择'],...choices],val||'')}</select>`;
 panel(a?'编辑账户':'新增账户',`<div class="fields">
 ${field('账户名称',input('name','required placeholder="如银行名称及卡尾号" '+(a?'readonly':''),a?.name||''),true)}
 ${field('账户归属',assignment('ownerType','账户归属',ownerTypes,a?.ownerType))}
 ${field('所属账本',assignment('book','所属账本',openLoan?[a.book]:BOOKS,a?.book))}
 ${db.books?.some(b=>b.members?.length)?'<p class="hint wide">选择共享账本后，成员能看到该账户名称，可记账成员能用该账户登记收支和退款。账户盘点余额保持私密。</p>':''}
 ${openLoan?'<p class="hint wide">此账户有未结清的借款，结清后可调整归属和所属账本。</p>':''}
 <label class="wide accOwnerField" ${other?'':'hidden'}>持有人
 <input name="owner" maxlength="64" list="accHolders" placeholder="选择已有持有人或输入称呼" value="${esc(a?.owner)}" ${other?'required':'disabled'} ${locked||openLoan?'readonly':''}>
 <datalist id="accHolders">${owners.map(o=>`<option value="${esc(o)}"></option>`).join('')}</datalist>
 <small>${locked?'已核对为借款来源，保留原持有人和分组。':''}他人账户的余额不计入个人净资产。</small></label>
  ${field('账户分组',select('group',locked?['借款来源']:GROUPS,a?.group||'个人资产','账户分组'))}
  ${field('往来对象类型（选填）',select('partyKind',[['','未指定'],'个人','组织'],a?.partyKind||'','往来对象类型'))}
  ${field('往来状态',select('status',[['active','正常'],['settled','已结清（隐藏）']],a?.status||'active','往来状态'))}
  ${field('显示别名',input('alias','placeholder="选填"',a?.alias||''))}
 ${field('基准日',input('date','type="date" max="'+chinaDay()+'"',b?.date||''))}
 ${field('基准时间（选填）',input('time','type="time" step="60" aria-describedby="baseHint"',b?.time||''))}
 ${field('基准余额（元）',input('amount','type="number" step="0.01" placeholder="未盘点留空，欠款填负数"',b?(b.amount/100).toFixed(2):''),true)}
 </div><p class="hint" id="baseHint">基准日和余额一起填写。时间按北京时间填写，从下一分钟开始累加收付。时间留空按日终余额计算，从次日开始累加。${b?'清空日期、时间和余额可取消盘点。':''}</p>
 <p class="advice">保存后同步到云端账本，保留原账户名和交易明细。银行卡只填尾号后四位。</p>`,
 btn('close','取消','border')+submit('保存账户'),'account');
}
function refreshOwnerFields(form){
 const other=form.elements.ownerType.value==='他人';
 const owner=form.elements.owner;
 owner.closest('label').hidden=!other;
 owner.disabled=!other;
 owner.required=other;
}
async function saveAccount(data){
 const locked=editTarget?.ownerLocked;
 const name=acctKey(editTarget?.name||data.name.trim()),alias=data.alias.trim(),group=locked?'借款来源':data.group;
 const ownerType=locked?'他人':data.ownerType||'',book=data.book||'';
 const owner=locked?editTarget.owner:ownerType==='他人'?(data.owner||'').trim():'';
 const partyKind=['','个人','组织'].includes(data.partyKind)?data.partyKind:'';
 const status=['active','settled'].includes(data.status)?data.status:'active';
 if(!ownerType&&(!editTarget||editTarget.ownerType))throw Error('请选择账户归属');
 if(!book&&(!editTarget||editTarget.book))throw Error('请选择所属账本');
 if(!validOwner({ownerType,owner,book})||(ownerType==='他人'&&!/[\p{L}\p{N}]/u.test(owner)))throw Error('请填写持有人姓名或称呼，最长 64 字');
 if(!validAcct(name)||!GROUPS.includes(group)||alias.length>64)throw Error('请填写账户名称和分组，别名最长 64 字');
 if([name,alias,owner].some(s=>/\d{10,}/.test(s.normalize('NFKC').replace(/[\s-]+/g,''))))throw Error('请只保留卡号后四位');
 if(portfolio.list.some(a=>a!==editTarget&&a.name===name))throw Error('已有同名账户，请打开原账户编辑');
 const time=data.time??editTarget?.base?.time??'';
 if(Boolean(data.date)!==Boolean(data.amount)||(!data.date&&time))throw Error('请同时填写基准日和基准余额，或将日期、时间和余额全部留空');
 if(time&&!validBaseMinute(time))throw Error('请用 24 小时制填写基准时间，如 18:45');
 const cents=Math.round(Number(data.amount)*100),now=chinaMinute();
 if(data.date&&(!validDay(data.date)||!Number.isSafeInteger(cents)||!/^[-+]?\d+(\.\d{1,2})?$/.test(data.amount)))throw Error('请检查基准日期和余额，金额最多两位小数');
 if(data.date&&data.date+'T'+time>now)throw Error('基准日期和时间不能晚于当前北京时间');
 if(editTarget?.base&&!data.date&&!confirm('确认清除此账户的基准余额？流水明细将保留。'))return;
 await commitChange('account',{name,alias,group,ownerType,owner,book,partyKind,status,base:data.date?{date:data.date,time,amount:cents}:null});
 editTarget=null;
 navigate('wallet',{detail:name,accountList:filters.accountList});toast('账户已保存到云端');
}
function accountCSV(){
 if(hiddenMoney)return toast('请先显示金额再导出');
 const fmt=n=>n==null?'':(n/100).toFixed(2);
 exportRows([['账户','别名','账户归属','持有人','所属账本','分组','期间','流入','流出','净变动','基准日','基准时间（北京时间）','基准余额','当前余额','状态'],...portfolio.visible.map(a=>[a.name,a.alias,a.ownerType,a.owner,a.book,a.group,span,...[a.income,a.out,a.net].map(n=>a.unposted?'':fmt(n)),a.base?.date,a.base?(a.base.time||'日终'):'',fmt(a.base?.amount),fmt(a.balance),accountState(a)])]);
}
function portfolioAction(k,v){
 if(k==='acct')navigate('wallet',{detail:portfolio.list[+v].name,accountList:filters});
 if(k==='accBack')navigate('wallet',filters.accountList);
 if(k==='accOpen')navigate('wallet',{coverage:'open'});
 if(k==='acctGroup')navigate('wallet',{group:v});
 if(k==='acctOwner'){
  filters.ownerType=v;delete filters.holder;stage();
 }
 if(k==='acctSettled'){filters.acctSettled=!filters.acctSettled;delete filters.detail;stage();}
 if(k==='acctScope'||k==='accReset')navigate('wallet',{detail:filters.detail,scope:k==='acctScope'?v:filters.scope,accountList:filters.accountList});
 if(k==='accEdit')editAccount(v===undefined?null:portfolio.list[+v]);
 if(k==='accCSV')accountCSV();
}
