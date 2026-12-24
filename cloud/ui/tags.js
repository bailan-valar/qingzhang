'use strict';
// Hierarchical bill tags. All traversals and counts are iterative so depth is
// bounded only by the workspace, not by a fixed UI level.
let indexedTagBook=null,indexedTagScope='',tagIndexCache=null,tagOpen=null,tagAssignIds=[];
function tagIndex(){
 const scopeKey=[...selectedBooks].join('\u001f');
 if(indexedTagBook===db&&indexedTagScope===scopeKey&&tagIndexCache)return tagIndexCache;
 const nodes=new Map(),children=new Map(),ordered=[];
 for(const r of db.tags||[]){
  if(nodes.has(r.id))throw Error('标签结构异常，请刷新核实。');
  nodes.set(r.id,{...r,count:0,allCount:0,depth:0,children:[]});
  if(!children.has(r.parentId))children.set(r.parentId,[]);
  children.get(r.parentId).push(r.id);
 }
 for(const n of nodes.values())if(n.parentId&&!nodes.has(n.parentId))throw Error('标签结构异常，请刷新核实。');
 const compare=(a,b)=>a.name.localeCompare(b.name,'zh-CN')||a.id.localeCompare(b.id);
 for(const ids of children.values())ids.sort((a,b)=>compare(nodes.get(a),nodes.get(b)));
 const stack=[...(children.get('')||[])].reverse(),seen=new Set();
 while(stack.length){
  const id=stack.pop(),n=nodes.get(id);
  if(seen.has(id))throw Error('标签结构异常，请刷新核实。');
  seen.add(id);
  const p=nodes.get(n.parentId);
  n.path=p?p.path+' › '+n.name:n.name;
  n.depth=(p?.depth||0)+1;n.start=ordered.length;
  n.children=children.get(id)||[];
  ordered.push(n);
  for(let i=n.children.length-1;i>=0;i--)stack.push(n.children[i]);
 }
 for(let i=ordered.length-1;i>=0;i--){
  const n=ordered[i],p=nodes.get(n.parentId);n.end??=i;
  if(p)p.end??=n.end;
 }
 for(const r of db.ledger||[]){
  if(!Array.isArray(r.tagIds)||!r.tagIds.length)continue;
  if(selectedBooks.size&&!selectedBooks.has(rowBook(r)))continue;
  const hit=new Set();
  for(const id of r.tagIds){
   let n=nodes.get(id);
   while(n&&!hit.has(n.id)){hit.add(n.id);n.count++;n=n.parentId?nodes.get(n.parentId):null}
  }
 }
 if(!tagOpen)tagOpen=new Set(ordered.filter(n=>!n.parentId&&n.children.length).map(n=>n.id));
 indexedTagBook=db;indexedTagScope=scopeKey;tagIndexCache={nodes,ordered};
 return tagIndexCache;
}
const tagNode=id=>tagIndex().nodes.get(id);
const underTag=(n,parent)=>!!n&&!!parent&&n.start>=parent.start&&n.start<=parent.end;
function tagChoices(exclude=''){
 const parent=tagNode(exclude);
 return tagIndex().ordered.filter(n=>!underTag(n,parent)).map(n=>[n.id,n.path]);
}
function rowTags(r){
 const index=tagIndex(),seen=new Set(),out=[];
 for(const id of Array.isArray(r?.tagIds)?r.tagIds:[]){
  const n=index.nodes.get(id);
  if(n&&!seen.has(n.id)){seen.add(n.id);out.push(n)}
 }
 return out.sort((a,b)=>a.start-b.start);
}
const rowTagText=r=>rowTags(r).map(n=>n.path).join('；');
const rowTagSearch=r=>rowTags(r).map(n=>n.path+' '+n.name).join(' ');
function tagFilter(r){
 if(!filters.tagId)return true;
 const parent=tagNode(filters.tagId);
 return rowTags(r).some(n=>underTag(n,parent));
}
function rowTagsHtml(r){
 const ts=rowTags(r);if(!ts.length)return '';
 const shown=ts.slice(0,2),more=ts.length-2;
 return `<span class="bill-tags">${shown.map(n=>`<span class="bill-tag" title="${esc(n.path)}">${esc(n.name)}</span>`).join('')}${more>0?`<span class="bill-tag extra" title="${esc(ts.slice(2).map(n=>n.path).join('；'))}">+${more}</span>`:''}</span>`;
}
function billTagArea(r){
 const ts=rowTags(r);if(db.shareId&&!ts.length)return '';
 const edit=db.shareId?'':btn('billTags:'+r.id,ts.length?'编辑标签':'添加标签','soft','tags');
 return `<div class="detail-tags"><div class="detail-tags-head"><span>${icon('tags',16)}标签</span>${edit}</div><div class="detail-tag-list">${ts.length?ts.map(n=>`<span class="detail-tag" title="${esc(n.path)}">${esc(n.path)}</span>`).join(''):'<em>未添加标签</em>'}</div></div>`;
}
function tagManager(){
 const index=tagIndex(),list=index.ordered,query=filters.q?.trim().toLowerCase();
 const branches=list.filter(n=>n.children.length);
 const full=branches.length&&branches.every(n=>tagOpen.has(n.id));
 let skip=-1;
 const items=list.map(n=>{
  if(query?!n.path.toLowerCase().includes(query):n.start<=skip)return '';
  const expanded=tagOpen.has(n.id),folder=!!n.children.length;
  if(!expanded)skip=n.end;
  const toggle=folder&&!query,root=n.depth===1;
  return `<div class="tg-row ${root?'tg-root':''}" style="--level:${query?0:Math.min(5,n.depth-1)}">
   <button class="tg-node" data-go="${toggle?'tgToggle':'tgEdit'}:${esc(n.id)}" ${toggle?'aria-expanded="'+expanded+'"':''} title="${esc(n.path)}">
    <span class="tg-marker">${toggle?icon('down',16):'<i></i>'}</span>${root?`<i class="tg-ava">${icon('tags',17)}</i>`:''}
    <span class="tg-label"><b>${esc(n.name)}</b>${query||n.depth>5?`<small>${esc(n.path)}</small>`:''}</span>${folder?`<span class="tg-n">${n.children.length} 项</span>`:''}
   </button>
   <span class="tg-count">${n.count?btn('tgRows:'+n.id,n.count+' 笔','link'):'—'}</span>
   <div class="tg-actions"><button data-go="tgNew:${esc(n.id)}" aria-label="在${esc(n.path)}下添加子标签">${icon('add',16)}<span>子标签</span></button>${ib('tgEdit:'+n.id,'编辑 '+n.path,'edit',16)}</div>
  </div>`;
 }).join('');
 return `<article class="content tg-manager"><div class="tg-toolbar">
  <span class="tg-summary">共 ${list.length} 个标签</span>${search('搜索标签名称或完整路径')}${query?btn('reset','清空搜索','link'):branches.length?btn('tgExpand',full?'全部收起':'全部展开','link'):''}
 </div>
 <div class="tg-row tg-title"><span>标签名称 · ${list.length} 项</span><span class="tg-count">关联账单</span><span>操作</span></div>
 ${items||empty(query?'未找到匹配的标签':'还没有标签，可新增标签')}
 <p class="hint">标签可无限分级。父标签的关联账单包含全部下级，同一笔只计一次；在「收支明细」按标签筛选时也会包含下级。</p></article>`;
}
function tagParentField(selectedId,exclude=''){
 return field('上级标签',select('parentId',[['','无上级（一级标签）'],...tagChoices(exclude)],selectedId,'上级标签'),true);
}
function editTagNode(op,id=''){
 const create=op==='create',n=create?null:tagNode(id);
 if(!create&&!n)return toast('标签已更新，请刷新后重试。');
 const parent=create?id:n.parentId;
 const name=field('标签名称','<input required maxlength="50" name="name" autocomplete="off" placeholder="填写标签名称" value="'+esc(create?'':n.name)+'">',true);
 const info=create?'':detailLines([['当前路径',n.path],['包含下级',(n.end-n.start)+' 项'],['关联账单',n.count+' 笔']]);
 const used=n&&(n.children.length||n.count);
 let fields='',actions='',message='',label='';
 if(create){fields=tagParentField(parent)+name;label='新增标签'}
 if(op==='rename'){
  fields=name;label='编辑标签';
  actions=btn('tgMove:'+id,'移动标签','soft')+(!used?btn('tgDelete:'+id,'删除','ct-danger'):'');
  message='修改名称会更新整条分支在历史账单中的显示。'+(used?'只有没有下级、未被使用的标签可以删除。':'');
 }
 if(op==='move'){fields=tagParentField(parent,id);label='移动标签';message='下级标签和关联账单一起移动。'}
 if(op==='delete'){label='删除空标签';message='确定删除这个标签？'}
 panel(label,info+`<input type="hidden" name="op" value="${op}">`+(!create?`<input type="hidden" name="id" value="${esc(id)}">`:'')+
 `<div class="fields">${fields}</div><p class="hint">${message}</p>`,actions+btn('close','取消','border')+submit({create:'添加标签',rename:'保存名称',move:'确认移动',delete:'确认删除'}[op]),'tagNode');
 if(create)dlg.querySelector('[name=name]').focus();
}
async function saveTagNode(data){
 if(data.name!==undefined){
  data.name=data.name.trim();if(!data.name)throw Error('请填写标签名称。');
  if(data.op==='rename'&&tagNode(data.id)?.name===data.name)throw Error('标签名称没有变化。');
 }
 if(data.op==='move'&&tagNode(data.id)?.parentId===data.parentId)throw Error('请另选上级标签。');
 const result=await commitChange('tag',data);
 filters={};const id=data.id||result.id;
 let n=tagNode(id);
 while(n){if(n.children?.length||n.id!==id)tagOpen.add(n.id);n=n.parentId?tagNode(n.parentId):null}
 dlg.close();draw();
 if(data.op!=='delete'){
  const target=[...root.querySelectorAll('[data-go]')].find(b=>b.dataset.go==='tgEdit:'+id||b.dataset.go==='tgToggle:'+id);
  target?.scrollIntoView({block:'nearest'});
 }
 toast('标签已更新到云端');
}
function tagAction(k,id){
 if(k==='tgToggle'){if(tagOpen.has(id))tagOpen.delete(id);else tagOpen.add(id);stage()}
 if(k==='tgExpand'){
  const nodes=tagIndex().ordered.filter(n=>n.children.length);
  const close=nodes.length&&nodes.every(n=>tagOpen.has(n.id));
  for(const n of nodes)if(close)tagOpen.delete(n.id);else tagOpen.add(n.id);
  stage();
 }
 if(k==='tgRows')navigate('rows',{tagId:id,allYears:true});
 if(k==='tgNew')editTagNode('create',id);
 if(k==='tgEdit')editTagNode('rename',id);
 if(k==='tgMove')editTagNode('move',id);
 if(k==='tgDelete')editTagNode('delete',id);
}
function tagAssignDialog(id){
 const r=db.bank.get(id);
 if(!r)return toast('未找到该笔正式流水');
 tagAssignIds=[id];
 const current=new Set(Array.isArray(r.tagIds)?r.tagIds:[]);
 const choices=tagIndex().ordered;
 const info=`<div class="tg-assign-meta"><strong>${esc(r.date)} · ${esc(labelBill(r))} · ${yuan(r.amount)}</strong><span>${esc(pathText(r)||r.kind)}</span></div>`;
 const body=choices.length?info+
  `<label class="search tg-assign-search">${icon('find',17)}<input type="search" placeholder="搜索标签名称或完整路径" aria-label="搜索标签" autocomplete="off"></label>
   <div class="tg-assign-options">${choices.map(n=>`<label class="tg-assign-option" data-search="${esc(n.path.toLowerCase())}" style="--level:${Math.min(8,n.depth-1)}"><input type="checkbox" name="tagIds" value="${esc(n.id)}" aria-label="标签 ${esc(n.path)}" ${current.has(n.id)?'checked':''}><span><b>${esc(n.name)}</b>${n.depth>1?`<small>${esc(n.path)}</small>`:''}</span></label>`).join('')}</div>
   <p class="hint">可多选。筛选父标签时会包含所有下级标签；同一笔账单最多添加 100 个标签。</p>`:
  info+'<p class="hint">还没有标签。请先到「标签管理」新增标签。</p>';
 const footer=(choices.length?`<span class="tg-assign-count">已选 ${current.size} 个</span>`:'')+btn('close','取消','border')+submit('保存标签');
 panel('编辑账单标签',body,footer,'billTags');
 if(choices.length){
  const search=dlg.querySelector('.tg-assign-search input');
  search.addEventListener('input',()=>tagAssignSearch(search));
 }
}
function tagAssignSearch(input){
 const query=input.value.trim().toLowerCase();
 for(const option of input.closest('#panel').querySelectorAll('.tg-assign-option'))option.hidden=!option.dataset.search.includes(query);
}
function updateTagAssignCount(form){
 if(!form||form.dataset.purpose!=='billTags')return;
 const count=form.querySelectorAll('input[name=tagIds]:checked').length;
 const label=form.querySelector('.tg-assign-count');if(label)label.textContent='已选 '+count+' 个';
}
async function saveBillTags(data){
 if(!data.ids?.length)throw Error('请选择账单。');
 const ids=data.ids.slice(),before=Array.isArray(db.bank.get(ids[0])?.tagIds)?db.bank.get(ids[0]).tagIds:[];
 const after=Array.isArray(data.tagIds)?data.tagIds:[];
 if(before.length===after.length&&before.every(id=>after.includes(id)))throw Error('标签没有变化。');
 await commitChange('tagging',{ids,tagIds:after});
 dlg.close();tagAssignIds=[];draw();toast('已更新账单标签');
}
