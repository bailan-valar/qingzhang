'use strict';

// Roll each category up once, starting with leaves. Direct and descendant
// postings stay distinct, even if a parent has transactions of its own.
function statBreakdown(categories,rows,kind,id=''){
 const nodes=new Map();
 const add=(id,parentId,name)=>nodes.set(id,{id,parentId,name,children:[],count:0,total:0,own:0,ownCount:0});
 add('','','');
 for(const n of categories)if(n.kind===kind)add(n.id,n.parentId,n.name);
 for(const node of nodes.values())if(node.id)nodes.get(node.parentId).children.push(node);
 const root=nodes.get(''),current=nodes.get(id)||root;
 const include=kind==='收入'?income:cash;
 for(const r of rows){
  if(!include(r)||!(r.net>0))continue;
  const n=nodes.get(r.categoryId)||root;
  n.own+=r.net;n.ownCount++;
 }
 const order=[root];
 for(const n of order)for(const child of n.children)order.push(child);
 for(let i=order.length-1;i>=0;i--){
  const n=order[i];
  n.total+=n.own;n.count+=n.ownCount;
  if(n.id){
   const parent=nodes.get(n.parentId);
   parent.total+=n.total;parent.count+=n.count;
  }
 }
 const path=[];
 for(let n=current;n.id;n=nodes.get(n.parentId))path.push(n);
 const items=current.children.filter(n=>n.count).map(n=>({
  name:n.name,count:n.count,total:n.total,action:(n.children.length?'statNode:':'statRows:')+n.id
 }));
 if(current.ownCount)items.push({
  name:current.id?'直接记在本级':'未分类',count:current.ownCount,total:current.own,
  action:current.id?'statDirect:'+current.id:''
 });
 items.sort((a,b)=>b.total-a.total);
 return {path:path.reverse(),id:current.id,total:current.total,count:current.count,items};
}
function statTrail(path,kind){
 const last=path.at(-1);
 if(!last)return '';
 const scoped=kind==='支出'?bookScope():selectedBooks.size?(singleBook()||'已选 '+selectedBooks.size+' 本'):'';
 const crumbs=[{id:'',name:scoped||'全部'+kind},...path];
 return `<div class="stat-trail">
  ${btn('statNode:'+last.parentId,'上一级','action')}
  <div class="stat-ancestors"><nav dir="ltr" aria-label="统计分类路径">${crumbs.map(n=>n===last?
   `<b aria-current="location" title="${esc(n.name)}">${esc(n.name)}</b>`:
   `<button data-go="statNode:${esc(n.id)}" title="${esc(n.name)}">${esc(n.name)}</button>${icon('down',14)}`).join('')}</nav></div>
 </div>`;
}
function statComposition(summary,label){
 const {items,count,total}=summary;
 if(!items.length)return empty('所选期间没有'+label+'记录');
 let offset=0,circles='',lines='';
 for(const [i,g] of items.entries()){
  const color=palette[i]||`hsl(${(i*137)%360} 47% 58%)`;
  const share=g.total*100/total,gap=items.length===1?0:Math.min(share*.14,.55);
  circles+=`<circle cx="60" cy="60" r="51" fill="none" stroke="${color}" stroke-width="11" pathLength="100" stroke-dasharray="${share-gap} ${100-share+gap}" stroke-dashoffset="${-offset}"/>`;
  offset+=share;
  const drill=g.action.startsWith('statNode:');
  const title=g.name+(g.action?(drill?' · 查看下级分类':' · 查看明细'):'');
  const element=g.action?'button':'div';
  lines+=`<${element} class="stat-line" ${g.action?`data-go="${esc(g.action)}"`:''} title="${esc(title)}">
    <span class="stat-name">${dot(color)}<span>${esc(g.name)}</span></span>
    <small>${g.count} 笔</small>
    <span class="bar" aria-hidden="true"><i style="width:${share}%;background:${color}"></i></span>
    <span class="stat-share">${share<.1?'&lt;0.1':share.toFixed(1)}%</span>
    <b>${yuan(g.total)}</b>
    ${g.action?`<i class="stat-go ${drill?'drill':''}" aria-label="${drill?'查看下级分类':'查看明细'}">${icon(drill?'down':'rows',16)}</i>`:''}
  </${element}>`;
 }
 return `<div class="stat-composition">
   <div class="stat-circle"><svg viewBox="0 0 120 120" aria-hidden="true"><g transform="rotate(-90 60 60)">${circles}</g></svg>
   <div><small>${label}合计</small><strong>${yuan(total)}</strong><small>${count} 笔</small></div></div>
   <div class="stat-lines">${lines}</div></div>`;
}
function stats(a){
 const incoming=groupBy==='income',kind=incoming?'收入':'支出',label=incoming?'收入':'净支出';
 // Always respect the global book scope, even when the selected books have
 // no income. Falling back to every book would show other books' money.
 const rows=bookRows(a);
 const summary=statBreakdown(db.categories,rows,kind,filters.statNode);
 const modes=[['category','支出分类'],['income','收入分类']];
 const scopeName=singleBook()||(selectedBooks.size?'已选 '+selectedBooks.size+' 本':'');
 const heading=summary.path.at(-1)?.name||(incoming?(scopeName?scopeName+'收入构成':'收入构成'):selectedBooks.size?bookScope()+'构成':'支出构成');
 return `<div class="bk-stats-header"><div class="switches tabs stat-modes">${modes.map(([key,name])=>tab('statMode:'+key,name,key===groupBy)).join('')}</div></div>
 <article class="stat-panel" id="ranks">
 ${statTrail(summary.path,kind)}
 <div class="cardtitle"><h2>${esc(heading)}</h2>${summary.count?btn('statRows:'+summary.id,'查看明细','link','rows'):''}</div>
 ${statComposition(summary,label)}
 <p class="hint">${incoming?(selectedBooks.size?'仅含所选账本的收入。未指定账本的收入请查看全部账本。':'全部收入含记为收支的转入款。借还、内部转账、退款和报销回款不计入收入。'):'按原消费日期扣除退款。记为收支的转出款计入支出，借还、内部转账和公司垫付单列。'}</p>
 </article>${trendPanel(rows)}`;
}
function categoryStatsAction(k,v){
 if(k==='statMode'){
  multiSelecting=false;groupBy=v;trend=v==='income'?'收入':'支出';delete filters.statNode;
 }else if(k==='statNode'){
  filters.statNode=v;
 }else{
  const params={kind:groupBy==='income'?'收入':'净支出'};
  if(v)params.categoryId=v;
  if(k==='statDirect')params.direct=true;
  navigate('rows',params);return;
 }
 stage();
 const panel=$('#ranks');
 if(panel&&panel.getBoundingClientRect().top<0)panel.scrollIntoView({block:'start'});
}
