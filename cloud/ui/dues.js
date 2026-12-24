'use strict';
// One 往来单 is one receivable/payable balance against one person or
// organization. The first version derives it from the three existing sources
// (company advances, loans, legacy 往来款 accounts). A 往来单 can link many
// ledger rows; settled ones collapse out of the default view without deleting
// any history.

const DUE_DIRECTIONS={receivable:'应收',payable:'应付',internal:'本人跨账本',other:'他人往来',settled:'已结清'};
const DUE_KINDS={advance:'报销垫付',loan:'借还款',legacy:'历史往来款'};

function dueAdvanceClaims(){
 return db.ledger.filter(advantages).map(r=>{
  const principal=Math.max(0,r.net);
  const outstanding=Math.max(0,Number.isFinite(r.outstanding)?r.outstanding:principal);
  return {
   key:'advance:'+r.id,kind:'advance',direction:'receivable',party:claimCompany(r)||'待确认',partyKind:'组织',
   nature:'报销垫付',date:r.date,principal,settled:Math.max(0,principal-outstanding),outstanding,
   status:outstanding>0?'open':'settled',legacy:false,srcId:r.id,
   records:db.ledger.filter(x=>x.id===r.id||x.original===r.id).sort(compareDate)
  };
 });
}

function dueLoanClaims(){
 return loanRegister(db.ledger).map(({row:r,payments,repaid,left})=>{
  let direction='other',party='';
  if(r.fromOwner==='本人'&&r.toOwner==='本人'){direction='internal';party='本人跨账本';}
  else if(r.fromOwner==='本人'){direction='receivable';party=r.toOwner||r.toAccount||'';}
  else if(r.toOwner==='本人'){direction='payable';party=r.fromOwner||r.account||'';}
  else {party=uniq([r.fromOwner,r.toOwner]).join(' → ');}
  return {
   key:'loan:'+r.id,kind:'loan',direction,party:party||'待确认',partyKind:'个人',
   nature:'借款',date:r.date,principal:r.amount,settled:repaid,outstanding:left,
   status:left>0?'open':'settled',legacy:false,srcId:r.id,
   records:[r,...payments].sort(compareDate)
  };
 });
}

function dueLegacyClaims(){
 const list=accountBook(db,'',chinaDay()).list.filter(a=>a.group==='往来款'&&!a.unposted);
 return list.map(a=>{
  const net=a.income-a.out,unbalanced=Math.abs(net),marked=a.status==='settled';
  const outstanding=marked?0:unbalanced;
  const records=db.ledger.filter(r=>r.account===a.name||r.toAccount===a.name).sort(compareDate);
  return {
   key:'legacy:'+a.name,kind:'legacy',direction:net>0?'receivable':net<0?'payable':'settled',
   party:a.owner||a.name.replace(/^往来款·/,''),partyKind:a.partyKind||'',
   nature:'往来款余额',date:records[0]?.date||'',principal:unbalanced,settled:marked?unbalanced:0,outstanding,
   status:marked||net===0?'settled':'open',legacy:true,srcId:a.name,records
  };
 });
}

// The server's /api/data includes claims computed by the same rules. Keep the
// local derivation as a fallback for cached pages and older mock fixtures.
function localDueClaims(){return [...dueAdvanceClaims(),...dueLoanClaims(),...dueLegacyClaims()]}
function dueClaims(){return Array.isArray(db.claims)?db.claims:localDueClaims()}

function dueTotals(list){
 const open=list.filter(x=>x.status==='open'),rec=open.filter(x=>x.direction==='receivable'),pay=open.filter(x=>x.direction==='payable');
 return {receivable:sumRows(rec,'outstanding'),payable:sumRows(pay,'outstanding'),recCount:rec.length,payCount:pay.length,
  settled:list.length-open.length,open:open.length};
}

function dueParties(list){
 const map=new Map();
 for(const c of list){
  if(c.status!=='open'||!['receivable','payable'].includes(c.direction))continue;
  if(!map.has(c.party))map.set(c.party,{name:c.party,kind:c.partyKind||'',receivable:0,payable:0,count:0});
  const p=map.get(c.party);p.count++;
  if(!p.kind&&c.partyKind)p.kind=c.partyKind;
  if(c.direction==='receivable')p.receivable+=c.outstanding;else p.payable+=c.outstanding;
 }
 return [...map.values()].sort((a,b)=>(b.receivable+b.payable)-(a.receivable+a.payable)||a.name.localeCompare(b.name,'zh-CN'));
}

function dueTable(rows){
 const header=['往来对象','方向','性质','发生日','本金','已结清','未结清'];
 const body=rows.map(c=>`<tr tabindex="0" data-go="dueShow:${encodeURIComponent(c.key)}">
 <td><div class="subject"><div><strong>${esc(c.party)}</strong><small>${esc(c.partyKind||'')}${c.legacy?'历史往来款账户':''}</small></div></div></td>
 <td>${tag(DUE_DIRECTIONS[c.direction]||'') }</td>
 <td>${esc(c.nature)}</td>
 <td class="muted">${esc(c.date||'—')}</td>
 <td class="num">${c.principal?yuan(c.principal):'—'}</td>
 <td class="num">${c.legacy?'—':yuan(c.settled)}</td>
 <td class="num">${c.outstanding?yuan(c.outstanding):tag('已结清','green')}</td></tr>`).join('');
 return `<div class="tablewrap"><table class="due-table"><thead><tr>${header.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function duePage(){
 const all=dueClaims(),state=filters.state||'open',t=dueTotals(all);
 const counts={open:all.filter(x=>x.status==='open').length,settled:all.filter(x=>x.status==='settled').length,all:all.length};
 const parties=uniq(all.map(c=>c.party)).sort((a,b)=>a.localeCompare(b,'zh-CN'));
 const partyRows=dueParties(all);
 const list=all.filter(c=>(state==='all'||c.status===state)&&(!filters.kind||c.kind===filters.kind)&&(!filters.direction||c.direction===filters.direction)&&(!filters.party||c.party===filters.party)&&matches(filters.q,c.party,c.nature,c.srcId,c.date));
 const dirs=Object.entries(DUE_DIRECTIONS).filter(([k])=>all.some(c=>c.direction===k));
 const kinds=Object.entries(DUE_KINDS).filter(([k])=>all.some(c=>c.kind===k));
 return `<div class="tiles due-tiles">
 <article><span>应收待结清</span><strong>${yuan(t.receivable)}</strong><small>${t.recCount} 张往来单</small></article>
 <article><span>应付待结清</span><strong>${yuan(t.payable)}</strong><small>${t.payCount} 张往来单</small></article>
 <article><span>已结清往来单</span><strong>${t.settled} 张</strong><small>默认折叠，可展开查看</small></article></div>
 ${partyRows.length?`<article class="content due-parties"><div class="cardtitle"><h2>往来对象</h2>${tag(partyRows.length+' 个待结清对象','green')}</div>
 <div class="due-party-list">${partyRows.map(p=>`<button class="due-party" data-go="dueParty:${encodeURIComponent(p.name)}" aria-pressed="${filters.party===p.name}">
  <span class="due-party-name"><strong>${esc(p.name)}</strong><small>${esc(p.kind||'对象类型未设')} · ${p.count} 张往来单</small></span>
  <span class="due-party-money">${p.receivable?`<em class="due-receivable">应收 ${yuan(p.receivable)}</em>`:''}${p.payable?`<em class="due-payable">应付 ${yuan(p.payable)}</em>`:''}</span></button>`).join('')}</div>
 <p class="hint">按往来对象汇总未结清金额；应收和应付分开列示。点对象只看它的往来单。</p></article>`:''}
 <article class="content due-list"><div class="cardtitle"><h2>往来单</h2><span>${list.length?btn('dueExport','导出往来单','link','file'):''} ${tag('应收 '+t.recCount+' · 应付 '+t.payCount,'green')}</span></div>
 <div class="states">${[['open','待结清'],['settled','已结清'],['all','全部']].map(([k,label])=>tab('dueState:'+k,label+' '+counts[k],state===k)).join('')}</div>
 <div class="filters">${search('搜索对象、性质或原单')}${parties.length>1?pick('party','全部对象',parties):''}${kinds.length>1?pick('kind','全部来源',kinds):''}${dirs.length>1?pick('direction','全部方向',dirs):''}${btn('reset','重置','link')}</div>
 <div class="subbar">${list.length?list.length+' 张往来单 · '+uniq(list.map(x=>x.party)).length+' 个对象':'没有符合条件的往来单'}　<span>往来单与交易是多对多关系，已结清只折叠、不删除历史</span></div>
 ${pages(list,dueTable)}</article>`;
}

function dueShow(encoded){
 const key=decodeURIComponent(encoded);
 const c=dueClaims().find(x=>x.key===key);
 if(!c)return toast('往来单已更新，请刷新。');
 const lines=(c.records||[]).map(r=>{
  const subject=uniq([labelBill(r),cleanMemo(r.memo)]).join(' · ');
  return btn('bill:'+r.id,`${r.date} · ${r.kind}${r.transferMode?' · '+r.transferMode:''} · ${subject} · ${yuan(r.amount)}`,'related');
 }).join('');
 const overview=[['方向',DUE_DIRECTIONS[c.direction]],['对象',(c.partyKind?c.partyKind+' · ':'')+c.party],['性质',c.nature],
  ['发生日期',c.date||'—'],['本金',c.principal?yuan(c.principal):'—'],['已结清',c.legacy?'—':yuan(c.settled)],['未结清',c.outstanding?yuan(c.outstanding):'人民币 0 元']];
 panel('往来单',`<div class="dhero"><span>${esc(DUE_DIRECTIONS[c.direction]||'')} · ${esc(c.nature)}</span><strong>${yuan(c.outstanding)}</strong><h3>${esc(c.party)}</h3>${tag(c.status==='settled'?'已结清':'待结清',c.status==='settled'?'green':'amber')}</div>`+
  detailLines(overview)+`<h3>关联交易（${(c.records||[]).length}）</h3><div class="due-records">${lines||empty('暂无关联交易')}</div>
  <p class="hint">同一张往来单可以关联多笔交易：原始发生、每次回款/还款、退款冲减都在这里；点击任一交易查看详情。</p>`,btn('close','关闭','soft'));
}

function exportDues(){
 if(hiddenMoney)return toast('请先显示金额再导出');
 const money=v=>(v/100).toFixed(2);
 exportRows([['往来单编号','来源','方向','往来对象','对象类型','性质','发生日','本金(元)','已结清(元)','未结清(元)','状态','关联交易编号'],
 ...showRows.map(c=>[c.key,c.kind,DUE_DIRECTIONS[c.direction]||'',c.party,c.partyKind||'',c.nature,c.date||'',
  money(c.principal||0),money(c.settled||0),money(c.outstanding||0),c.status==='settled'?'已结清':'待结清',
  (c.records||[]).map(r=>r.id).join(' ')])]);
}
