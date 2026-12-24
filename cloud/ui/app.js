
'use strict';
const $=s=>document.querySelector(s), root=$('#app'), dlg=$('#drawer');
const drawings={
 trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
 copy:'M9 8h11v13H9zM5 16H3V3h11v2',
 books:'M6 3h13v18H6a3 3 0 0 1 0-6h13M3 18V6a3 3 0 0 1 3-3M8 7h6',
  loans:'M3 7h16l-4-4m4 4-4 4M21 17H5l4-4m-4 4 4 4',
  dues:'M4 6h16v12H4zM8 10h8M8 14h5',
 many:'M9 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5M8 10l4 4 9-10',
 person:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 7 0 0 1 16 0',
 household:'M15 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM6 20v-1a6 6 0 0 1 12 0v1M5 6a3 3 0 0 0 0 6m0 2a5 5 0 0 0-3 5M19 6a3 3 0 0 1 0 6m0 2a5 5 0 0 1 3 5',
 categories:'M3 3h7v5H3zM14 10h7v4h-7zM14 17h7v4h-7zM6 8v11h8M6 12h8',
 spark:'M10 3Q11 11 19 12Q11 13 10 21Q9 13 1 12Q9 11 10 3ZM19 2v6m-3-3h6M19 16v5m-2.5-2.5h5',
 office:'M4 21V4l11-2v19M15 8h5v13M2 21h20M8 7h3M8 11h3M8 15h3M9 21v-3',
 edit:'M4 16 17 3l4 4L8 20l-5 1 1-5ZM14 6l4 4',
 home:'M3 4h7v7H3zM14 4h7v5h-7zM3 15h7v6H3zM14 13h7v8h-7z',
 rows:'M5 3h14v18l-3-2-4 2-4-2-3 2ZM9 8h6m-6 4h6',
 pie:'M10 3a9 9 0 1 0 11 11H10z M14 2v8h8a9 9 0 0 0-8-8z',
 wallet:'M20 9V6H5a2 2 0 0 1-.3-4H17v4 M3 4v14a2 2 0 0 0 2 2h15v-5 M21 10h-5a2.5 2.5 0 0 0 0 5h5z M16 12.5h.3',
 check:'M9 5H5v16h14V5h-4 M9 3h6v4H9z M8.5 13l2.4 2.4 4.8-5',
 inbox:'M4 12V5h5l2 2h9v5M3 12h6l1 3h4l1-3h6l-1 8H4z',
 db:'M4 5a8 3 0 1 0 16 0 8 3 0 1 0-16 0M4 5v14a8 3 0 0 0 16 0V5M4 12a8 3 0 0 0 16 0',
 cal:'M4 5h16v16H4zM8 3v4m8-4v4M4 10h16M8 14h.5m3.5 0h.5m3.5 0h.5M8 17h.5m3.5 0h.5',
 add:'M12 5v14M5 12h14',x:'M6 6l12 12M6 18L18 6',eye:'M2 12Q12-3 22 12 12 27 2 12ZM9 12a3 3 0 1 1 6 0 3 3 0 1 1-6 0',
 hide:'M3 3l18 18M8 5.5Q16 2 22 12l-3 4M4 8l-2 4q6 10 15 6 M10 10a3 3 0 0 0 4 4',
 sync:'M21 4v6h-6M3 20v-6h6M4 9a8.5 8.5 0 0 1 16-1l1 2M3 14l1 2a8.5 8.5 0 0 0 16-1',
 find:'M17 17l5 5 M2 10a8 8 0 1 0 16 0 8 8 0 1 0-16 0',
 down:'M6 9l6 6 6-6',menu:'M3 6h18M3 12h18M3 18h18',
 earn:'M17 6 6 17M6 8v9h9',pay:'M7 17 18 6M9 6h9v9',
 file:'M4 20h16v-4M12 3v12m-5-5 5 5 5-5',upload:'M4 20h16v-4M12 15V3m-5 5 5-5 5 5',
 food:'M4 3v6q0 3 3 3t3-3V3M7 3v18M19 21V3q-5 3-5 11h5',
 travel:'M3 16v-4l3-7h12l3 7v6H3zM4 11h16M5 18v2m14-2v2M7 14h1m8 0h1',
 bag:'M5 8h14l2 13H3z M9 10V6a3 3 0 0 1 6 0v4',
 life:'M2 11 12 3l10 8M5 9v12h14V9m-10 12v-7h6v7',
 swap:'M3 7h16l-4-4M21 17H5l4 4',fun:'M3 8l17-4 1 4-17 4m0 0v8h17v-8H4M8 7l3 3m3-4 3 3',
 gift:'M3 9h18v4H3zM5 13v8h14v-8M12 9v12m0-12C-1 9 8-4 12 9c4-13 13 0 0 0',
 bill:'M4 4h16v16H4zM9 8l3 3 3-3m-6 4h6m-6 3h6m-3-4v6',
 gear:'M4 7h16M4 17h16M9 4v6m6 4v6',lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
 info:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 11v5M12 8h.1',
 flag:'M5 21V4q4-3 8 0t7 0v10q-4 3-8 0t-7 0',done:'M4 12l5 5L20 6',
 brief:'M3 7h18v13H3zM9 7V4h6v3M3 12q9 4 18 0M12 12v4',
 layers:'M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',
 tags:'M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L3 13V3h10l7.59 7.59a2 2 0 0 1 0 2.82zM7.5 7.5h.01'
};
function icon(n,size=19){
 return `<svg aria-hidden="true" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${drawings[n]||drawings.rows}"/></svg>`;
}
const btn=(a,t,cls='',sym='')=>`<button data-go="${esc(a)}" class="${cls}">${sym?icon(sym,17):''}${esc(t)}</button>`;
const ib=(a,tip,sym,size=19)=>`<button class="icon" data-go="${esc(a)}" aria-label="${esc(tip)}" title="${esc(tip)}">${icon(sym,size)}</button>`;
const tab=(a,t,on)=>btn(a,t,on?'selected':'');
const opt=(v,t,s)=>`<option value="${esc(v)}" ${v===s?'selected':''}>${esc(t??v)}</option>`;
const options=(arr,v)=>arr.map(o=>Array.isArray(o)?opt(o[0],o[1],v):opt(o,o,v)).join('');
const select=(name,arr,v,label='')=>`<select name="${name}" aria-label="${esc(label||name)}">${options(arr,v)}</select>`;
const tag=(t,k='')=>`<span class="tag ${k}">${esc(t)}</span>`;
const dot=(c)=>`<i class="dot" style="background:${c}"></i>`;
const empty=(t='没有符合条件的记录')=>`<div class="empty">${icon('inbox',33)}${esc(t)}</div>`;
const dateStr=d=>d.length>=10?`${+d.slice(5,7)}月${+d.slice(8,10)}日`:d;
const cleanMemo=m=>(m||'').replace(/\s*〔微信原序号\s*\d+〕/g,'').trim();
const names={home:'账本总览',rows:'收支明细',wallet:'账户管理',loans:'借还明细',dues:'往来',pie:'分类统计',books:'账本管理',categories:'分类管理',tags:'标签管理',brief:'报销管理',intake:'待整理',check:'测试核对',inbox:'导入记录',rules:'导入规则',db:'数据管理'};
const sharedViews=['home','rows','pie','books'];
let view='home',span='',trend='支出',groupBy='category',filters={},pageno=1,showRows=[],activeList=[],pos=0,selected=new Set(),batch=null,reviewFormIds=[];
const palette=['#138c78','#67c7ac','#eeb46a','#758fe0','#ac95da','#a6b9c0'];
let timer;
function toast(s){clearTimeout(timer);$('#toast').textContent=s;$('#toast').classList.add('on');timer=setTimeout(()=>$('#toast').classList.remove('on'),3400)}
function periods(){
 let years=uniq(db.ledger.map(r=>r.date.slice(0,4))).sort().reverse();
 if(!years.length)years=[chinaDay().slice(0,4)];
 return years.flatMap(y=>[[y,y+' 年全年'],...Array.from({length:12},(_,i)=>[y+'-'+String(12-i).padStart(2,'0'),y+' 年 '+(12-i)+' 月'])]);
}
function setDefault(){span=periods()[0][0]}
function navigate(next,params={}){
 if(db.shareId&&!sharedViews.includes(next))return;
 multiSelecting=false;
 rememberBookScope();
 if(next==='intake')params={month:chinaDay().slice(0,7),state:'待处理',...params};
 if(next==='pie'){
  trend=groupBy==='income'?'收入':'支出';
 }
 if(next==='home'&&selectedBooks.size)trend='支出';
 dlg.close();view=next;filters=params;pageno=1;batch=null;selected.clear();document.body.classList.remove('open');draw();window.scrollTo(0,0);
}
function draw(){
 bookPickerOpen=false;
 const cnt=reviewCounts()['待核对']||0;
 const intakePending=(db.imports||[]).filter(r=>r.scope==='live'&&r.status==='待审核').length;
 const nav=v=>`<button data-go="nav:${v}" class="nav ${view===v?'active':''}" ${view===v?'aria-current="page"':''}>${icon(v,20)}<span>${names[v]}</span>${v==='check'&&cnt?`<b>${cnt}</b>`:v==='intake'&&intakePending?`<b>${intakePending}</b>`:''}</button>`;
 const finance=['home','rows','wallet','pie','brief'].includes(view);
 const shared=sharedBook();
 const pages=shared?sharedViews:['home','rows','wallet','loans','dues','pie','categories','tags','brief'];
 root.innerHTML=`<aside>
  <button class="logo" data-go="nav:home"><img src="/logo.svg" width="36" alt="">青账</button>
  <div id="book-scope">${db?bookScopeArea():''}</div>
  <nav>${pages.map(nav).join('')}${shared?'':'<div class="navhead">账单整理</div>'+nav('intake')+nav('inbox')+nav('rules')+(db.reviewRows?.length?nav('check'):'')}</nav>
  <div class="bottom">${shared?'':nav('db')}${QzCloud.identity()}
  <button class="profile" data-go="nav:${shared?'books':'db'}"><span class="avatar">${icon(shared?'household':'wallet',20)}</span><span><strong>${shared?'共享账本':'独立云账本'}</strong><small>云端版本 ${db.revision}</small></span>${icon('gear',17)}</button></div>
 </aside><div class="shade" data-go="menu"></div>
  <main><header class="${view==='wallet'?'accHeader ':''}${finance?'financeHeader':''}"><div class="title"><span class="menu">${ib('menu','菜单','menu',23)}</span><h1>${names[view]}</h1>${finance||['loans','dues'].includes(view)?ib('hide',hiddenMoney?'显示金额':'隐藏金额',hiddenMoney?'hide':'eye'):''}</div>
 ${db.shareId?'':'<button type="button" class="chat-open" data-go="chat" aria-haspopup="dialog" aria-controls="drawer">'+icon('spark',18)+'AI 对话</button>'}
 <div class="tools">${ib('refresh','刷新云端账本','sync')}
 ${finance?`<div class="period">${icon('cal',17)}${select('period',view==='rows'?[['all','全部年份'],...periods()]:periods(),view==='rows'&&filters.allYears?'all':span,'选择统计周期')}</div>`:''}
  ${view==='books'?(!shared&&db.books?btn('bookCreate','新建账本','primary','add'):''):view==='categories'?btn('ctNew','新增一级分类','primary','add'):view==='tags'?btn('tgNew','新增标签','primary','add'):view==='loans'?btn('crossNew','账户转账','primary','swap'):view==='wallet'?btn('accEdit','新增账户','primary','add'):view==='check'?btn('begin','逐笔核对','primary','check'):view==='inbox'?btn('importPick','导入账单','primary','upload'):view==='rules'?btn('irNew','新建规则','primary','add'):view==='db'?btn('snapshot','导出备份','primary','file'):canPost()?btn('new','记一笔','primary','add'):''}</div></header>
 ${shared?sharedBanner(shared):''}
 ${[...db.warnings,db.review.warning].filter(Boolean).map(s=>`<div class="warn">${esc(s)}</div>`).join('')}
 <section id="stage"></section></main>`;
 stage();
}
function stage(){
 const a=view==='rows'&&filters.allYears?db.ledger:db.ledger.filter(r=>r.date.startsWith(span));
  const page=({home:()=>overview(a),wallet:accountPage,loans:()=>loanPage(),dues:duePage,pie:()=>stats(a),rows:()=>ledgerList(a),books:bookManagement,categories:categoryManager,tags:tagManager,brief:()=>advances(a),intake:intakePage,check:queue,inbox:importsPage,rules:irPage,db:dataPage})[view]();
 $('#stage').innerHTML=accountScopeNotice()+page;
}
function overview(rows){
 const a=bookRows(rows);
 const earn=sumRows(a.filter(income),'net'),spent=sumRows(a.filter(cash),'net'),nums=reviewCounts(),full=span.length===4;
 const d=nums['已核对']||0,p=nums['待核对']||0,h=(nums['待查']||0)+(nums['已标记']||0),t=(d+p+h)||1;
 return `<div class="grid">
 ${selectedBooks.size?bookBalance(a,full):`<article class="balance"><div class="btxt">${full?'年度':'本月'}结余 <span>（元）</span></div><div class="big">${yuan(earn-spent)}</div>
 <div class="pair">${[['收入',earn,'earn'],['净支出',spent,'pay']].map(([key,n,ic])=>`<button data-go="kind:${key}"><span><i class="arrow ${ic}">${icon(ic,14)}</i>${key}</span><strong>${yuan(n)}</strong></button>`).join('')}</div></article>`}
 ${db.shareId?sharedOverview(a):db.reviewRows?.length?`<article class="progress"><div class="cardtitle"><h2>${selectedBooks.size?'全部核对进度':'核对进度'}</h2>${btn('nav:check','继续核对','action')}</div>
 <div class="meters">${[['待核对',p,'#eda94f'],['已核对',d,'#159782'],[nums['已标记']?'待查与标记':'待查',h,'#9baec3']].map(([k,n,c])=>`<button data-go="review:${k}"><span>${dot(c)}${k}</span><strong>${n}<small> 笔</small></strong></button>`).join('')}</div>
 <div class="bar" aria-label="核对进度"><i style="background:#eda94f;width:${100*p/t}%"></i><i style="background:#159782;width:${100*d/t}%"></i><i style="background:#9baec3;width:${100*h/t}%"></i></div></article>`:intakeOverviewCard()}
 ${trendPanel(a)}${ring(a,'category')}
 <article class="wide recent"><div class="cardtitle"><h2>最近流水</h2>${btn('nav:rows','查看全部','link')}</div>${ledgerTable(a.slice(0,6))}</article></div>`;
}
function trendPanel(list){
 const month=span.length===7,N=month?new Date(+span.slice(0,4),+span.slice(5),0).getDate():12;
 const vals=Array(N).fill(0);
 list.filter(trend==='支出'?cash:income).forEach(r=>vals[+r.date.slice(month?8:5,month?10:7)-1]+=r.net);
 const max=Math.max(100,...vals)/100/baseTicks(),base=10**Math.floor(Math.log10(max)),step=[1,1.2,1.5,2,2.5,3,4,5,6,8,10].find(q=>q*base>=max)*base*100;
 function baseTicks(){return 4}
 const x=i=>i*500/(N-1),y=v=>176-v/(step*4)*168;
 let line='M0 '+y(vals[0]);
 for(let i=1;i<N;i++){
  const dx=x(1)*.43;
  line+=` C ${x(i-1)+dx} ${y(vals[i-1])} ${x(i)-dx} ${y(vals[i])} ${x(i)} ${y(vals[i])}`;
 }
 const label=i=>(i+1)+(month?'日':'月');
 return `<article class="trend"><div class="cardtitle"><h2>${view==='pie'&&groupBy==='income'?'收入趋势':selectedBooks.size?esc(bookScope())+'趋势':view==='pie'?'净支出趋势':'收支趋势'}</h2>${selectedBooks.size||view==='pie'?'':`<div class="tabs small">${tab('trend:支出','支出',trend==='支出')}${tab('trend:收入','收入',trend==='收入')}</div>`}</div>
 <div class="plot ${trend==='收入'?'incoming':''}">
 ${Array.from({length:5},(_,i)=>`<div class="gridline" style="top:${100*y(i*step)/176}%"><em>${hiddenMoney?'•••':(i*step/100).toLocaleString('zh-CN')}</em></div>`).join('')}
 <svg viewBox="0 0 500 176" preserveAspectRatio="none"><defs><linearGradient id="fill" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".24"/><stop offset="1" stop-color="currentColor" stop-opacity=".015"/></linearGradient></defs><path d="${line} L500 176H0Z" fill="url(#fill)"/><path d="${line}" fill="none" stroke="currentColor" stroke-width="2.8" vector-effect="non-scaling-stroke"/></svg>
 ${vals.map((v,i)=>`<button class="spot" style="left:${100*i/(N-1)}%;top:${y(v)*100/176}%" data-tip="${label(i)} ${trend==='支出'?'净支出':'收入'} ${yuan(v)}" aria-label="${label(i)} ${yuan(v)}" data-go="point:${i+1}"></button>${!month||i%5===0||i===N-1&&i%5>2?`<em class="xlabel" style="left:${100*i/(N-1)}%">${label(i)}</em>`:''}`).join('')}</div></article>`;
}
function ranks(a,key){
 const map=new Map();
 for(const r of a.filter(cash))if(r.net)map.set(r[key],(map.get(r[key])||0)+r.net);
 return [...map].sort((a,b)=>b[1]-a[1]);
}
function ring(a,key){
 const all=ranks(a,key),total=sumRows(a.filter(cash),'net'),small=view==='home';
 const rows=all.length>5?all.slice(0,4).concat([['其余分类',all.slice(4).reduce((n,r)=>n+r[1],0)]]):all;
 let off=0;
 const circles=rows.map(([k,v],i)=>{
  const p=v/total*100,gap=rows.length>1?Math.min(p*.22,.66):0;
  const s=`<circle cx="60" cy="60" r="48" fill="none" stroke="${palette[i]}" stroke-width="16" pathLength="100" stroke-dasharray="${p-gap} ${100-p+gap}" stroke-dashoffset="${-off}" transform="rotate(-90 60 60)"/>`;off+=p;return s;
 }).join('');
 return `<article class="ring"><div class="cardtitle"><h2>支出构成</h2>${small?btn('spendStats','查看详情','link'):''}</div>
 ${!rows.length?empty('所选期间没有净支出'):`<div class="ringbody"><div class="donut"><svg viewBox="0 0 120 120">${circles}</svg><div><strong>${all.length}</strong><span>支出分类</span></div></div>
 <div class="legend">${rows.map(([k,v],i)=>`<button data-go="${k==='其余分类'?'allcats':key==='category'?'ctHome:'+esc(categoryIndex().ordered.find(n=>n.kind==='支出'&&!n.parentId&&n.name===k)?.id||''):'filter:'+key+':'+esc(k)}" title="${esc(k)} ${yuan(v)}"><span>${dot(palette[i])}${esc(k||'未分类')}</span><b>${(v/total*100).toFixed(1)}%</b></button>`).join('')}</div></div>`}</article>`;
}
const IMPORT_SOURCES=['微信导入','支付宝导入','农业银行导入','农业银行信用卡导入','招商银行导入','招商银行信用卡导入'];
function sourceMark(s){
 if(s==='微信导入')return `<span class="brand"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#12b96b"/><path fill="white" d="M5 17l.5-2Q0 7 10 5q5 0 7 4-8 0-7 7l-2-.3Z"/><path fill="white" d="M19 19l-2-1q-6 1-6-4t6-4q6 1 2 7Z"/><path stroke="#12b96b" stroke-width="1.4" d="M7 9h1m4 0h1m1 4h1m2 0h1"/></svg>微信导入</span>`;
 if(s==='支付宝导入')return '<span class="brand"><b class="ali">支</b>支付宝导入</span>';
 return `<span class="brand">${icon('rows',16)}${esc(s||'手动记账')}</span>`;
}
const cicons={'吃':'food','出行':'travel','娱乐':'fun','娱乐文化':'fun','人情往来':'gift','住':'life','日用购物':'bag','转账':'swap','还款':'swap','工作':'brief','收入':'wallet','退款':'sync','金融费用':'bill','报销回款':'brief'};
function avatar(r){
 const k=r.kind==='支出'?r.category:r.kind,code=Object.hasOwn(cicons,k)?cicons[k]:'wallet';
 return `<i class="ava ${code}">${icon(code,18)}</i>`;
}
const labelBill=r=>r.party||cleanMemo(r.memo)||catLeaf(r);
const badgeStatus=t=>tag(t,['已核对','已入账'].includes(t)?'green':['待查','待核对','待审核'].includes(t)?'amber':t==='已标记'?'rose':'');
const signed=r=>`${hiddenMoney?'':r.kind==='支出'?'−':(['收入','退款','报销回款'].includes(r.kind)?'+':'')}${yuan(r.amount)}`;
function table(header,body,cls=''){
 return body?`<div class="tablewrap"><table class="${cls}"><thead><tr>${header.map(n=>`<th>${esc(n)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`:empty();
}
function ledgerTable(rows){
 const selecting=view==='rows'&&filters.selection;
 return table(['交易对象 / 事项','分类','来源','账户','交易时间','金额（元）'],rows.map(r=>
 `<tr data-go="bill:${esc(r.id)}" tabindex="0">
 <td><div class="subject">${selecting?(isClassifiable(r)?`<input type="checkbox" name="ctSelect" value="${esc(r.id)}" aria-label="选择 ${esc(labelBill(r))}" ${selected.has(r.id)?'checked':''}>`:''):avatar(r)}<div><strong>${esc(labelBill(r))}</strong><small>${esc([r.transferMode==='收支'?'转账 · '+r.kind:'',bookLabel(r),pathText(r)||r.kind,dateStr(r.date)].filter(Boolean).join(' · '))}</small>${rowTagsHtml(r)}</div></div></td>
 <td title="${esc(pathText(r))}">${tag(catLeaf(r))}${bookLabel(r)?`<small class="bk-ledger">${esc(bookLabel(r))}</small>`:''}</td><td>${sourceMark(r.source)}</td><td class="truncate">${esc(r.account||'—')}</td>
 <td class="muted">${esc(r.date)} <span class="clock">${esc(r.time.slice(0,5))}</span></td>
 <td class="num ${['收入','退款','报销回款'].includes(r.kind)?'positive':''}">${signed(r)}</td></tr>`).join(''),'bills');
}
function search(placeholder){
 return `<label class="search">${icon('find',17)}<input type="search" name="q" placeholder="${placeholder}" value="${esc(filters.q)}" aria-label="${placeholder}"></label>`;
}
function pick(n,label,arr){
 return select(n,[['',label],...arr],filters[n]||'',label);
}
const fmatch=(k,v)=>!filters[k]||v===filters[k];
function pages(rows,render,cls=''){
 const per=15, count=Math.max(1,Math.ceil(rows.length/per));pageno=Math.min(count,Math.max(1,pageno));
 showRows=rows;
 return render(rows.slice((pageno-1)*per,pageno*per))+`<div class="pager ${cls}"><span>共 ${rows.length} 笔</span><div>${btn('page:-1','上一页','page '+(pageno===1?'dim':''))}<b>${pageno} / ${count}</b>${btn('page:1','下一页','page '+(pageno===count?'dim':''))}</div></div>`;
}
function ledgerList(rows){
 const a=bookRows(rows);
 const kinds=db.shareId?['收入','支出','净支出','退款']:selectedBooks.size?
  ['收入','支出','净支出','退款','转账','还款']:
  ['收入','支出','净支出','转账','还款','公司垫付','报销回款','退款'];
 if(filters.kind&&!kinds.includes(filters.kind))kinds.push(filters.kind);
 let list=a.filter(r=>(!filters.account||[r.account,r.toAccount].includes(filters.account))&&matches(filters.q,r.party,r.id,r.memo,r.category,r.sub,r.amount/100,r.account,r.project,r.toAccount,r.transferId,r.peerAccount,r.fromOwner,r.toOwner,r.transferMode,claimCompany(r),pathText(r),bookLabel(r),rowTagSearch(r))&&(!filters.bearer||bearerKind(r)===filters.bearer)&&fmatch('movement',r.transferMode)&&categoryFilter(r)&&tagFilter(r)&&['source','category','date'].every(k=>fmatch(k,r[k]))&&(filters.kind==='净支出'?cash(r)&&r.net>0:filters.kind==='公司垫付'?advantages(r):fmatch('kind',r.kind)));
 return `<article class="content"><div class="filters">${search('搜索商户、备注、标签、金额')}${pick('account','全部账户',uniq(db.ledger.flatMap(r=>[r.account,r.toAccount])))}${pick('kind','全部类型',kinds)}${pick('bearer','全部承担方',['本人','家庭','公司'])}${pick('source','全部来源',['手动记账',...IMPORT_SOURCES])}${pick('categoryId','全部分类',categoryChoices(''))}${pick('tagId','全部标签',tagChoices())}${!db.shareId&&db.ledger.some(r=>r.transferMode)?pick('movement','全部转账性质',transferModes):''}${btn('reset','重置','link')}${db.shareId?'':btn('export','导出','border','file')}</div>
 <div class="subbar">${filters.date?esc(filters.date)+'　':''}${selectedBooks.size?esc(singleBook()||'合并 '+selectedBooks.size+' 本')+'　':''}${filters.tagId?tag('标签：'+(tagNode(filters.tagId)?.path||'已删除'),'green')+'　':''}${'收入 '+yuan(sumRows(list.filter(income),'net'))}　 净支出 ${yuan(sumRows(list.filter(cash),'net'))}　<span>已扣除原单退款，不含公司垫付</span></div>
 ${db.shareId?'':assignmentTools(list)}${pages(list,ledgerTable)}</article>`;
}
function advantages(r){
 return r.purpose==='公司代报销'&&r.kind==='支出';
}
const editableReview=r=>!db.review.warning&&reviewModel.eligible(r);
function reviewTable(arr){
 const check=view==='check',header=['','交易对象 / 事项','分组','原表行','核对状态','原单金额'];
 if(check)header.push('操作');
 return table(header,arr.map(r=>{
  const key=esc(primaryKey(r)),can=check&&editableReview(r);
  const edit=`<button class="rq-open" data-go="editReview:${key}" aria-label="编辑 ${+r.id} 号核对意见">${icon('edit',15)}编辑</button>`;
  return `<tr tabindex="0" data-go="card:${key}"><td class="tick">${can?`<input type="checkbox" name="row" aria-label="选择 ${+r.id} 号" value="${+r.id}" ${selected.has(r.id)?'checked':''}>`:''}</td>
  <td><div class="subject"><div><strong>${esc(r.party||r.product||r.kind)}</strong><small>${esc(r.date)} · ${esc(r.product||r.account||r.source)}</small></div></div></td>
  <td class="truncate">${esc(pathText(r.review?.edit)||r.review?.edit?.company||r.review?.topic||r.source)}</td><td class="muted">${esc(r.batch)} · ${+r.row}</td><td>${badgeStatus(reviewState(r))}</td>
  <td class="num">${signed(r)}</td>${check?`<td>${can?edit:btn('card:'+primaryKey(r),'查看','link')}</td>`:''}</tr>`;
 }).join(''),check?'review-table rq-list':'review-table');
}
function queue(){
 const counts=reviewCounts(),state=filters.state??'待核对';counts['待查与标记']=(counts['已标记']||0)+(counts['待查']||0);
 const pool=db.reviewRows.filter(r=>!state||reviewState(r)===state||(state==='待查与标记'&&['已标记','待查'].includes(reviewState(r))));
 const groupOpts=uniq(pool.map(r=>r.review.group)).sort().map(g=>[g,g+' '+pool.find(r=>r.review.group===g).review.topic]);
 const cfg=new Map();pool.forEach(r=>{if(r.party)cfg.set(r.party,(cfg.get(r.party)||0)+1)});
 const parties=[...cfg].sort((a,b)=>b[1]-a[1]).map(([k,n])=>[k,k+' ('+n+')']);
 if(filters.group&&!groupOpts.some(([v])=>v===filters.group))groupOpts.push([filters.group,filters.group]);
 if(filters.party&&!parties.some(([v])=>v===filters.party))parties.push([filters.party,filters.party]);
 let rows=pool.filter(r=>fmatch('group',r.review.group)&&fmatch('party',r.party)&&matches(filters.q,r.id,r.date,r.party,r.product,r.amount/100,r.review.topic,r.review.advice,r.review.summary,r.review.edit?.note,r.review.edit?.company,bookOf(r.review.edit),pathText(r.review.edit)));
 if(filters.sort==='money')rows.sort((a,b)=>b.amount-a.amount);
 if(filters.sort==='group')rows.sort((a,b)=>(a.review.group||'其他初判').localeCompare(b.review.group||'其他初判'));
 return `<article class="content"><div class="cardtitle"><h2>支付宝核对单</h2>${tag('云端核对 · 未定稿','green')}</div>
 <div class="states">${['待核对',...(state==='待查与标记'?['待查与标记']:[]), '待查','已标记','已核对','已有草稿','其他初判','已排除',''].map(k=>tab('state:'+k,(k||'全部')+' '+(k?(counts[k]||0):db.reviewRows.length),state===k)).join('')}</div>
 <div class="filters">${search('搜索对方、日期、编号、商品')}${pick('group','全部分组',groupOpts)}${pick('party','交易对方',parties)}${pick('sort','最新优先',[['money','金额从大到小'],['group','按疑点分组']])}${btn('state:'+state,'重置','link')}</div>
 <div class="subbar selectline"><span>已选 ${selected.size} 笔</span>${btn('sel','选中筛选结果','link')}${selected.size?btn('clear','清空','link')+btn('batchReview','批量核对','action'):''}<span class="push">核对意见不会直接入账</span></div>
 ${pages(rows,reviewTable)}</article>`;
}
function importsPage(){
 if(batch){
  let rows=batch.ids.map(n=>db.catalog.get(batch.scope+'-'+n)).filter(Boolean);
  const all=rows.filter(r=>matches(filters.q,r.party,r.id,r.product,r.amount/100,r.review?.topic)&&fmatch('status',r.status));
  return `<article class="content"><div class="cardtitle"><h2>${esc(batch.id)} · ${esc(batch.source)}</h2>${btn('back','批次列表','link')}</div>
   <div class="filters">${search('搜索对方、编号或商品')}${pick('status','全部状态',['待审核','已排除','已入账'])}${btn('begin','逐笔查看','action')}</div>
   <div class="subbar">${batch.scope==='test'?'测试库':'正式导入库'}　读取 ${+batch.total}　新增 ${+batch.added}　重复 ${batch.total-batch.added}　<span>重复流水沿用首次审核编号</span></div>
   ${pages(all,reviewTable)}<input type="file" id="importFile" accept=".xlsx,.xlsm,.csv" hidden></article>`;
 }
 let arr=db.batches.filter(b=>fmatch('scope',b.scope)&&fmatch('source',b.source)&&matches(filters.q,b.id,b.date,b.source));
 return `<article class="content">
 <div class="filters">${search('搜索批次或日期')}${pick('scope','全部导入库',[['live','正式导入库'],['test','测试库']])}${pick('source','全部来源',IMPORT_SOURCES)}${btn('reset','重置','link')}</div>
 <div class="subbar">${arr.length} 个批次 · 点开查看批次明细，重复记录不会再次新增</div>
  <div class="subbar"><span>网页支持微信支付 .xlsx 和支付宝 .csv 账单；农行、招行银行账单 PDF 请通过对话端导入。选择文件预览确认后保存为待审核记录，不会直接入账。</span></div>
 ${table(['导入批次','来源','目标库','导入时间','读取','重复','新增'],arr.map(b=>`<tr tabindex="0" data-go="batch:${db.batches.indexOf(b)}"><td><div class="subject"><div><strong>${esc(b.id)}</strong><small>${esc(b.source)} · ${b.scope==='test'?'测试库':'正式导入库'} · ${+b.total} 笔</small></div></div></td><td>${sourceMark(b.source)}</td><td>${tag(b.scope==='test'?'测试库':'正式导入库',b.scope==='test'?'amber':'green')}</td><td>${esc(b.date||'—')}</td><td>${+b.total}</td><td>${b.total-b.added}</td><td class="num">+${+b.added}</td></tr>`).join(''),'batchtable')}<input type="file" id="importFile" accept=".xlsx,.xlsm,.csv" hidden></article>`;
}
function dataPage(){
 const intakePending=(db.imports||[]).filter(r=>r.scope==='live'&&r.status==='待审核').length;
 return `<div class="datawide"><article><div class="cardtitle"><h2>独立云账本</h2>${tag('云端版本 '+db.revision,'green')}</div>
 ${db.accountEmail?`<p class="qz-address">当前账号　${esc(db.accountEmail)}</p>`:''}
 <p>确认记账、保存账户和提交核对意见时自动同步到当前账号。其他设备登录同一账号后，点击刷新查看最新进度。云端与本机账本分开。</p>
 <div class="dataCounts"><div>已入账流水<b>${db.ledger.length} 笔</b></div><div>导入批次<b>${db.batches.length} 个</b></div>${db.reviewRows.length?`<div>旧测试核对单<b>${db.reviewRows.length} 笔</b></div>`:`<div>待审核导入<b>${intakePending} 条</b></div>`}</div>
 <div class="actions">${btn('nav:intake','去待整理','primary','check')}${db.reviewRows.length?btn('nav:check','旧测试核对','border','check'):''}${btn('nav:inbox','查看导入记录','border','inbox')}${btn('refresh','刷新数据','border','sync')}${btn('logout','退出登录','link')}</div></article>
 <article><div class="cardtitle"><h2>ChatGPT 连接</h2><a href="/plugin.html" class="action">管理连接</a></div><p>查看青账的 MCP 地址和连接步骤，检查已授权的权限或撤销连接。</p></article>
 <article><h2>账本备份</h2><p>点击右上方「导出备份」可将当前版本的账户、流水、导入明细、导入规则、批次和核对意见下载为 JSON 文件。文件包含私人财务信息，请妥善保管。</p></article>
 <article><h2>统计口径</h2><p>收支统计只含正式流水。净支出已扣除原消费的关联退款。记为收支的转账分别计入转出账本支出和转入账本收入。借款、还款和内部转账不计收支。公司垫付及报销回款单独跟踪，账本结余不代表银行卡余额。</p><p>审核编号只在各自导入库内有效。键盘按 Ctrl + ↓ 查看下一笔，按 Esc 关闭详情。</p></article></div>`;
}


function panel(title,body,footer='',form=''){
 dlg.innerHTML=`<form id="panel" data-purpose="${form}"><div class="dtop"><h2>${esc(title)}</h2>${ib('close','关闭','x',21)}</div><div class="dbody">${body}<div class="error" role="alert"></div></div>${footer?`<div class="dfoot">${footer}</div>`:''}</form>`;
 dlg.querySelectorAll('button[data-go]').forEach(b=>b.type='button');
 if(!dlg.open)dlg.showModal();
 dlg.querySelector('.dbody').scrollTop=0;
}
const field=(k,t,wide=false)=>`<label class="${wide?'wide':''}">${esc(k)}${t}</label>`;
const input=(key,attr='',v='')=>`<input name="${key}" maxlength="150" value="${esc(v)}" ${attr}>`;
const submit=t=>`<button type="submit" class="primary">${esc(t)}</button>`;
const detailLines=items=>`<dl>${items.filter(([_,v])=>v!==''&&v!=null).map(([k,v])=>`<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
function bill(id){
 const r=db.bank.get(id);
 if(!r)return toast('未找到该笔正式流水');
 const related=db.ledger.filter(z=>z.id!==id&&(z.original===id||z.id===r.original||
  (r.transferId&&r.transferId===z.transferId)||z.loanId===id||z.id===r.loanId));
 const loan=r.transferMode==='借款'?loanRegister(db.ledger).find(l=>l.row.id===id):null;
 const open=advantages(r)&&r.outstanding>0;
 panel('流水详情',`<div class="dhero">${avatar(r)}<h3>${esc(labelBill(r))}</h3><strong>${signed(r)}</strong>${sourceMark(r.source)}</div>`+billTagArea(r)+detailLines([['类型',r.kind],...(r.transferId?transferDetail(r):[]),...(loan?[['已还本金',yuan(loan.repaid)],['未还本金',yuan(loan.left)],['状态',loan.left?'未结清':'已结清']]:[]),['交易时间',r.date+' '+r.time],['承担方',expenseBearer(r)],['分类',pathText(r)],['所属账本',bookLabel(r)],['报销公司',claimCompany(r)],['项目',r.project],...(r.transferId?[]:[[r.toAccount?'转出账户':'资金账户',r.account],['转入账户',r.toAccount]]),['备注',cleanMemo(r.memo)],['流水编号',r.id],['退款后净额',r.kind==='支出'&&!r.transferId?yuan(r.net):''],['尚待报销',advantages(r)?yuan(r.outstanding):'']])+
 (!db.shareId&&r.kind==='支出'&&!r.transferId&&rowBook(r)?btn('moveBook:'+r.id,'移动账本','soft'):'')+(!db.shareId&&isClassifiable(r)?btn('ctAssign:'+r.id,'更改分类','action','categories'):'')+(related.length?`<h3>关联流水</h3>${related.map(v=>btn('bill:'+v.id,`${v.date} · ${v.transferMode==='借款'?'借款':v.kind}　${yuan(v.amount)}`,'related')).join('')}`:''), (!db.shareId&&advantages(r)?btn('claimEdit:'+id,r.company?'修改公司':'设置公司','soft'):'')+(!db.shareId&&loan?.left?btn('loanPay:'+r.id,'登记还款','primary'):'')+(canPost()&&r.kind==='支出'&&!r.transferMode&&!r.transferId&&r.net>0&&(!advantages(r)||open)?btn('credit:'+id,'登记退款','border'):'')+(!db.shareId&&open?btn('repay:'+id,'登记报销回款','primary'):'')+btn('close','关闭','soft'));
}
function startCards(key){
 activeList=showRows.slice();
 pos=key?activeList.findIndex(r=>primaryKey(r)===key):0;
 if(pos<0||!activeList.length)return toast('当前筛选没有记录');
 card();
}
function reviewDetails(r){
 const n=r.review;
 let section=detailLines([['交易时间',[r.date,r.time].filter(Boolean).join(' ')],['交易对象',r.party],['商品说明',r.product],['交易状态',r.state],['收付款方式',r.account||'原表未列'],['来源',r.source+' · '+(r.scope==='test'?'测试库':'正式导入库')],['审核编号',`${r.id} 号 · ${r.batch} · 原表 ${r.row} 行`],['入账状态',r.status],['疑点分组',n?.topic],['分类意见',n?.summary||r.suggestion],['所属账本',bookOf(n?.edit)],['收支分类',pathText(n?.edit)],['报销公司',n?.edit?.company]]);
 if(n?.advice)section+=`<div class="advice"><b>复核建议</b><p>${esc(n.advice)}</p></div>`;
 if(r.issues?.length)section+=`<details><summary>原始疑点 · ${r.issues.length} 项</summary>${r.issues.map(z=>`<p>${esc(z)}</p>`).join('')}</details>`;
 if(r.links?.length)section+=`<p>关联流水 ${r.links.map(id=>btn('related:'+r.scope+'-'+id,id+' 号','link')).join(' ')}</p>`;
 if(r.scope==='live'&&r.posted?.length)section+=r.posted.map(id=>btn('bill:'+id,'查看已入账流水 '+id,'related')).join('');
 return section;
}
function card(){
 const r=activeList[pos];
 if(editableReview(r))return singleReview(r);
 const section=`<div class="dhero"><span>${esc(r.kind)} · ${esc(r.state)}</span><strong>${yuan(r.amount)}</strong><h3>${esc(r.party||r.product||r.source)}</h3>${badgeStatus(reviewState(r))}</div>`+reviewDetails(r);
 const prev=pos>0?btn('prev','上一笔','soft'):'',next=pos<activeList.length-1?btn('next','下一笔','border'):'';
 panel(`账单核对　${pos+1} / ${activeList.length}`,section,prev+next||btn('close','关闭','soft'),'card');
}
function reviewOptions(name,legend,options,value){
 return `<fieldset class="rq-options"><legend>${legend}</legend><div>${options.map(([v,label,symbol])=>
  `<label><input type="radio" name="${name}" value="${esc(v)}" ${value===v?'checked':''}><span>${symbol?icon(symbol,16):''}${esc(label)}</span></label>`
 ).join('')}</div></fieldset>`;
}
function singleReview(r){
 const n=r.review,edit=n.edit,hasNext=pos+1<activeList.length;
 const purpose=edit?.purpose==='公司代报销'?edit.purpose:bookOf(edit);
 const kind=isClassifiable(r)?r.kind:'';
 // Keep an existing legacy override visible until the user explicitly changes it.
 const direction=edit?.categoryId&&categoryNode(edit.categoryId)?.kind!==kind?'':kind;
 const status=reviewOptions('status','核对状态',[['已核对','已核对','done'],['待查','待查','find'],['已标记','已标记','flag']],edit?.status);
 const bookOptions=[['','不指定'],...BOOKS.map(b=>[b,b]),...(kind==='收入'?[]:[['公司代报销','公司代报销']])];
 const books=kind?reviewOptions('purpose','所属账本',bookOptions,purpose):reviewOptions('purpose','所属账本',[['','不指定'],...BOOKS.map(b=>[b,b]),['公司代报销','公司代报销']],purpose);
 const title=r.party||r.product||r.source;
 const info=[r.date,r.time?.slice(0,5),r.account].filter(Boolean).join(' · ');
 const product=r.product&&r.product!==title?r.product:'';
 const body=`<section class="rq-transaction">
   <div class="rq-line"><h3>${esc(title)}</h3><strong>${signed(r)}</strong></div>
   ${product?`<p>${esc(product)}</p>`:''}
   <p>${esc(info)}</p>
   <div class="rq-line"><small>${esc(r.kind)} · ${+r.id} 号 · 测试库</small>${badgeStatus(reviewState(r))}</div>
  </section>
  <details class="rq-source"><summary>${icon('file',16)}<span>原单与复核建议</span><small>${esc(n.topic||'')}</small>${icon('down',15)}</summary>${reviewDetails(r)}</details>
  <div class="fields rq-fields">
   ${status}${books}
   ${companyField('company',edit?.company||'',purpose==='公司代报销',false)}
   ${categoryPicker('categoryId',direction,edit?.categoryId,edit?.category,false,true)}
   ${field('说明（选填）',`<textarea name="note" rows="2" maxlength="500" placeholder="补充用途、项目或待查事项">${esc(edit?.note||'')}</textarea>`,true)}
  </div>
  <div class="rq-extras">${btn('aiStart','AI 批量处理','ai-start','spark')}${edit?btn('clearReview','清除本笔意见','link'):''}</div>`;
 const next=hasNext?btn('saveNext','保存并继续','soft'):'';
 const footer=`<small>仅保存意见，未入账</small>${next}${submit('保存本笔')}`;
 panel('单笔核对',body,footer,'review');
 const form=$('#panel');
 form.dataset.key=primaryKey(r);
 if(activeList.length>1){
  form.querySelector('.dtop h2').insertAdjacentHTML('afterend',`<div class="rq-nav">
   <button type="button" data-go="prev" aria-label="上一笔" title="上一笔" ${pos?'':'disabled'}>${icon('down',17)}</button>
   <span>${pos+1} / ${activeList.length}</span>
   <button type="button" data-go="next" aria-label="下一笔" title="下一笔" ${hasNext?'':'disabled'}>${icon('down',17)}</button></div>`);
 }
 form.querySelector('[type=submit]').title='保存本笔（Ctrl / ⌘ + Enter）';
 form.querySelector('.dtop h2').tabIndex=-1;
 form.querySelector('.dtop h2').focus({preventScroll:true});
}
function batchOpinionForm(ids){
 reviewFormIds=ids.slice();
 const kinds=uniq(ids.map(id=>db.catalog.get('test-'+id)?.kind).filter(k=>k==='收入'||k==='支出'));
 return `<h3 class="edithead">核对意见</h3><div class="fields">${field('核对状态',select('status',[['','请选择'],'已核对','待查','已标记'],'','核对状态'))}
 ${bookField('purpose',null,true)}
 ${companyField('company','',false,false)}
 ${categoryPicker('categoryId',kinds.length===1?kinds[0]:'')}
 ${field('说明',`<textarea rows="3" name="note" maxlength="500" placeholder="记录用途、项目或要查证的细节"></textarea>`,true)}</div>
 <p class="hint">保存至云端核对单，保留对话原文。核对意见不会直接入账。</p>`;
}
function batchReview(){
 const arr=[...selected],prior=arr.filter(id=>db.review.notes[id].edit).length;
 if(!arr.length)return toast('请先选择账单');
 panel('批量核对',`<p>向选中的 <b>${arr.length}</b> 笔记录填写同一条意见。</p>
 <details><summary>查看所选账单</summary>${arr.map(id=>{const r=db.catalog.get('test-'+id);return `<p>${esc(r.date)} · ${esc(id)} 号 · ${esc(r.party||r.product)} · ${yuan(r.amount)}</p>`}).join('')}</details>
 ${prior?`<div class="warn">将替换 ${prior} 笔已有核对意见。原对话答复保留。</div>`:''}`+batchOpinionForm(arr),btn('close','取消','border')+submit('保存 '+arr.length+' 笔意见'),'bulk');
}
function manual(kind='支出',id='',snap={}){
 if(!canPost()||(db.shareId&&!['支出','收入','退款'].includes(kind)))return;
 if(snap['转账性质']||kind==='账户转账')return transferForm(snap);
 const move=['转账','还款'].includes(kind),spend=kind==='支出',original=db.bank.get(id);
 const shared=sharedBook();
 if(shared&&!db.accountPrefs?.length){
  panel('还没有可用账户','<p class="hint">请联系账本所有者，在「账户管理」中把实际收付账户的所属账本设为「'+esc(shared.name)+'」。设置后刷新页面即可记账。</p>',btn('close','知道了','soft'));
  return;
 }
 const account=(name,label)=>field(label,shared?
  select(name,[['','请选择实际账户'],...db.accountPrefs.map(x=>x.name)],snap[name]||'',label):
  input(name,'required list="accounts" placeholder="请输入实际账户"',snap[name]||''),true);
 const book=snap['账本']||snap['支出用途'];
 const types=shared?['支出','收入']:['支出','收入',['账户转账','账户转账 · 收支或借还'],['转账','普通互转（未设归属）'],['还款','信用卡等还款']];
 const assignment=shared?`<div class="wide advice">共享账本 · ${esc(shared.name)}<input type="hidden" name="账本" value="${esc(shared.name)}"></div>`:
  spend?bookField('支出用途',{book,purpose:snap['支出用途']}):
  db.books?field('所属账本（选填）',select('账本',[['','不指定'],...BOOKS],book,'所属账本'),true):'';
 panel(original?'登记'+kind:'记一笔',
 `<div class="fields">${original?`<div class="wide advice">原单 ${esc(labelBill(original))} · ${yuan(original.amount)}${advantages(original)?'<br>报销公司　'+esc(claimCompany(original)):''}<input type="hidden" name="类型" value="${kind}"><input type="hidden" name="原单" value="${esc(id)}"></div>`:field('类型',select('类型',types,kind,'类型'),true)}
 ${field('金额（元）',input('金额','type="number" inputmode="decimal" step="0.01" min="0.01" required placeholder="0.00"',snap['金额']||''),true)}
 ${field('日期',input('日期',`type="date" required max="${chinaDay()}"`,snap['日期']||chinaDay()))}
 ${field('时间',input('时间','type="time"',snap['时间']||''))}
 ${move||original?'':assignment}
 ${spend&&!shared?companyField('报销公司',snap['报销公司']||'',snap['支出用途']==='公司代报销'):''}
 ${move||original?'':categoryPicker('分类编号',kind,snap['分类编号'])}
 ${move?account('转出账户','转出账户')+account('转入账户','转入账户'):account('账户',spend?'扣款账户':'到账账户')}
 ${shared?'':`<datalist id="accounts">${options(uniq(db.ledger.flatMap(r=>[r.account,r.toAccount]).concat((db.accountPrefs||[]).filter(x=>x.group!=='借款来源').map(x=>x.name),(db.accountBases||[]).map(x=>x.name),['支付宝余额','微信零钱','余额宝','现金'])))}</datalist>`}
 ${!move&&!original?field('商户 / 交易对方',input('商户','placeholder="选填"',snap['商户']))+field('项目',input('项目','placeholder="选填"',snap['项目'])):''}
 ${field('事项说明',input('备注','required placeholder="例如午餐、差旅垫付"',snap['备注']),true)}</div>
 <p class="hint">${move?'跨账本或涉及他人的借还，请在类型中选择「账户转账 · 收支或借还」。':''}确认提交后记入云端正式账本，来源为手动记账。银行卡只填尾号后四位。</p>`,btn('close','取消','border')+submit('预览账单'),'manual');
}

let pendingAction=null,pendingImport=null;
async function importBillFile(file){
 if(busy||!file)return;
 busy=true;pendingImport=null;
 try{
  const parsed=await QzBillImport.parseFile(file.name,await file.arrayBuffer());
  pendingImport={name:file.name,...parsed};
  const s=parsed.summary,lines=[['日期范围',s.minDate===s.maxDate?s.minDate:s.minDate+' 至 '+s.maxDate]];
  for(const k of ['收入','支出','不计收支'])if(s.kinds[k])lines.push([k,`${s.kinds[k]} 笔 · ¥${money(s.amounts[k])}`]);
  lines.push(['文件内标记疑点',`${s.withIssues} 笔`]);
  panel('确认导入账单',`<div class="dhero"><span>${esc(parsed.source)}</span><strong>${s.total} 笔</strong><h3>${esc(file.name)}</h3></div>${detailLines(lines)}
  <p class="hint">网页支持微信支付导出的 .xlsx 和支付宝导出的 .csv 账单；银行账单 PDF 请通过对话端导入。确认后会保存为<strong>待审核</strong>记录，不会直接计入正式流水；交易指纹相同的记录沿用已有编号，不会重复新增。</p>`,
  btn('close','取消','border')+submit('确认导入'),'importConfirm');
 }catch(err){errorMsg(err)}
 finally{busy=false}
}
async function preview(entry){
 toBookPayload(entry,true);
 if(db.shareId&&!db.accountPrefs.some(x=>x.name===entry['账户']))throw Error('请选择实际账户。');
 if(entry['类型']==='支出'&&!entry['支出用途']&&!entry['账本'])throw Error('请选择所属账本或公司代报销。');
 if(['收入','支出'].includes(entry['类型'])&&!entry['分类编号'])throw Error('请选择收支分类。');
 if(entry['支出用途']==='公司代报销'&&!entry['报销公司'])throw Error('请填写报销公司');
 if(entry['转出账户']&&entry['转出账户']===entry['转入账户'])throw Error('转入转出账户不能相同');
 if(entry['原单']){
  const o=db.bank.get(entry['原单']);
  if(!o)throw Error('未找到原单，请刷新核实。');
  if(+entry['金额']>(advantages(o)?o.outstanding:o.net)/100)throw Error('超过原单可冲减的金额');
 }
 const {duplicate}=await api('preview',{entry});
 pendingAction={entry,duplicate};
 let warning='<p class="advice">已完成云端查重。确认后计入正式账本。</p>';
 if(duplicate){
  const prior=db.bank.get(duplicate.id);
  const subject=prior?labelBill(prior):duplicate.kind;
  warning=`<div class="warn">可能重复，已有 ${esc(duplicate.date)} · ${esc(subject)} · ¥${money(duplicate.amount)}（${esc(duplicate.id)}）。请先核实是否为另一笔交易。</div>
   <label class="confirmExtra"><input type="checkbox" name="confirmDuplicate" required>确认是另外一笔交易</label>`;
 }
 const previewLines=Object.entries(entry).map(([k,v])=>k.endsWith('分类编号')?[k.slice(0,-2),categoryNode(v)?.path]:[k==='支出用途'?'核算方式':k,v]);
 const target=entry['账本']||rowBook(db.bank.get(entry['原单']));
 const transferBooks=entry['转账性质']==='收支'?db.accountPrefs
  .filter(a=>[entry['转出账户'],entry['转入账户']].includes(a.name)).map(a=>a.book):[];
 if(db.shareId||db.books?.some(b=>(b.name===target||transferBooks.includes(b.name))&&b.members?.length)){
  warning+='<p class="hint">共享账本的成员可以看到记入该账本的流水明细。</p>';
 }
 if(entry['原单']&&rowBook(db.bank.get(entry['原单'])))previewLines.push(['所属账本',rowBook(db.bank.get(entry['原单']))]);
 if(entry['原单']&&advantages(db.bank.get(entry['原单'])))previewLines.push(['报销公司',claimCompany(db.bank.get(entry['原单']))]);
 panel('核对新增流水',(entry['转账性质']?transferPreview(entry):'')+detailLines(previewLines)+balanceTimeWarning(entry)+warning,
  btn('editBack','返回修改','border')+submit('确认记账'),'commit');
}
function errorMsg(err){
 if(err.name==='AbortError')return;
 if(dlg.open){const div=dlg.querySelector('.error');div.textContent=err.message;div.scrollIntoView({block:'nearest'})}
 else toast(err.message);
}
let dirty=false,busy=false;
function exitOk(){return !dirty||confirm('尚有未保存的修改，确定放弃吗？')}
function acceptData(next,minimum=0){
 if(next.revision<minimum)throw Error('云端版本更新中，请稍后刷新。');
 bindData(next);
 if(batch)batch=db.batches.find(b=>b.id===batch.id&&b.scope===batch.scope&&b.source===batch.source)||null;
 activeList=activeList.map(r=>db.catalog.get(primaryKey(r))).filter(Boolean);
 selected.clear();
}
async function reloadData(minimum=0){
 const next=await api('data',undefined,minimum?'已保存，请重新登录查看，勿重复提交。':'');
 acceptData(next,minimum);
}
async function commitChange(path,payload){
 const state=await api(path,payload);
 if(!state?.ok||!Number.isSafeInteger(state.revision))throw Error('保存结果未确认，请刷新核实，避免重复提交。');
 dirty=false;
 try{await reloadData(state.revision);return state}
 catch(err){
  if(err.name==='AbortError')throw err;
  QzCloud.savedButStale();
  throw Error('已保存，请重新读取账本。');
 }
}
async function doSubmit(form,next=false,clearReview=false){
 if(busy)return;
 const typ=form.dataset.purpose;
 if(typ==='intake')return intakePost(form).catch(errorMsg);
 if(typ==='rule')return irSave(form).catch(errorMsg);
 let data=clearReview&&typ==='review'?{status:'清除'}:Object.fromEntries(new FormData(form));
 if(typ==='billTags')data={ids:tagAssignIds.slice(),tagIds:[...form.querySelectorAll('input[name="tagIds"]:checked')].map(e=>e.value)};
 if(typ==='review'&&!data.status){
  const group=form.querySelector('.rq-options');
  group.setAttribute('aria-invalid','true');
  group.querySelector('legend').textContent='请选择核对状态';
  group.querySelector('input').focus();
  group.scrollIntoView({block:'nearest'});
  return;
 }
 if(typ==='assist')return previewAssistance(form,data);
 busy=true;
 form.setAttribute('aria-busy','true');
 const controls=[...form.querySelectorAll('button,input,textarea,select')].filter(c=>!c.disabled);
 controls.forEach(c=>c.disabled=true);
 const button=form.querySelector(next?'[data-go="saveNext"]':'[type="submit"]'),label=button?.textContent;
  if(button)button.textContent=(typ==='manual'||typ==='transfer')?'查重中…':typ==='importConfirm'?'导入中…':'保存中…';
  try{
   if(typ==='importConfirm'){
    if(!pendingImport)throw Error('请重新选择账单文件。');
    const imported=pendingImport;
    const saved=await commitChange('import',{source:imported.source,scope:'live',rows:imported.rows});
    dlg.close();
    batch=db.batches.find(b=>b.scope==='live'&&b.id===saved.batch)||null;
    view='inbox';filters={};pageno=1;selected.clear();
    draw();window.scrollTo(0,0);
    toast(saved.added?`已导入 ${saved.added} 笔待审核记录 · ${saved.batch}`:`未新增记录：${saved.total} 笔均已导入过`);
    return;
   }
   if(typ==='manage')await saveBookManagement(data);
  if(typ==='moveBook')await saveBookMove(data);
  if(typ==='catNode')await saveNode(data);
  if(typ==='tagNode')await saveTagNode(data);
  if(typ==='ctAssign')await saveAssigned(data);
  if(typ==='billTags')await saveBillTags(data);
  if(typ==='assistConfirm')await saveAssistance();
  if(typ==='company')await saveClaimCompany(data);
  if(typ==='account')await saveAccount(data);
  if(typ==='manual'||typ==='transfer'){
   const fields=Object.fromEntries(Object.entries(data).map(([k,v])=>[k,v.trim()]).filter(([,v])=>v));
   await preview(typ==='transfer'?transferEntry(fields):fields);
  }
  if(typ==='commit'){
   if(!pendingAction)throw Error('请返回重新预览。');
   const {entry,duplicate}=pendingAction;
   if(duplicate&&!data.confirmDuplicate)throw Error('请先确认是否为另一笔。');
   const saved=await commitChange('manual',{entry,confirmDuplicate:!!duplicate&&!!data.confirmDuplicate});
   span=entry['日期'].slice(0,span.length);const targetBook=entry['账本']||rowBook(db.bank.get(entry['原单']));
   if(entry['转账性质']){
    const row=db.bank.get(saved.id);
    setBookScope([row?.fromBook,row?.toBook]);
    navigate(['借款','还款'].includes(entry['转账性质'])?'loans':'rows');
   }else{
    if(!db.shareId&&!selectedBooks.has(targetBook))setBookScope([targetBook]);
    navigate('rows');
   }
   toast('已保存到云端正式账本');
  }
  if(typ==='review'||typ==='bulk'){
   if(!data.status)throw Error('请选择核对状态');
   if(!data.categoryId)delete data.categoryId;
   toBookPayload(data);
   if(data.status!=='清除'&&data.category?.length>80)throw Error('分类最多 80 个字');
    const row=activeList[pos];
    if(typ==='review'&&(!editableReview(row)||form.dataset.key!==primaryKey(row)))throw Error('账单已更新，请重新打开该笔记录。');
    const targets=typ==='review'?[row]:reviewFormIds.map(id=>db.catalog.get('test-'+id)).filter(Boolean);
    if(data.status!=='清除'&&data.categoryId){
     const kind=categoryNode(data.categoryId)?.kind;
     if(targets.some(r=>isClassifiable(r)&&r.kind!==kind))throw Error('所选账单的收支方向与分类不一致，请分别核对收入与支出。');
    }
    if(data.purpose==='公司代报销'&&targets.some(r=>r.kind==='收入'))throw Error('公司代报销只能用于支出记录。');
   const changes=typ==='review'?[{id:row.id,...data}]:reviewFormIds.map(id=>({id,...data}));
   const nextId=next&&activeList[pos+1]?primaryKey(activeList[pos+1]):null;
   const keep=typ==='review'&&view==='check'?[...selected].filter(id=>id!==row.id):[];
   await commitChange('review',{changes});
   draw();
   if(keep.length){
    const visible=new Set(showRows.filter(editableReview).map(r=>r.id));
    selected=new Set(keep.filter(id=>visible.has(id)));
    stage();
   }
   const target=nextId?activeList.findIndex(r=>primaryKey(r)===nextId):-1;
   if(target>=0){pos=target;card()}else dlg.close();
   toast(clearReview?'已清除本笔意见，原始记录保留':'核对意见已保存到云端，未入账');
  }
 }catch(e){errorMsg(e)}
 finally{
  busy=false;form.removeAttribute('aria-busy');
  if(button)button.textContent=label;
  controls.forEach(c=>c.disabled=false);
 }
}
function refreshPart(){
 const a=document.activeElement,focus=a?.name==='q',cursor=focus?a.selectionStart:0;
 stage();
 if(focus){const q=$('input[name=q]');q?.focus({preventScroll:true});q?.setSelectionRange(cursor,cursor)}
}
function exportBills(){
 if(hiddenMoney)return toast('请先显示金额再导出');
 exportRows([['编号','日期','时间','类型','金额(元)','收支净额(元)','一级分类','二级分类','完整分类路径','标签','账本 / 报销','商户','账户','转入账户','项目','报销公司','备注','来源','关联原单','转账编号','转账性质','转出账本','转入账本','转出方','转入方','对方账户','借款原单'],...showRows.map(r=>[r.id,r.date,r.time,r.kind,(r.amount/100).toFixed(2),(r.net/100).toFixed(2),r.category,r.sub,pathText(r),rowTagText(r),bookLabel(r),r.party,r.account,r.toAccount,r.project,claimCompany(r),r.memo,r.source,r.original,r.transferId,r.transferMode,r.fromBook,r.toBook,r.fromOwner,r.toOwner,r.peerAccount,r.loanId])]);
}
async function act(command){
 const [k,v,other]=command.split(':');
 if(busy)return;
 if(k.startsWith('ai'))return assistAction(k);
 if(k.startsWith('ir'))return irAction(k,v);
 if(k==='clearReview'){
  const form=$('#panel[data-purpose="review"]');
  if(form&&confirm('清除本笔已保存的核对意见并放弃当前修改？原始记录和对话答复会保留。'))await doSubmit(form,false,true);
  return;
 }
 if(dlg.open&&k!=='saveNext'&&k!=='editBack'&&!k.startsWith('intake')&&!exitOk())return;
 if(k!=='saveNext'&&k!=='editBack'&&!k.startsWith('intake'))dirty=false;
 if(k.startsWith('book')&&k!=='bookMode')return manageBooks(k,v,other);
 switch(k){
 case 'chat':if(!db.shareId)openLedgerChat();break;
 case 'intakeOpen':intakeOpen(Number(v));break;
 case 'intakeSave':await intakeSaveDraft(Number(v));break;
 case 'intakeHang':await intakeSaveDraft(Number(v),true);break;
 case 'intakeExclude':await intakeExclude(Number(v));break;
 case 'intakeDuplicate':await intakeDuplicate(Number(v));break;
 case 'intakeRestore':await intakeRestore(Number(v));break;
 case 'intakeReset':filters={month:chinaDay().slice(0,7),state:'待处理'};pageno=1;selected.clear();stage();break;
 case 'importPick':if($('#importFile'))$('#importFile').click();else toast('请先打开导入记录页面。');break;
 case 'logout':await QzCloud.logout();break;
 case 'nav':navigate(v);break;
 case 'switchBook':switchBook(v);break;
 case 'bookMode':toggleBookMode();break;
 case 'bkToggle':toggleBookPicker();break;
 case 'moveBook':showBookDialog(v);break;
 case 'statMode':case 'statNode':case 'statRows':case 'statDirect':categoryStatsAction(k,v);break;
 case 'ctKind':case 'ctToggle':case 'ctExpand':case 'ctNew':case 'ctEdit':case 'ctMove':case 'ctDelete':case 'ctRows':
 case 'ctBatch':case 'ctDone':case 'ctAll':case 'ctAssign':case 'ctDescend':categoryAction(k,v);break;
 case 'tgToggle':case 'tgExpand':case 'tgNew':case 'tgEdit':case 'tgMove':case 'tgDelete':case 'tgRows':tagAction(k,v);break;
 case 'ctHome':navigate('rows',{kind:'净支出',categoryId:v});break;
 case 'crossNew':transferForm();break;
 case 'loanPay':transferForm({转账性质:'还款',借款原单:v});break;
 case 'loans':navigate('loans');break;
 case 'loanState':filters.state=v;pageno=1;stage();break;
 case 'dueState':filters.state=v;pageno=1;stage();break;
 case 'dueParty':filters.party=decodeURIComponent(v);filters.state='open';pageno=1;stage();break;
 case 'dueFrom':navigate('dues',{kind:v});break;
 case 'dueShow':dueShow(v);break;
 case 'dueExport':exportDues();break;
 case 'acctOwner':case 'acct':case 'accEdit':case 'acctScope':case 'accBack':case 'accOpen':case 'acctGroup':case 'acctSettled':case 'accReset':case 'accCSV':portfolioAction(k,v);break;
 case 'menu':document.body.classList.toggle('open');break;
 case 'hide':hiddenMoney=!hiddenMoney;draw();break;
 case 'refresh':
   busy=true;
   try{await reloadData();draw();toast('已读取最新云端账本')}
   finally{busy=false}
   break;
 case 'kind':navigate('rows',{kind:v});break;
 case 'trend':trend=v;stage();break;
 case 'point':{
  const p=span+'-'+v.padStart(2,'0');
  const filters={kind:trend==='支出'?'净支出':'收入'};
  if(span.length===4)span=p;else filters.date=p;
  navigate('rows',filters);break;
 }
 case 'spendStats':groupBy='category';trend='支出';navigate('pie');break;
 case 'allcats':if(view!=='pie'){groupBy='category';trend='支出';navigate('pie')}$('#ranks')?.scrollIntoView({behavior:'smooth'});break;
 case 'filter':navigate('rows',{[v]:other,kind:'净支出'});break;
 case 'review':navigate('check',{state:v==='待查'&&!reviewCounts()['待查']?'已标记':v});break;
 case 'state':filters={state:v};pageno=1;selected.clear();stage();break;
 case 'sel':selected=new Set(showRows.filter(editableReview).map(r=>r.id));stage();break;
 case 'clear':selected.clear();stage();break;
 case 'reset':filters=view==='intake'?{month:chinaDay().slice(0,7),state:'待处理'}:{};pageno=1;selected.clear();draw();break;
 case 'export':exportBills();break;
 case 'page':pageno+=Number(v);stage();window.scrollTo(0,0);break;
 case 'batch':batch=db.batches[Number(v)];filters={};pageno=1;selected.clear();stage();window.scrollTo(0,0);break;
 case 'back':navigate('inbox');break;
 case 'claimGroup':selectCompany(claimNames[+v]);break;
 case 'claimPending':selectCompany('待确认');break;
 case 'claimAll':selected=new Set(showRows.map(r=>r.id));stage();break;
 case 'claimEdit':editCompany(v);break;
 case 'claimExport':exportClaims();break;
 case 'bill':bill(v);break;
 case 'billTags':tagAssignDialog(v);break;
 case 'editReview':case 'card':startCards(v);break;
 case 'related':{
  const r=db.catalog.get(v);
  if(!r)return toast('关联记录不在当前账本');
  let i=activeList.indexOf(r);if(i<0){activeList.splice(pos+1,0,r);i=pos+1}pos=i;card();break;
 }
 case 'begin':startCards();break;
 case 'close':dlg.close();break;
 case 'batchReview':batchReview();break;
 case 'prev':case 'next':
  if(pos+(k==='next'?1:-1)>=0&&pos+(k==='next'?1:-1)<activeList.length){pos+=k==='next'?1:-1;card()}
  break;
 case 'saveNext':await doSubmit($('#panel'),true);break;
 case 'new':manual('支出','',{'账本':singleBook()});break;
 case 'credit':manual('退款',v);break;
 case 'repay':manual('报销回款',v);break;
 case 'editBack':{
  const e=pendingAction.entry;
  manual(e['类型'],e['原单'],e);break;
 }
 case 'snapshot':
  if(hiddenMoney)return toast('请先显示金额再导出');
  snapshot();toast('已导出，请妥善保管账本备份');break;
 case 'retry':await QzCloud.start();break;
 }
}
document.addEventListener('click',e=>{
 if(bookPickerOpen&&!e.target.closest('#book-scope .bk-picker'))closeBookPicker();
 const b=e.target.closest('[data-go]');if(!b||e.target.closest('input,select,textarea,label,.tick'))return;
 $('#tip').hidden=true;act(b.dataset.go).catch(errorMsg);
});
root.addEventListener('input',e=>{
 if(e.target.name!=='q')return;
 filters.q=e.target.value;selected.clear();pageno=1;refreshPart();
});
root.addEventListener('change',e=>{
 const t=e.target;
 if(t.id==='importFile'){const f=t.files?.[0];t.value='';if(f)importBillFile(f).catch(errorMsg);return}
 if(t.name==='period'){
  if(t.value!=='all')span=t.value;
  filters=['wallet','brief','pie','rows'].includes(view)?filters:{};
  if(view==='rows'){filters.allYears=t.value==='all';delete filters.date}
  selected.clear();pageno=1;draw()
 }
 else if(t.name==='ctSelect'){
  if(t.checked&&selected.size&&db.bank.get([...selected][0])?.kind!==db.bank.get(t.value)?.kind){
   t.checked=false;toast('收入和支出需要分开选择。');return;
  }
  if(t.checked)selected.add(t.value);else selected.delete(t.value);stage()
 }
 else if(t.name==='row'||t.name==='claimRow'){
  const id=t.name==='row'?+t.value:t.value;
  if(t.checked)selected.add(id);else selected.delete(id);stage();
 }
 else if(t.matches('select')){if(t.name==='categoryId')delete filters.direct;filters[t.name]=t.value;pageno=1;selected.clear();stage()}
});
dlg.addEventListener('change',e=>{
 if(e.target.form?.dataset.purpose==='intake')intakeFieldChange(e.target);
 if(e.target.form?.dataset.purpose==='billTags')updateTagAssignCount(e.target.form);
 if(e.target.name==='status'&&e.target.form?.dataset.purpose==='review'){
  const group=e.target.closest('fieldset');
  group.removeAttribute('aria-invalid');
  group.querySelector('legend').textContent='核对状态';
 }
 if(e.target.form?.dataset.purpose==='transfer')return changeTransfer(e.target);
 if(e.target.name==='ownerType')refreshOwnerFields(e.target.form);
 if(e.target.form?.dataset.purpose==='assist')assistChange(e.target);
 if(['支出用途','purpose'].includes(e.target.name))toggleCompany(e.target.value);
 if(e.target.name==='unassign')dlg.querySelector('.company-field input').disabled=e.target.checked;
 if(e.target.name==='类型'){const prev=Object.fromEntries(new FormData($('#panel')));manual(e.target.value,'',prev)}
});
dlg.addEventListener('click',pickerClick);
dlg.addEventListener('keydown',e=>{
 if(e.target.matches('.tg-assign-search input')&&e.key==='Enter'){e.preventDefault();return}
 pickerKey(e);
});
dlg.addEventListener('input',e=>{
 pickerInput(e);
 if(e.target.matches('.ct-search'))return;
 if(e.target.matches('.tg-assign-search input')){tagAssignSearch(e.target);return}
 if(e.target.form?.dataset.purpose==='assist'){
  if(['aiRow','aiMode','aiScope'].includes(e.target.name))return;
  assistance.changed=true;
 }
 dirty=true;
});
dlg.addEventListener('cancel',e=>{if(busy||!exitOk())e.preventDefault()});
dlg.addEventListener('close',()=>{dirty=false;pendingAction=null;pendingImport=null;assistance=null;tagAssignIds=[]});
dlg.addEventListener('submit',e=>{e.preventDefault();doSubmit(e.target)});
dlg.addEventListener('click',e=>{if(e.target===dlg&&e.clientX<dlg.getBoundingClientRect().left)act('close')});
document.addEventListener('keydown',e=>{
 if(e.isComposing||e.defaultPrevented)return;
 if(dlg.open&&(e.ctrlKey||e.metaKey)&&e.key==='Enter'&&$('#panel')?.dataset.purpose==='review'){
  e.preventDefault();
  if(!e.repeat&&!busy)$('#panel').requestSubmit();
 }
 else if(dlg.open&&e.ctrlKey&&e.key==='ArrowDown'&&pos<activeList.length-1&&['review','card'].includes($('#panel')?.dataset.purpose)){e.preventDefault();act('next')}
 else if(e.key==='Enter'&&e.target.matches('tr[data-go]'))act(e.target.dataset.go);
 else if(e.key==='Escape'){if(bookPickerOpen)closeBookPicker();else document.body.classList.remove('open')}
});
function tip(e){
 const t=e.target.closest('[data-tip]'),b=$('#tip');
 if(!t){b.hidden=true;return}
 const r=t.getBoundingClientRect();b.textContent=t.dataset.tip;b.hidden=false;
 b.style.left=Math.max(6,Math.min(innerWidth-b.offsetWidth-6,r.x+r.width/2-b.offsetWidth/2))+'px';
 b.style.top=(r.y-42)+'px';
}
root.addEventListener('mouseover',tip);root.addEventListener('focusin',tip);root.addEventListener('mouseleave',()=>$('#tip').hidden=true);
window.addEventListener('scroll',()=>$('#tip').hidden=true);
window.addEventListener('beforeunload',e=>{if(dirty||(busy&&dlg.open)){e.preventDefault();e.returnValue=''}});
function launchBoard(params){
 setDefault();
 readBookScope(params);
 const views=new Map([['stats','pie'],['books','books'],['accounts','wallet'],['loans','loans'],['categories','categories'],['tags','tags'],['rules','rules']]);
 navigate(views.get(params.get('view'))||'home');
}
QzCloud.start();
