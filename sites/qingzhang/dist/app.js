
'use strict';
const $=s=>document.querySelector(s), root=$('#app'), dlg=$('#drawer');
const drawings={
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
 layers:'M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5'
};
function icon(n,size=19){
 return `<svg aria-hidden="true" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${drawings[n]||drawings.rows}"/></svg>`;
}
const btn=(a,t,cls='',sym='')=>`<button data-go="${esc(a)}" class="${cls}">${sym?icon(sym,17):''}${esc(t)}</button>`;
const ib=(a,tip,sym,size=19)=>`<button class="icon" data-go="${esc(a)}" aria-label="${esc(tip)}" title="${esc(tip)}">${icon(sym,size)}</button>`;
const tab=(a,t,on)=>btn(a,t,on?'selected':'');
const opt=(v,t,s)=>`<option value="${esc(v)}" ${v===s?'selected':''}>${esc(t??v)}</option>`;
const options=(arr,v)=>arr.map(o=>Array.isArray(o)?opt(o[0],o[1],v):opt(o,nameOf(o),v)).join('');
const select=(name,arr,v,label='')=>`<select name="${name}" aria-label="${esc(label||name)}">${options(arr,v)}</select>`;
const tag=(t,k='')=>`<span class="tag ${k}">${esc(t)}</span>`;
const dot=(c)=>`<i class="dot" style="background:${c}"></i>`;
const empty=(t='没有符合条件的记录')=>`<div class="empty">${icon('inbox',33)}${esc(t)}</div>`;
const dateStr=d=>d.length>=10?`${+d.slice(5,7)}月${+d.slice(8,10)}日`:d;
const cleanMemo=m=>(m||'').replace(/\s*〔微信原序号\s*\d+〕/g,'').trim();
const names={home:'账本总览',rows:'收支明细',wallet:'账户管理',pie:'分类统计',brief:'报销管理',check:'核对中心',inbox:'导入记录',db:'数据管理'};
let view='home',span='',trend='支出',groupBy='category',filters={},pageno=1,showRows=[],activeList=[],pos=0,selected=new Set(),batch=null,reviewFormIds=[],loadedFile,returnTo=null;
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
 dlg.close();view=next;filters=params;pageno=1;batch=null;selected.clear();document.body.classList.remove('open');draw();window.scrollTo(0,0);
}
function modeLabel(){return {cloud:'独立云账本',blank:'空白副本',local:'本机账本',demo:'示例账本',snapshot:'账本副本',md:'核对单副本'}[mode]}
function draw(){
 const cnt=reviewCounts()['待核对']||0;
 const nav=v=>`<button data-go="nav:${v}" class="nav ${view===v?'active':''}" ${view===v?'aria-current="page"':''}>${icon(v,20)}<span>${names[v]}</span>${v==='check'&&cnt?`<b>${cnt}</b>`:''}</button>`;
 const welcome=mode==='blank'&&view==='home'&&!db.ledger.length&&!db.accountPrefs?.length;
 const finance=!welcome&&['home','rows','wallet','pie','brief'].includes(view);
 root.innerHTML=`<aside>
  <button class="logo" data-go="nav:home"><img src="logo.svg" width="36" alt="">青账</button>
  <nav>${['home','rows','wallet','pie','brief'].map(nav).join('')}${cloud?'':`<div class="navhead">账单核对</div>${nav('check')}${nav('inbox')}` }</nav>
  <div class="bottom">${nav('db')}
  ${cloud?cloud.identity():''}
  <button class="profile" data-go="nav:db"><span class="avatar">${icon('wallet',20)}</span><span><strong>${modeLabel()}</strong><small>${cloud?'试用版 · 不同步本机':mode==='local'?'仅本机访问':mode==='demo'?'切换到我的数据':kept?'仅此浏览器':'仅在当前页面'}</small></span>${icon('gear',17)}</button></div>
 </aside><div class="shade" data-go="menu"></div>
 <main><header class="${view==='wallet'?'accHeader':''}"><div class="title"><span class="menu">${ib('menu','菜单','menu',23)}</span><h1>${names[view]}</h1>${finance?ib('hide',hiddenMoney?'显示金额':'隐藏金额',hiddenMoney?'hide':'eye'):''}</div>
 <div class="tools">${cloud||(!finance&&!welcome)?ib('refresh','刷新数据','sync'):''}
 ${finance?`<div class="period">${icon('cal',17)}${select('period',periods(),span,'选择统计周期')}</div>`:''}
 ${welcome?btn('nav:db','数据管理','border','db'):view==='wallet'&&!live?btn('accEdit','新增账户','primary','add'):view==='inbox'&&live?btn('import','导入账单','primary','upload'):view==='check'?btn('begin','逐笔核对','primary','check'):view==='db'?(cloud?btn('logout','退出登录','border'):live?btn('merge','导回核对意见','primary','upload'):btn('load','打开文件','primary','inbox')):btn('new','记一笔','primary','add')}</div></header>
 ${[...db.warnings,db.review.warning].filter(Boolean).map(s=>`<div class="warn">${esc(s)}</div>`).join('')}
 ${mode==='demo'?`<div class="demo">${icon('info',16)}<span>示例账本 · 全部为虚构数据</span>${btn('load','打开我的账本','link')}</div>`:
 !live&&!welcome&&view!=='db'?`<div class="demo snapshotNote">${icon('lock',16)}<span>${modeLabel()} · ${mode==='md'?'仅含核对资料':'未连接本机数据库'}</span>${btn('nav:db','数据管理','link')}</div>`:''}
 <section id="stage"></section></main>`;
 stage();
}
function stage(){
 const a=db.ledger.filter(r=>r.date.startsWith(span));
 $('#stage').innerHTML=({home:()=>mode==='blank'&&!db.ledger.length&&!db.accountPrefs?.length?chooseBook():overview(a),wallet:accountPage,pie:()=>stats(a),rows:()=>ledgerList(a),brief:()=>advances(a),check:queue,inbox:importsPage,db:dataPage})[view]();
}
function overview(a){
 if(cloud&&!db.ledger.length)return cloud.firstEntry();
 const earn=sumRows(a.filter(income),'net'),spent=sumRows(a.filter(cash),'net'),nums=reviewCounts(),full=span.length===4;
 const d=nums['已核对']||0,p=nums['待核对']||0,h=(nums['待查']||0)+(nums['已标记']||0),t=(d+p+h)||1;
 return `<div class="grid">
 <article class="balance"><div class="btxt">${full?'年度':'本月'}结余 <span>（元）</span></div><div class="big">${yuan(earn-spent)}</div>
 <div class="pair">${[['收入',earn,'earn'],['净支出',spent,'pay']].map(([key,n,ic])=>`<button data-go="kind:${key}"><span><i class="arrow ${ic}">${icon(ic,14)}</i>${key}</span><strong>${yuan(n)}</strong></button>`).join('')}</div></article>
 ${cloud?cloud.summary(a):`<article class="progress"><div class="cardtitle"><h2>核对进度</h2>${btn('nav:check','继续核对','action')}</div>
 <div class="meters">${[['待核对',p,'#eda94f'],['已核对',d,'#159782'],[nums['已标记']?'待查与标记':'待查',h,'#9baec3']].map(([k,n,c])=>`<button data-go="review:${k}"><span>${dot(c)}${k}</span><strong>${n}<small> 笔</small></strong></button>`).join('')}</div>
 <div class="bar" aria-label="核对进度"><i style="background:#eda94f;width:${100*p/t}%"></i><i style="background:#159782;width:${100*d/t}%"></i><i style="background:#9baec3;width:${100*h/t}%"></i></div></article>`}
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
 return `<article class="trend"><div class="cardtitle"><h2>收支趋势</h2><div class="tabs small">${tab('trend:支出','支出',trend==='支出')}${tab('trend:收入','收入',trend==='收入')}</div></div>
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
 return `<article class="ring"><div class="cardtitle"><h2>${key==='category'?'支出构成':'用途构成'}</h2>${small?btn('nav:pie','查看详情','link'):''}</div>
 ${!rows.length?empty('所选期间没有净支出'):`<div class="ringbody"><div class="donut"><svg viewBox="0 0 120 120">${circles}</svg><div><strong>${all.length}</strong><span>${key==='category'?'支出分类':'支出用途'}</span></div></div>
 <div class="legend">${rows.map(([k,v],i)=>`<button data-go="${k==='其余分类'?'allcats':'filter:'+key+':'+esc(k)}" title="${esc(nameOf(k))} ${yuan(v)}"><span>${dot(palette[i])}${esc(nameOf(k)||'未分类')}</span><b>${(v/total*100).toFixed(1)}%</b></button>`).join('')}</div></div>`}</article>`;
}
function stats(a){
 const arr=ranks(a,groupBy),total=sumRows(a.filter(cash),'net');
 return `<div class="switches tabs">${tab('by:category','按消费分类',groupBy==='category')}${tab('by:purpose','按支出用途',groupBy==='purpose')}</div>
 <div class="grid">${trendPanel(a)}${ring(a,groupBy)}<article class="wide recent" id="ranks"><div class="cardtitle"><h2>净支出排名</h2><b>${yuan(total)}</b></div>
 ${arr.map(([k,v],i)=>`<button class="rank" data-go="filter:${groupBy}:${esc(k)}"><span>${esc(nameOf(k)||'未分类')}</span><span class="bar"><i style="background:${palette[i%6]};width:${100*v/arr[0][1]}%"></i></span><small>${(100*v/total).toFixed(1)}%</small><b>${yuan(v)}</b></button>`).join('')||empty()}
 <p class="hint">退款冲减原消费月，家庭开支计入净支出。公司垫付、还款和账户互转单列。</p></article></div>`;
}


function sourceMark(s){
 if(s==='微信导入')return `<span class="brand"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#12b96b"/><path fill="white" d="M5 17l.5-2Q0 7 10 5q5 0 7 4-8 0-7 7l-2-.3Z"/><path fill="white" d="M19 19l-2-1q-6 1-6-4t6-4q6 1 2 7Z"/><path stroke="#12b96b" stroke-width="1.4" d="M7 9h1m4 0h1m1 4h1m2 0h1"/></svg>微信导入</span>`;
 if(s==='支付宝导入')return '<span class="brand"><b class="ali">支</b>支付宝导入</span>';
 return `<span class="brand">${icon('rows',16)}${esc(s||'手动记账')}</span>`;
}
const cicons={'吃':'food','出行':'travel','娱乐文化':'fun','人情往来':'gift','住':'life','日用购物':'bag','转账':'swap','还款':'swap','工作':'brief','收入':'wallet','退款':'sync','金融费用':'bill','报销回款':'brief'};
function avatar(r){
 const k=r.kind==='支出'?r.category:r.kind,code=cicons[k]||'wallet';
 return `<i class="ava ${code}">${icon(code,18)}</i>`;
}
const labelBill=r=>r.party||cleanMemo(r.memo)||r.sub||r.category||r.kind;
const badgeStatus=t=>tag(t,['已核对','已入账'].includes(t)?'green':['待查','待核对','待审核'].includes(t)?'amber':t==='已标记'?'rose':'');
const signed=r=>`${hiddenMoney?'':r.kind==='支出'?'−':(['收入','退款','报销回款'].includes(r.kind)?'+':'')}${yuan(r.amount)}`;
function table(header,body,cls=''){
 return body?`<div class="tablewrap"><table class="${cls}"><thead><tr>${header.map(n=>`<th>${esc(n)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`:empty();
}
function ledgerTable(rows,advance=false){
 return table(['交易对象 / 事项','分类','来源',advance?'报销项目':'账户','交易时间',advance?'待报销':'金额（元）'],rows.map(r=>
 `<tr data-go="bill:${esc(r.id)}" tabindex="0">
 <td><div class="subject">${avatar(r)}<div><strong>${esc(labelBill(r))}</strong><small>${esc(r.purpose?nameOf(r.purpose):r.kind)} · ${dateStr(r.date)}</small></div></div></td>
 <td>${tag(r.sub||r.category||r.kind)}</td><td>${sourceMark(r.source)}</td><td class="truncate">${esc(advance?r.project||'未指定':r.account||'—')}</td>
 <td class="muted">${esc(r.date)} <span class="clock">${esc(r.time.slice(0,5))}</span></td>
 <td class="num ${['收入','退款','报销回款'].includes(r.kind)?'positive':''}">${advance?yuan(r.outstanding):signed(r)}</td></tr>`).join(''),'bills');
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
function ledgerList(a){
 let list=a.filter(r=>(!filters.account||[r.account,r.toAccount].includes(filters.account))&&matches(filters.q,r.party,r.id,r.memo,r.category,r.sub,r.amount/100,r.account,r.project,r.toAccount)&&['source','purpose','category','date'].every(k=>fmatch(k,r[k]))&&(filters.kind==='净支出'?cash(r)&&r.net>0:fmatch('kind',r.kind)));
 return `<article class="content"><div class="filters">${search('搜索商户、备注、金额')}${pick('account','全部账户',uniq(db.ledger.flatMap(r=>[r.account,r.toAccount])))}${pick('kind','全部类型',['收入','支出','净支出','转账','还款','报销回款','退款'])}${cloud?'':pick('source','全部来源',['手动记账','微信导入','支付宝导入'])}${pick('purpose','全部用途',PURPOSES)}${pick('category','全部分类',uniq(a.map(r=>r.category)))}${btn('reset','重置','link')}${btn('export','导出','border','file')}</div>
 <div class="subbar">${filters.date?esc(filters.date)+'　':''}收入 ${yuan(sumRows(list.filter(income),'net'))}　 净支出 ${yuan(sumRows(list.filter(cash),'net'))}　<span>已扣除原单退款，不含公司垫付</span></div>
 ${pages(list,ledgerTable)}</article>`;
}
function advantages(r){
 return r.purpose==='公司代报销'&&r.kind==='支出';
}
function advances(a){
 const arr=a.filter(advantages),total=sumRows(arr,'net'),open=sumRows(arr,'outstanding');
 const rows=arr.filter(r=>matches(filters.q,r.party,r.memo,r.project)&&fmatch('state',r.outstanding?'待报销':'已结清'));
 return `<div class="tiles">${[['待报销',open],['垫付净额',total],['已报销',total-open]].map(([k,v])=>`<article><span>${k}</span><strong>${yuan(v)}</strong></article>`).join('')}</div><article class="content"><div class="filters">${search('搜索项目或商户')}${pick('state','全部进度',['待报销','已结清'])}${btn('reset','重置','link')}</div>
 <p class="subbar">按垫付日期统计，扣除已关联的商户退款和公司回款。点开原单可查看明细。</p>${pages(rows,a=>ledgerTable(a,true))}</article>`;
}
function reviewTable(arr){
 const can=r=>view==='check'&&!!r.review&&r.status==='待审核'&&!db.review.warning;
 return table(['','交易对象 / 事项','分组','原表行','核对状态','原单金额'],arr.map(r=>`<tr tabindex="0" data-go="card:${esc(primaryKey(r))}"><td class="tick">${can(r)?`<input type="checkbox" name="row" aria-label="选择 ${+r.id} 号" value="${+r.id}" ${selected.has(r.id)?'checked':''}>`:''}</td>
 <td><div class="subject"><div><strong>${esc(r.party||r.product||r.kind)}</strong><small>${r.date} · ${esc(r.product||r.account||r.source)}</small></div></div></td>
 <td class="truncate">${esc(r.review?.topic||r.source)}</td><td class="muted">${esc(r.batch)} · ${+r.row}</td><td>${badgeStatus(reviewState(r))}</td>
 <td class="num">${signed(r)}</td></tr>`).join(''),'review-table');
}
function queue(){
 const counts=reviewCounts(),state=filters.state??'待核对';counts['待查与标记']=(counts['已标记']||0)+(counts['待查']||0);
 const pool=db.reviewRows.filter(r=>!state||reviewState(r)===state||(state==='待查与标记'&&['已标记','待查'].includes(reviewState(r))));
 const groupOpts=uniq(pool.map(r=>r.review.group)).sort().map(g=>[g,g+' '+pool.find(r=>r.review.group===g).review.topic]);
 const cfg=new Map();pool.forEach(r=>{if(r.party)cfg.set(r.party,(cfg.get(r.party)||0)+1)});
 const parties=[...cfg].sort((a,b)=>b[1]-a[1]).map(([k,n])=>[k,k+' ('+n+')']);
 let rows=pool.filter(r=>fmatch('group',r.review.group)&&fmatch('party',r.party)&&matches(filters.q,r.id,r.date,r.party,r.product,r.amount/100,r.review.topic,r.review.advice,r.review.summary,r.review.edit?.note));
 if(filters.sort==='money')rows.sort((a,b)=>b.amount-a.amount);
 if(filters.sort==='group')rows.sort((a,b)=>a.review.group.localeCompare(b.review.group));
 return `<article class="content"><div class="cardtitle"><h2>支付宝核对单</h2>${tag(mode==='local'?'只保存到 Obsidian':'本页副本','green')}</div>
 <div class="states">${['待核对',...(state==='待查与标记'?['待查与标记']:[]), '待查','已标记','已核对','已有草稿','其他初判','已排除',''].map(k=>tab('state:'+k,(k||'全部')+' '+(k?(counts[k]||0):db.reviewRows.length),state===k)).join('')}</div>
 <div class="filters">${search('搜索对方、日期、编号、商品')}${pick('group','全部分组',groupOpts)}${pick('party','交易对方',parties)}${pick('sort','最新优先',[['money','金额从大到小'],['group','按疑点分组']])}${btn('state:'+state,'重置','link')}</div>
 <div class="subbar selectline"><span>已选 ${selected.size} 笔</span>${btn('sel','选中筛选结果','link')}${selected.size?btn('clear','清空','link')+btn('batchReview','批量核对','action'):''}<span class="push">核对意见不改变入账状态</span></div>
 ${pages(rows,reviewTable)}</article>`;
}
function importsPage(){
 if(batch){
  let rows=batch.ids.map(n=>db.catalog.get(batch.scope+'-'+n)).filter(Boolean);
  const all=rows.filter(r=>matches(filters.q,r.party,r.id,r.product,r.amount/100,r.review?.topic)&&fmatch('status',r.status));
  return `<article class="content"><div class="cardtitle"><h2>${esc(batch.id)} · ${esc(batch.source)}</h2>${btn('back','批次列表','link')}</div>
   <div class="filters">${search('搜索对方、编号或商品')}${pick('status','全部状态',['待审核','已排除','已入账'])}${btn('begin','逐笔查看','action')}</div>
   <div class="subbar">${batch.scope==='test'?'测试库':'正式导入库'}　读取 ${+batch.total}　新增 ${+batch.added}　重复 ${batch.total-batch.added}　<span>重复流水沿用首次审核编号</span></div>
   ${pages(all,reviewTable)}</article>`;
 }
 let arr=db.batches.filter(b=>fmatch('scope',b.scope)&&fmatch('source',b.source)&&matches(filters.q,b.id,b.date,b.source));
 return `<article class="content">
 <div class="filters">${search('搜索批次或日期')}${pick('scope','全部导入库',[['live','正式导入库'],['test','测试库']])}${pick('source','全部来源',['支付宝导入','微信导入'])}${btn('reset','重置','link')}</div>
 <div class="subbar">${arr.length} 个批次 · ${mode==='md'?'按首次导入批次还原，重复导入次数未包含在文件中':'点开查看批次明细，重复记录不会再次新增'}</div>
 ${table(['导入批次','来源','目标库','导入时间','读取','重复','新增'],arr.map(b=>`<tr tabindex="0" data-go="batch:${db.batches.indexOf(b)}"><td><div class="subject"><div><strong>${esc(b.id)}</strong><small>${esc(b.source)} · ${b.scope==='test'?'测试库':'正式导入库'} · ${+b.total} 笔</small></div></div></td><td>${sourceMark(b.source)}</td><td>${tag(b.scope==='test'?'测试库':'正式导入库',b.scope==='test'?'amber':'green')}</td><td>${esc(b.date||'—')}</td><td>${+b.total}</td><td>${b.total-b.added}</td><td class="num">+${+b.added}</td></tr>`).join(''),'batchtable')}</article>`;
}
function dataPage(){
 if(cloud)return cloud.settings();
 return `<div class="datawide"><article><div class="cardtitle"><h2>${modeLabel()}</h2>${tag(mode==='local'?'SQLite · Obsidian':'浏览器内处理','green')}</div>
 <p>${mode==='local'?'读取本机正式账本和独立导入库。核对意见仅保存到支付宝对话核对单，定稿前不会回写数据库。':'本页不会上传账单。可以打开本机版直接使用本机账本，也可以选择支付宝对话核对单或青账导出的副本。修改后请导出保存，或保留在此设备。'}</p>
 <div class="dataCounts"><div>已入账流水<b>${db.ledger.length} 笔</b></div><div>导入批次<b>${db.batches.length} 个</b></div><div>支付宝核对单<b>${db.reviewRows.length} 笔</b></div></div>
 <div class="actions">${mode==='local'?btn('refresh','重新读取','primary','sync')+btn('import','导入账单','border','upload'):`<a class="primary" href="${LOCAL_URL}" target="_blank" rel="noopener noreferrer">打开本机版</a>${btn('load','选择核对单或副本','border','inbox')}${mode!=='demo'?btn('demo','查看示例','link'):''}${btn('blank','新建空白副本','link')}`}</div></article>
 ${deviceSettings()}<article><h2>导出账本副本</h2><p>副本包含账户资料、流水、导入明细和核对意见，请妥善保管。其他设备可选择文件继续核对，完成后导出 JSON，在电脑本机版点击「导回核对意见」。仅补充原单匹配且没有站点意见的记录，副本新增的收支不会自动入账。</p>${btn('snapshot','导出本地副本','border','file')}</article>
 <article><h2>统计口径</h2><p>收支统计只含正式流水。净支出已扣除原消费的关联退款。账户间转账和还款不计入收支。公司垫付及报销回款单独跟踪，账本结余不代表银行卡余额。</p><p>审核编号只在各自导入库内有效。键盘按 Ctrl + ↓ 查看下一笔，按 Esc 关闭详情。</p></article></div>`;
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
 const related=db.ledger.filter(z=>z.original===id||z.id===r.original);
 const open=advantages(r)&&r.outstanding>0;
 panel('流水详情',`<div class="dhero">${avatar(r)}<h3>${esc(labelBill(r))}</h3><strong>${signed(r)}</strong>${sourceMark(r.source)}</div>`+detailLines([['类型',r.kind],['交易时间',r.date+' '+r.time],['分类',[r.category,r.sub].filter(Boolean).join(' / ')],['支出用途',nameOf(r.purpose)],['项目',r.project],[r.toAccount?'转出账户':'资金账户',r.account],['转入账户',r.toAccount],['备注',cleanMemo(r.memo)],['流水编号',r.id],['退款后净额',r.kind==='支出'?yuan(r.net):''],['尚待报销',advantages(r)?yuan(r.outstanding):'']])+
 (related.length?`<h3>关联流水</h3>${related.map(v=>btn('bill:'+v.id,`${v.date} · ${v.kind}　${yuan(v.amount)}`,'related')).join('')}`:''), (r.kind==='支出'&&r.net>0&&(!advantages(r)||open)?btn('credit:'+id,'登记退款','border'):'')+(open?btn('repay:'+id,'登记报销回款','primary'):'')+btn('close','关闭','soft'));
}
function startCards(key){
 activeList=showRows.slice();
 pos=key?activeList.findIndex(r=>primaryKey(r)===key):0;
 if(pos<0||!activeList.length)return toast('当前筛选没有记录');
 card();
}
function card(){
 const r=activeList[pos],n=r.review;
 let section=`<div class="dhero"><span>${esc(r.kind)} · ${esc(r.state)}</span><strong>${yuan(r.amount)}</strong><h3>${esc(r.party||r.product||r.source)}</h3>${badgeStatus(reviewState(r))}</div>`;
 section+=detailLines([['交易时间',r.date+' '+r.time],['商品说明',r.product],['收付款方式',r.account||'原表未列'],['来源',r.source+' · '+(r.scope==='test'?'测试库':'正式导入库')],['审核编号',`${r.id} 号 · ${r.batch} · 原表 ${r.row} 行`],['入账状态',r.status],['疑点分组',n?.topic],['分类意见',n?.summary||r.suggestion]]);
 if(n?.advice)section+=`<div class="advice"><b>复核建议</b><p>${esc(n.advice)}</p></div>`;
 if(r.issues?.length)section+=`<details><summary>原始疑点 · ${r.issues.length} 项</summary>${r.issues.map(z=>`<p>${esc(z)}</p>`).join('')}</details>`;
 if(r.links?.length)section+=`<p>关联流水 ${r.links.map(id=>btn('related:'+r.scope+'-'+id,id+' 号','link')).join(' ')}</p>`;
 if(r.scope==='live'&&r.posted?.length)section+=r.posted.map(id=>btn('bill:'+id,'查看已入账流水 '+id,'related')).join('');
 const edit=typeof n==='object'&&r.status==='待审核'&&!db.review.warning;
 if(edit)section+=opinionForm([r.id],n.edit);
 const prev=pos>0?btn('prev','上一笔','soft'):'',next=pos<activeList.length-1?btn('next','下一笔','border'):'';
 panel(`账单核对　${pos+1} / ${activeList.length}`,section,prev+next+(edit?submit('保存意见'):'')+(edit&&next?btn('saveNext','保存并继续','primary'):'')||btn('close','关闭','soft'),edit?'review':'card');
}
function opinionForm(ids,edit){
 reviewFormIds=ids.slice();
 return `<h3 class="edithead">核对意见</h3><div class="fields">${field('核对状态',select('status',[['','请选择'],...['已核对','待查','已标记'],...(edit?['清除']:[])],edit?.status||'','核对状态'))}
 ${field('支出用途',select('purpose',[['','不指定'],...PURPOSES],edit?.purpose||'','支出用途'))}
 ${field('消费分类',input('category','placeholder="可选，如停车、软件订阅" list="cats"',edit?.category||'')+`<datalist id="cats">${options(CATEGORIES)}</datalist>`,true)}
 ${field('说明',`<textarea rows="3" name="note" maxlength="500" placeholder="记录用途、项目或要查证的细节">${esc(edit?.note||'')}</textarea>`,true)}</div>
 <p class="hint">${mode==='local'?'保存到 Obsidian 核对单，保留对话原文。不会直接入账。':'意见暂存在当前页面。离开前可在数据管理中导出副本。'}</p>${ids.length===1&&activeList.length>1?'<p class="hint">Ctrl + ↓ 切换到下一笔</p>':''}`;
}
function batchReview(){
 const arr=[...selected],prior=arr.filter(id=>db.review.notes[id].edit).length;
 if(!arr.length)return toast('请先选择账单');
 panel('批量核对',`<p>向选中的 <b>${arr.length}</b> 笔记录填写同一条意见。</p>
 <details><summary>查看所选账单</summary>${arr.map(id=>{const r=db.catalog.get('test-'+id);return `<p>${esc(r.date)} · ${esc(id)} 号 · ${esc(r.party||r.product)} · ${yuan(r.amount)}</p>`}).join('')}</details>
 ${prior?`<div class="warn">将替换 ${prior} 笔已有站点意见。原对话答复保留。</div>`:''}`+opinionForm(arr,null),btn('close','取消','border')+submit('保存 '+arr.length+' 笔意见'),'bulk');
}
function manual(kind='支出',id='',snap={}){
 const move=['转账','还款'].includes(kind),spend=kind==='支出',original=db.bank.get(id);
 const cats=spend?CATEGORIES:['工资','奖金','投资收益','其他收入'];
 const account=(name,label)=>field(label,input(name,'required list="accounts" placeholder="请输入实际账户"',snap[name]||''),true);
 panel(original?'登记'+kind:'记一笔',
 `<div class="fields">${original?`<div class="wide advice">原单 ${esc(labelBill(original))} · ${yuan(original.amount)}<input type="hidden" name="类型" value="${kind}"><input type="hidden" name="原单" value="${esc(id)}"></div>`:field('类型',select('类型',['支出','收入','转账','还款'],kind,'类型'),true)}
 ${field('金额（元）',input('金额','type="number" inputmode="decimal" step="0.01" min="0.01" required placeholder="0.00"',snap['金额']||''),true)}
 ${field('日期',input('日期',`type="date" required max="${chinaDay()}"`,snap['日期']||chinaDay()))}
 ${field('时间',input('时间','type="time"',snap['时间']||''))}
 ${spend?field('支出用途',select('支出用途',[['','请选择支出用途'],...PURPOSES],snap['支出用途']||'','支出用途'),true):''}
 ${move||original?'':field('一级分类',select('一级分类',cats,snap['一级分类']||cats[0],'一级分类'))+field('二级分类',input('二级分类','placeholder="选填"',snap['二级分类']))}
 ${move?account('转出账户','转出账户')+account('转入账户','转入账户'):account('账户',spend?'扣款账户':'到账账户')}
 <datalist id="accounts">${options(uniq(db.ledger.flatMap(r=>[r.account,r.toAccount]).concat((db.accountPrefs||[]).filter(x=>x.group!=='借款来源').map(x=>x.name),(db.accountBases||[]).map(x=>x.name),['支付宝余额','微信零钱','余额宝','现金'])))}</datalist>
 ${!move&&!original?field('商户 / 交易对方',input('商户','placeholder="选填"',snap['商户']))+field('项目',input('项目','placeholder="选填"',snap['项目'])):''}
 ${field('事项说明',input('备注','required placeholder="例如午餐、差旅垫付"',snap['备注']),true)}</div>
 <p class="hint">${cloud?'确认后将写入云端试用账本，与本机账本分开。请只填写银行卡尾号。':mode==='local'?'确认提交后记入正式账本，来源为手动记账。':'仅修改本页副本，不影响你的本机账本。'}</p>`,btn('close','取消','border')+submit('预览账单'),'manual');
}

let transfer=null;
function beginMerge(file){
 const src=file.review.notes,changes=[],conflicts=[],descriptions=[];
 for(const [id,a] of Object.entries(src)){
  if(!a.edit)continue;
  const dest=db.review.notes[id];
  if(!dest||!['row','batch','date','amount'].every(k=>dest[k]===a[k])||dest.stage!==a.stage||dest.stage==='已排除'||dest.summary!==a.summary){
    conflicts.push(id);continue;
  }
  if(dest.edit){
   if(!['status','purpose','category','note'].every(k=>a.edit[k]===dest.edit[k]))conflicts.push(id);
   continue;
  }
  const {status,purpose='',category='',note=''}=a.edit;
  if(!['已核对','待查','已标记'].includes(status)||![status,purpose,category,note].every(v=>typeof v==='string')){conflicts.push(id);continue}
  changes.push({id:Number(id),status,purpose,category,note});
  descriptions.push(`<p><b>${esc(id)} 号 · ${esc(dest.date)} · ${yuan(dest.amount)}</b><br>${esc([status,nameOf(purpose),category,note].filter(Boolean).join(' · '))}</p>`);
 }
 transfer={changes,version:db.review.version};
 panel('导回核对意见',`<div class="advice">可新增 ${changes.length} 条。只向核对单补充站点意见，不导入副本的收支，不覆盖现有意见。</div>${conflicts.length?`<div class="warn">跳过 ${conflicts.length} 条不匹配或已有不同意见的记录。审核编号 ${esc(conflicts.join('、'))}</div>`:''}<div class="merge">${descriptions.join('')||empty('没有可新增的核对意见')}</div>`,btn('close','取消','border')+(changes.length?submit('保存 '+changes.length+' 条意见'):''),'merge');
}
async function commitMerge(){
 if(!transfer?.changes.length)throw Error('请重新选择副本');
 db.review=await api('review',transfer);
 db.reviewRows.forEach(r=>r.review=db.review.notes[r.id]);transfer=null;selected.clear();dlg.close();draw();toast('核对意见已补入 Obsidian，未入账');
}

let pendingAction=null;
async function preview(payload){
 let pre=null,e=payload.entry;
 if(e){
  if(e['类型']==='支出'&&!e['支出用途'])throw Error('请选择支出用途');
  if(e['转出账户']&&e['转出账户']===e['转入账户'])throw Error('转入转出账户不能相同');
  if(e['原单']){
   const o=db.bank.get(e['原单']),limit=advantages(o)?o.outstanding:o.net;
   if(+e['金额']>limit/100)throw Error('超过原单可冲减的金额');
  }
 }
 if(live)pre=await api('preview',payload);
 pendingAction={pre,payload};
 const s=pre?.result;
 if(cloud&&s?.duplicate)return cloud.duplicate(e,s.duplicate);
 panel(e?'核对新增流水':'核对导入批次',e?detailLines(Object.entries(e).map(([k,v])=>[k,nameOf(v)]))+`<p class="advice">${cloud?(payload.confirmDuplicate?'已确认这是另一笔交易。提交后将记入云端试用账本。':'已在云端查重。提交后将记入云端试用账本。'):mode==='local'?'已经过账本查重。提交后会记入正式账本。':'仅保存在当前副本，离开前请导出。'}</p>`:
 detailLines([['目标库',payload.scope==='test'?'测试导入库':'正式导入库'],...Object.entries(s)])+'<p class="advice">新增记录先进入待审核，不计入正式收支。已有的对话核对单不会被覆盖。</p>',
 btn('editBack','返回修改','border')+(e||s['新增待审核']?submit(e?(live?'确认记账':'保存到副本'):'导入待审核库'):'<span>没有新增记录</span>'),'commit');
}
function localAdd(e){
 const k=e['类型'],amount=Math.round(100*Number(e['金额'])),ad=e['支出用途']==='公司代报销',id='N-'+Date.now(),original=db.bank.get(e['原单']);
 const entry={id,date:e['日期'],time:e['时间']||'',kind:k,amount,net:['收入','支出'].includes(k)?amount:0,outstanding:ad?amount:0,category:e['一级分类']||'',sub:e['二级分类']||'',purpose:e['支出用途']||'',account:e['账户']||e['转出账户'],toAccount:e['转入账户']||'',party:e['商户']||'',memo:e['备注'],project:e['项目']||'',source:'手动记账',original:e['原单']||''};
 if(original){
  if(k==='退款')original.net-=amount;
  if(advantages(original))original.outstanding-=amount;
 }
 db.ledger.push(entry);bindData(db);
}
function importForm(){
 panel('导入账单',`<div class="fields">${field('导入位置',select('scope',[['test','测试导入库'],['live','正式导入库']],'test','导入位置'),true)}
 ${field('账单文件','<input type="file" name="file" accept=".xlsx,.csv" required>',true)}</div><p class="hint">支持微信支付 XLSX 或支付宝原始 CSV，最大 10 MB。文件在本机解析。先查重，预览后才保存到独立导入库。</p>`,btn('close','取消','border')+submit('预览导入'),'import');
}
function errorMsg(err){
 if(cloud&&err.name==='AbortError')return;
 if(dlg.open){const div=dlg.querySelector('.error');div.textContent=err.message;div.scrollIntoView({block:'nearest'})}
 else toast(err.message);
}
let dirty=false,unsaved=false,busy=false;
function exitOk(){return !dirty||confirm('尚有未保存的修改，确定放弃吗？')}
async function doSubmit(form,next=false){
 if(busy)return;
 const data=Object.fromEntries(new FormData(form)),typ=form.dataset.purpose;
 busy=true;
 form.querySelectorAll('button').forEach(b=>b.disabled=true);
 try{
  if(typ==='account')saveAccount(data);
  if(typ==='merge')await commitMerge();
  if(typ==='manual')await preview({action:'manual',entry:Object.fromEntries(Object.entries(data).filter(([,v])=>v.trim()))});
  if(cloud&&typ==='duplicate')await preview({...pendingAction.payload,confirmDuplicate:true});
  if(typ==='import'){
   const f=data.file;if(f.size>10485760||!/\.(csv|xlsx)$/i.test(f.name))throw Error('请选择 10 MB 以内的 CSV 或 XLSX 文件');
   const file=await new Promise((resolve,reject)=>{const fr=new FileReader();fr.onload=()=>resolve(fr.result.split(',')[1]);fr.onerror=()=>reject(Error('文件读取失败'));fr.readAsDataURL(f)});
   await preview({action:'import',scope:data.scope,filename:f.name,format:/\.csv$/i.test(f.name)?'alipay':'wechat',file});
  }
  if(typ==='commit'){
   const {pre,payload}=pendingAction;
   let result;
   if(cloud){
    if(pre.result?.duplicate||!pre.ticket)throw Error('请先重新预览。');
    result=await api('commit',{ticket:pre.ticket});
    if(!result.saved)throw Error('尚未确认记账结果，请刷新后核对。');
    dlg.close();dirty=false;pendingAction=null;
    if(!await cloud.afterCommit())return;
   }else if(mode==='local'){
    result=await api('commit',{ticket:pre.ticket});
    dlg.close();pendingAction=null;bindData(await api('data'));
   }else{localAdd(payload.entry);unsaved=true}
   if(payload.entry){span=payload.entry['日期'].slice(0,span.length);navigate('rows');toast(cloud?'已保存到云端试用账本':mode==='local'?'已保存到正式账本':'已添加到本页副本')}
   else{navigate('inbox');toast(result.warning||'已导入 '+result['新增待审核']+' 笔待审核记录')}
  }
  if(typ==='review'||typ==='bulk'){
   if(!data.status)throw Error('请选择核对状态');
   if(data.status!=='清除'&&data.category.length>80)throw Error('分类最多 80 个字');
   const changes=reviewFormIds.map(id=>({id,...data}));
   if(mode==='local')db.review=await api('review',{version:db.review.version,changes});
   else{for(const id of reviewFormIds)db.review.notes[id].edit=data.status==='清除'?null:{...data};unsaved=true}
   db.reviewRows.forEach(r=>r.review=db.review.notes[r.id]);selected.clear();draw();
   if(next&&pos<activeList.length-1){pos++;card()}else dlg.close();
   toast(mode==='local'?'核对意见已保存，未入账':'意见已留在本页副本');
  }
  dirty=false;
 }catch(e){errorMsg(e)}
 finally{busy=false;form.querySelectorAll('button').forEach(b=>b.disabled=false)}
}


function refreshPart(){
 const a=document.activeElement,focus=a?.name==='q',cursor=focus?a.selectionStart:0;
 stage();
 if(focus){const q=$('input[name=q]');q?.focus({preventScroll:true});q?.setSelectionRange(cursor,cursor)}
}
function exportBills(){
 if(hiddenMoney)return toast('请先显示金额再导出');
 exportRows([['编号','日期','时间','类型','金额(元)','收支净额(元)','分类','子分类','用途','商户','账户','转入账户','项目','备注','来源','关联原单'],...showRows.map(r=>[r.id,r.date,r.time,r.kind,(r.amount/100).toFixed(2),(r.net/100).toFixed(2),r.category,r.sub,nameOf(r.purpose),r.party,r.account,r.toAccount,r.project,r.memo,r.source,r.original])]);
}
async function act(command){
 const [k,v,other]=command.split(':');
 if(busy)return;
 if(dlg.open&&k!=='saveNext'&&!exitOk())return;
 dirty=false;
 switch(k){
 case 'logout':if(cloud)await cloud.logout();break;
 case 'nav':navigate(v);break;
 case 'keep':case 'forget':await deviceAction(k);break;
 case 'acct':case 'accEdit':case 'acctScope':case 'accBack':case 'accOpen':case 'acctGroup':case 'accReset':case 'accCSV':portfolioAction(k,v);break;
 case 'menu':document.body.classList.toggle('open');break;
 case 'hide':hiddenMoney=!hiddenMoney;draw();break;
 case 'refresh':if(cloud){await cloud.refresh();break}
   if(mode!=='local'){draw();toast('当前为本地副本，需重新选择文件来更新数据');break}
   bindData(await api('data'));selected.clear();batch=null;draw();toast('已读取最新账本');break;
 case 'kind':navigate('rows',{kind:v});break;
 case 'trend':trend=v;stage();break;
 case 'point':{
  const p=span+'-'+v.padStart(2,'0');
  const filters={kind:trend==='支出'?'净支出':'收入'};
  if(span.length===4)span=p;else filters.date=p;
  navigate('rows',filters);break;
 }
 case 'by':groupBy=v;stage();break;
 case 'allcats':if(view!=='pie'){groupBy='category';navigate('pie')}$('#ranks')?.scrollIntoView({behavior:'smooth'});break;
 case 'filter':navigate('rows',{[v]:other,kind:'净支出'});break;
 case 'review':navigate('check',{state:v==='待查'&&!reviewCounts()['待查']?'已标记':v});break;
 case 'state':filters={state:v};pageno=1;selected.clear();stage();break;
 case 'sel':selected=new Set(showRows.filter(r=>r.review&&r.status==='待审核'&&!db.review.warning).map(r=>r.id));stage();break;
 case 'clear':selected.clear();stage();break;
 case 'reset':filters={};pageno=1;selected.clear();stage();break;
 case 'export':exportBills();break;
 case 'page':pageno+=Number(v);stage();window.scrollTo(0,0);break;
 case 'batch':batch=db.batches[Number(v)];filters={};pageno=1;selected.clear();stage();window.scrollTo(0,0);break;
 case 'back':navigate('inbox');break;
 case 'bill':bill(v);break;
 case 'card':startCards(v);break;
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
 case 'new':manual();break;
 case 'credit':manual('退款',v);break;
 case 'repay':manual('报销回款',v);break;
 case 'editBack':{
  const e=pendingAction.payload.entry;
  e?manual(e['类型'],e['原单'],e):importForm();break;
 }
 case 'merge':if(live)$('#file').click();break;
 case 'load':if(live){toast('本机账本始终连接 SQLite，副本请在私有站点打开');break}$('#file').click();break;
 case 'import':importForm();break;
 case 'demo':case 'blank':
  if(cloudBuild)return;
  if(unsaved&&!confirm('离开将丢失当前副本的未导出修改。确定继续吗？'))return;
  mode=k;bindData(k==='demo'?demoData():{ledger:[],imports:[],batches:[],review:{notes:{},warning:''},warnings:[]});unsaved=false;setDefault();navigate(k==='blank'?'wallet':'home');break;
 case 'snapshot':
  if(cloud&&hiddenMoney)return toast('请先显示金额再导出');
  snapshot();unsaved=false;toast('已导出，请妥善保管账本副本');break;
 case 'retry':await load();break;
 }
}
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-go]');if(!b||e.target.closest('input,select,textarea,label,.tick'))return;
 $('#tip').hidden=true;act(b.dataset.go).catch(errorMsg);
});
root.addEventListener('input',e=>{
 if(e.target.name!=='q')return;
 filters.q=e.target.value;selected.clear();pageno=1;refreshPart();
});
root.addEventListener('change',e=>{
 const t=e.target;
 if(t.name==='period'){span=t.value;filters=view==='wallet'?filters:{};pageno=1;draw()}
 else if(t.name==='row'){if(t.checked)selected.add(+t.value);else selected.delete(+t.value);stage()}
 else if(t.matches('select')){filters[t.name]=t.value;pageno=1;selected.clear();stage()}
});
dlg.addEventListener('change',e=>{
 if(e.target.name==='类型'){const prev=Object.fromEntries(new FormData($('#panel')));manual(e.target.value,'',prev)}
});
dlg.addEventListener('input',()=>dirty=true);
dlg.addEventListener('cancel',e=>{if(busy||!exitOk())e.preventDefault()});
dlg.addEventListener('close',()=>{dirty=false;pendingAction=null});
dlg.addEventListener('submit',e=>{e.preventDefault();doSubmit(e.target)});
dlg.addEventListener('click',e=>{if(e.target===dlg&&e.clientX<dlg.getBoundingClientRect().left)act('close')});
document.addEventListener('keydown',e=>{
 if(dlg.open&&e.ctrlKey&&e.key==='ArrowDown'&&['review','card'].includes($('#panel')?.dataset.purpose)){e.preventDefault();act('next')}
 else if(e.key==='Enter'&&e.target.matches('tr[data-go]'))act(e.target.dataset.go);
 else if(e.key==='Escape')document.body.classList.remove('open');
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
window.addEventListener('beforeunload',e=>{if(unsaved||dirty){e.preventDefault();e.returnValue=''}});
$('#file').onchange=async e=>{
 if(cloudBuild)return;
 const f=e.target.files[0];e.target.value='';
 if(!f)return;
 if(unsaved&&!confirm('确定放弃本页未导出的修改吗？'))return;
 try{
  if(f.size>24000000)throw Error('文件过大');
  const t=await f.text(),md=/\.md$/i.test(f.name);
  const obj=md?readMarkdown(t):checkSnapshot(JSON.parse(t));
  if(live){if(obj.demo||obj.review.version==='demo')throw Error('示例账本不能导回');beginMerge(obj);return}
  bindData(obj);mode=md?'md':obj.demo||obj.review.version==='demo'?'demo':'snapshot';
  unsaved=false;setDefault();navigate(md?'check':view==='wallet'?'wallet':'home');toast('文件已在本页打开');
 }catch(err){toast(err instanceof SyntaxError?'无法识别此文件':err.message)}
};
async function load(){
 if(cloudBuild){
  if(cloud)return cloud.start();
  root.textContent='云端组件未能加载，请刷新页面。';
  return;
 }
 try{
  let data;
  if(live)data=await api('data');
  else{
   try{
    const saved=await deviceBook('read');
    if(saved){data=checkSnapshot(saved);kept=true;mode=data.demo?'demo':'snapshot'}
   }catch{toast('未能读取设备副本，请打开账本文件')}
   if(!data)data={ledger:[],imports:[],batches:[],review:{notes:{},warning:''},warnings:[]};
  }
  bindData(data);setDefault();draw();
 }catch(e){root.innerHTML=`<div class="loading">${esc(e.message)}${btn('retry','重试','primary')}</div>`}
}
load();
