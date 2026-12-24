'use strict';
// The original advance owns the attribution, including for cross-month credits.
function claimCompany(r){
 const original=r.original?db.bank.get(r.original):r;
 return original&&advantages(original)?original.company||'待确认':'';
}
function claimOptions(){
 return uniq([...db.ledger.filter(advantages).map(r=>r.company),
  ...db.reviewRows.map(r=>r.review?.edit?.company)]).sort((a,b)=>a.localeCompare(b,'zh-CN'));
}
function companyField(key,value='',visible=true,required=true){
 return `<div class="wide company-field" ${visible?'':'hidden'}><label>报销公司${required?'':'（选填）'}
 <input type="text" maxlength="80" list="claim-names" name="${key}" value="${esc(value)}"
 placeholder="选择已有公司或输入公司名称" autocomplete="off" ${required?'required':''} ${visible?'':'disabled'}></label>
 <datalist id="claim-names">${claimOptions().map(n=>opt(n,n)).join('')}</datalist></div>`;
}
function toggleCompany(purpose){
 const block=dlg.querySelector('.company-field');
 if(!block)return;
 block.hidden=purpose!=='公司代报销';
 block.querySelector('input').disabled=block.hidden;
}
function claimTotals(rows){
 const net=sumRows(rows,'net'),open=sumRows(rows,'outstanding');
 return {count:rows.length,net,paid:net-open,open};
}
function claimGroups(arr){
 const buckets=new Map();
 for(const r of arr){
  const k=claimCompany(r);
  if(!buckets.has(k))buckets.set(k,[]);
  buckets.get(k).push(r);
 }
 const groups=[...buckets].map(([name,rows])=>({name,...claimTotals(rows)}));
 groups.sort((a,b)=>(a.name==='待确认')-(b.name==='待确认')||b.open-a.open||a.name.localeCompare(b.name,'zh-CN'));
 return [{name:'',...claimTotals(arr)},...groups];
}
function companySummary(groups){
 const unknown=groups.find(g=>g.name==='待确认');
 return `<article class="claim-summary content">
 <div class="cardtitle"><h2>公司汇总</h2>${unknown?btn('claimPending',unknown.count+' 笔待确认公司','claim-pending','flag'):tag((groups.length-1)+' 家公司','green')}</div>
 <div class="claim-line claim-head"><span>报销公司</span><span>垫付净额</span><span>已报销</span><span>待报销</span></div>
 ${groups.map((g,i)=>`<button class="claim-line claim-group" data-go="claimGroup:${i}" aria-pressed="${g.name===(filters.company||'')}">
 <span class="claim-org"><i>${icon(!i?'layers':g.name==='待确认'?'flag':'office',18)}</i><span><b title="${esc(g.name||'全部公司')}">${esc(g.name||'全部公司')}</b><small>${g.count} 笔</small></span></span>
 <span>${yuan(g.net)}</span><span>${yuan(g.paid)}</span><strong>${yuan(g.open)}</strong></button>`).join('')}
 <p class="hint">按垫付日期统计，垫付净额已扣除商户退款。点击公司查看对应明细。</p></article>`;
}
function claimTable(rows){
 return table(['','垫付事项','报销公司 / 项目','垫付净额','已报销','待报销'],rows.map(r=>{
  const org=claimCompany(r),project=r.project||'未填项目';
  return `<tr tabindex="0" data-go="bill:${esc(r.id)}">
  <td class="tick"><input type="checkbox" name="claimRow" value="${esc(r.id)}" aria-label="选择 ${esc(r.date)} ${esc(labelBill(r))}" ${selected.has(r.id)?'checked':''}></td>
  <td><div class="subject"><div><strong title="${esc(labelBill(r))}">${esc(labelBill(r))}</strong><small>${esc(r.date)} · ${esc(catLeaf(r)||r.source)}</small>
  <small class="claim-compact">${esc(org)} · ${esc(project)}</small></div></div></td>
  <td><button class="claim-change ${r.company?'':'undecided'}" data-go="claimEdit:${esc(r.id)}" title="修改报销公司 · ${esc(org)}"><span>${esc(org)}</span>${icon('edit',13)}</button><small title="${esc(project)}">${esc(project)}</small></td>
  <td>${yuan(r.net)}</td><td>${yuan(r.net-r.outstanding)}</td>
  <td class="num">${r.outstanding?yuan(r.outstanding):tag('已结清','green')}</td></tr>`;
 }).join(''),'claim-table');
}
let claimNames=[],claimIds=[];
function advances(a){
 const arr=a.filter(advantages),groups=claimGroups(arr);
 claimNames=groups.map(g=>g.name);
 if(filters.company&&!claimNames.includes(filters.company))delete filters.company;
 const rows=arr.filter(r=>fmatch('company',claimCompany(r))&&matches(filters.q,r.party,r.memo,r.project,claimCompany(r),pathText(r),r.id)&&fmatch('state',r.outstanding?'待报销':'已结清'));
 const {open}=claimTotals(rows);
 return companySummary(groups)+`<article class="content claim-items">
  <div class="cardtitle"><h2>垫付明细</h2>${btn('dueFrom:advance','按往来单查看','link')}${rows.length?btn('claimExport','导出明细','link','file'):''}</div>
 <div class="filters">${search('搜索公司、项目或商户')}${pick('company','全部公司',claimNames.slice(1).map(s=>[s,s]))}${pick('state','全部进度',['待报销','已结清'])}${btn('reset','重置','link')}</div>
 <div class="subbar claim-selection">${rows.length?btn(selected.size===rows.length?'clear':'claimAll',selected.size===rows.length?'清空选择':'全选结果','link'):''}
 ${selected.size?btn('claimEdit','批量设置公司 · '+selected.size+' 笔','action'):''}
 <span>${rows.length} 笔 · 待报销 ${yuan(open)}</span></div>
 ${pages(rows,claimTable)}</article>`;
}
function selectCompany(name){
 filters={company:name};pageno=1;selected.clear();stage();
}
function editCompany(id){
 const rows=id?[db.bank.get(id)]:showRows.filter(r=>selected.has(r.id));
 if(!rows.length||rows.some(r=>!r||!advantages(r)))return toast('请先选择垫付原单');
 claimIds=rows.map(r=>r.id);
 const names=uniq(rows.map(claimCompany)),known=rows.some(r=>r.company);
 const prev=names.length===1?rows[0].company||'':'';
 const detail=rows.map(r=>`<p>${esc(r.date)} · ${esc(claimCompany(r))} · ${esc(labelBill(r))} · ${yuan(r.net)}</p>`).join('');
 panel(rows.length===1?'设置报销公司':'批量设置报销公司',
 `<div class="claim-preview">${rows.length===1?detail:`<details><summary>核对 ${rows.length} 笔原单 · 净额 ${yuan(sumRows(rows,'net'))}</summary>${detail}</details>`}</div>
 <div class="fields">${companyField('company',prev)}</div>
 ${known?'<label class="confirmExtra"><input type="checkbox" name="unassign">清除公司归属，移至「待确认」</label>':''}
 <p class="hint">${names.length>1?'所选原单分属不同分组，保存后将统一归到同一公司。':''}关联的退款和报销回款会一并更新。项目、账户和金额保持不变。</p>`,
 btn('close','取消','border')+submit('保存公司归属'),'company');
}
async function saveClaimCompany(data){
 const name=data.unassign?'':data.company?.trim();
 if(!data.unassign&&!name)throw Error('请填写报销公司。');
 if(claimIds.every(id=>(db.bank.get(id).company||'')===name))throw Error('公司归属没有变化。');
 const n=claimIds.length;
 await commitChange('company',{ids:claimIds,company:name});
 if(view==='brief'&&filters.company)filters.company=name||'待确认';
 dlg.close();draw();toast('已更新 '+n+' 笔垫付的公司归属');
}
function exportClaims(){
 if(hiddenMoney)return toast('请先显示金额再导出');
 const amount=v=>(v/100).toFixed(2);
 exportRows([['报销公司','项目','垫付日期','事项','商户','原额(元)','商户退款(元)','垫付净额(元)','已报销(元)','待报销(元)','状态','扣款账户','来源','原单编号'],
 ...showRows.map(r=>[claimCompany(r),r.project,r.date,r.memo,r.party,amount(r.amount),amount(r.amount-r.net),amount(r.net),amount(r.net-r.outstanding),amount(r.outstanding),r.outstanding?'待报销':'已结清',r.account,r.source,r.id])]);
}
