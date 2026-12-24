'use strict';
// Index by stable ID, so identical labels in different branches remain distinct.
let indexedBook,indexedScope,catIndex,catKind='支出',catOpen=null;
const isClassifiable=r=>r?.kind==='收入'||r?.kind==='支出';
const rowPath=r=>r?.categoryPath?.length?r.categoryPath:[r?.category,r?.sub].filter(Boolean);
const pathText=r=>rowPath(r).join(' › ');
const catLeaf=r=>rowPath(r).at(-1)||r.kind;
function categoryIndex(){
 const scopeKey=[...selectedBooks].join('\u001f');
 if(indexedBook===db&&indexedScope===scopeKey)return catIndex;
 const nodes=new Map(),children=new Map(),ordered=[];
 for(const r of db.categories||[]){
  nodes.set(r.id,{...r,count:0,allCount:0,opinions:0});
  if(!children.has(r.parentId))children.set(r.parentId,[]);
  children.get(r.parentId).push(r.id);
 }
 const stack=[...(children.get('')||[])].reverse();
 const seen=new Set();
 while(stack.length){
  const id=stack.pop(),n=nodes.get(id);
  if(seen.has(id))throw Error('分类结构异常，请刷新核实。');
  seen.add(id);
  const p=nodes.get(n.parentId);
  n.path=p?p.path+' › '+n.name:n.name;
  n.depth=(p?.depth||0)+1;n.start=ordered.length;
  n.children=children.get(n.id)||[];
  ordered.push(n);
  for(let i=n.children.length-1;i>=0;i--)stack.push(n.children[i]);
 }
 for(const r of db.ledger)if(isClassifiable(r)&&nodes.has(r.categoryId)){
  const n=nodes.get(r.categoryId);n.allCount++;
  if(!selectedBooks.size||selectedBooks.has(rowBook(r)))n.count++;
 }
 for(const n of Object.values(db.review.notes)){
  const cat=nodes.get(n.edit?.categoryId);
  if(cat)cat.opinions++;
 }
 for(let i=ordered.length-1;i>=0;i--){
  const n=ordered[i],p=nodes.get(n.parentId);n.end??=i;
  if(p){p.end??=n.end;p.count+=n.count;p.allCount+=n.allCount;p.opinions+=n.opinions}
 }
 indexedBook=db;indexedScope=scopeKey;catIndex={nodes,ordered};
 if(!catOpen)catOpen=new Set(['收入','支出'].map(k=>ordered.find(n=>n.kind===k&&n.children.length)?.id).filter(Boolean));
 return catIndex;
}
const categoryNode=id=>categoryIndex().nodes.get(id);
const lockedCategory=n=>n?.kind==='支出'&&!n.parentId&&n.name.normalize('NFKC').trim()==='娱乐';
const underNode=(n,parent)=>!!n&&!!parent&&n.start>=parent.start&&n.start<=parent.end;
function categoryChoices(kind='',exclude=''){
 const parent=categoryNode(exclude);
 return categoryIndex().ordered.filter(n=>(!kind||n.kind===kind)&&!underNode(n,parent))
   .map(n=>[n.id,(kind?'':n.kind+' · ')+n.path]);
}
function categoryFilter(r){
 if(!filters.categoryId)return true;
 return filters.direct?r.categoryId===filters.categoryId:underNode(categoryNode(r.categoryId),categoryNode(filters.categoryId));
}
function categoryManager(){
 const list=categoryIndex().ordered.filter(n=>n.kind===catKind);
 const query=filters.q?.trim().toLowerCase();
 const branches=list.filter(n=>n.children.length);
 const full=branches.every(n=>catOpen.has(n.id));
 let skip=-1;
 const items=list.map(n=>{
  if(query?!n.path.toLowerCase().includes(query):n.start<=skip)return '';
  const expanded=catOpen.has(n.id),folder=!!n.children.length;
  if(!expanded)skip=n.end;
  const toggle=folder&&!query,root=n.depth===1;
  const color=Object.hasOwn(cicons,n.name)?cicons[n.name]:catKind==='收入'?'wallet':'layers';
  const desc=(query||n.depth>5)?`<small>${esc(n.path)}</small>`:'';
  return `<div class="ct-row ${root?'ct-root':''}" style="--level:${query?0:Math.min(5,n.depth-1)}">
   <button class="ct-node" data-go="${toggle?'ctToggle':'ctEdit'}:${esc(n.id)}" ${toggle?'aria-expanded="'+expanded+'"':''} title="${esc(n.path)}">
   <span class="ct-marker">${toggle?icon('down',16):'<i></i>'}</span>${root?`<i class="ava ${esc(color)}">${icon(color,17)}</i>`:''}
   <span class="ct-label"><b>${esc(n.name)}</b>${desc}</span>${folder?`<span class="ct-n">${n.children.length} 项</span>`:''}</button>
   <span class="ct-count">${n.count?btn('ctRows:'+n.id,n.count+' 笔','link'):'—'}</span>
   <div class="ct-actions"><button data-go="ctNew:${esc(n.id)}" aria-label="在${esc(n.path)}下添加子分类">${icon('add',16)}<span>子分类</span></button>${lockedCategory(n)?`<span class="bk-protected" title="个人娱乐的固定分类">${icon('lock',15)}</span>`:ib('ctEdit:'+n.id,'编辑 '+n.path,'edit',16)}</div>
  </div>`;
 }).join('');
 return `<article class="content ct-manager"><div class="ct-toolbar">
 <div class="tabs">${['支出','收入'].map(k=>tab('ctKind:'+k,k+'分类',catKind===k)).join('')}</div>
 ${search('搜索名称或完整路径')}${query?btn('reset','清空搜索','link'):branches.length?btn('ctExpand',full?'全部收起':'全部展开','link'):''}
 </div>
 <div class="ct-row ct-title"><span>分类名称 · ${list.length} 项</span><span class="ct-count">关联账单</span><span>操作</span></div>
 ${items||empty(query?'未找到匹配的分类':'还没有'+catKind+'分类，可添加一级分类')}
 <p class="hint">每一级都可以记账或添加子分类。笔数包括下级的正式收支，退款和回款随原单归类。</p></article>`;
}
function catParentField(kind,selectedId,exclude=''){
 return field('上级分类',select('parentId',[['','无上级（一级分类）'],...categoryChoices(kind,exclude)],selectedId,'上级分类'),true);
}
function editNode(op,id=''){
 const create=op==='create',n=categoryNode(id);
 if((!create||id)&&!n)return toast('分类已更新，请刷新后重试。');
 const parent=create?id:n.parentId;
 const name=field('分类名称','<input required maxlength="50" name="name" autocomplete="off" placeholder="填写分类名称" value="'+esc(create?'':n.name)+'">',true);
 const info=create?'':detailLines([['当前路径',n.kind+' › '+n.path],['包含下级',(n.end-n.start)+' 项'],['关联原单',n.count+' 笔'],['核对意见',n.opinions+' 笔']]);
 const used=n&&(n.children.length||n.allCount||n.opinions);
 let fields='',actions='',message='',label='';
 if(create){fields=catParentField(catKind,parent)+name;label='新增'+catKind+'分类'}
 if(op==='rename'){
  fields=name;label='编辑'+catKind+'分类';
  actions=btn('ctMove:'+id,'移动分类','soft')+(!used?btn('ctDelete:'+id,'删除','ct-danger'):'');
  message='修改名称会更新整条分支在历史账单中的显示。'+(used?'只有没有下级、未被使用的分类可以删除。':'');
 }
 if(op==='move'){
  fields=catParentField(catKind,parent,id);label='移动分类';
  message='子分类和关联账单一起移动，收支方向保持不变。';
 }
 if(op==='delete'){label='删除空分类';message='确定删除这个空分类？'}
 panel(label,info+`<input type="hidden" name="op" value="${op}">`+
 (create?`<input type="hidden" name="kind" value="${catKind}">`:`<input type="hidden" name="id" value="${esc(id)}">`)+
 `<div class="fields">${fields}</div><p class="hint">${message}</p>`,actions+btn('close','取消','border')+submit({create:'添加分类',rename:'保存名称',move:'确认移动',delete:'确认删除'}[op]),'catNode');
 if(create)dlg.querySelector('[name=name]').focus();
}
async function saveNode(data){
 if(data.name!==undefined){
  data.name=data.name.trim();if(!data.name)throw Error('请填写分类名称。');
  if(data.op==='rename'&&categoryNode(data.id)?.name===data.name)throw Error('分类名称没有变化。');
 }
 if(data.op==='move'&&categoryNode(data.id)?.parentId===data.parentId)throw Error('请另选上级分类。');
 const result=await commitChange('category',data);
 filters={};const id=data.id||result.id;
 let n=categoryNode(id);
 while(n?.parentId){catOpen.add(n.parentId);n=categoryNode(n.parentId)}
 dlg.close();draw();
 if(data.op!=='delete')root.querySelector(`[data-go="ctEdit:${CSS.escape(id)}"]`)?.scrollIntoView({block:'nearest'});
 toast('分类已更新到云端');
}
function categoryAction(k,id){
 if(k==='ctKind'){catKind=id;filters={};stage()}
 if(k==='ctToggle'){if(catOpen.has(id))catOpen.delete(id);else catOpen.add(id);stage()}
 if(k==='ctExpand'){
  const nodes=categoryIndex().ordered.filter(n=>n.kind===catKind&&n.children.length);
  const close=nodes.every(n=>catOpen.has(n.id));
  for(const n of nodes)if(close)catOpen.delete(n.id);else catOpen.add(n.id);
  stage();
 }
 if(k==='ctRows')navigate('rows',{categoryId:id,kind:catKind,allYears:true});
 if(k==='ctNew')editNode('create',id);
 if(k==='ctEdit'){if(lockedCategory(categoryNode(id)))return toast('娱乐是固定分类，可以继续添加子分类。');editNode('rename',id)}
 if(k==='ctMove')editNode('move',id);
 if(k==='ctDelete')editNode('delete',id);
 if(k==='ctBatch'){filters.selection=true;selected.clear();stage()}
 if(k==='ctDone'){delete filters.selection;selected.clear();stage()}
 if(k==='ctAll'){
  const choose=showRows.filter(isClassifiable);
  if(uniq(choose.map(r=>r.kind)).length>1)return toast('请先筛选收入或支出，再批量选择。');
  selected=new Set(choose.map(r=>r.id));stage();
 }
 if(k==='ctAssign')assignDialog(id);
 if(k==='ctDescend'){delete filters.direct;selected.clear();pageno=1;stage()}
}
function assignmentTools(rows){
 const count=rows.filter(isClassifiable).length;
 return `<div class="subbar ct-bulk">${filters.categoryId?tag((categoryNode(filters.categoryId)?.path||'分类已变更')+(filters.direct?' · 仅本级':' · 含下级'),'green'):''}
 ${filters.direct?btn('ctDescend','含子分类','link'):''}
 ${filters.selection?`<span>已选 ${selected.size} 笔</span>${count?btn('ctAll','全选收支','link'):''}${selected.size?btn('ctAssign','更改分类','action')+([...selected].every(id=>{const r=db.bank.get(id);return r?.kind==='支出'&&!r.transferId&&rowBook(r)})?btn('moveBook','移动账本','action'):'')+btn('clear','清空','link'):''}${btn('ctDone','退出选择','link')}`:
 count?btn('ctBatch','批量调整分类或账本','action','layers'):''}</div>`;
}
let assignIds=[];
function assignDialog(id){
 const rows=id?[db.bank.get(id)]:showRows.filter(r=>selected.has(r.id));
 if(!rows.length||!rows.every(isClassifiable))return toast('请先选择收入或支出原单。');
 const kinds=uniq(rows.map(r=>r.kind));
 if(kinds.length!==1)return toast('请分别选择收入或支出。');
 assignIds=rows.map(r=>r.id);
 const lines=rows.map(r=>`<p>${esc(r.date)} · ${esc(labelBill(r))} · ${yuan(r.amount)}<br>${esc(pathText(r)||'未分类')}</p>`).join('');
 const info=rows.length===1?lines:`<details><summary>查看所选的 ${rows.length} 笔${kinds[0]}</summary>${lines}</details>`;
 panel('更改'+kinds[0]+'分类',`<div class="claim-preview">${info}</div><div class="fields">${categoryPicker('categoryId',kinds[0],rows.length===1?rows[0].categoryId:'')}</div>
 <p class="hint">仅更新分类。金额、项目、账本和公司保持不变，关联退款和回款跟随原单。</p>`,
 btn('close','取消','border')+submit('更新 '+rows.length+' 笔'),'ctAssign');
}
async function saveAssigned(data){
 const categoryId=data.categoryId;
 if(!categoryId)throw Error('请选择收支分类。');
 const ids=assignIds.filter(id=>db.bank.get(id)?.categoryId!==categoryId);
 if(!ids.length)throw Error('所选账单的分类没有变化。');
 await commitChange('classify',{ids,categoryId});
 delete filters.selection;dlg.close();draw();toast('已更新 '+ids.length+' 笔原单的分类');
}

// A searchable tree: browse one level at a time, or search a name/full path
// across every level. Every node is still selectable directly.
function categoryPicker(key,kind='',id='',oldText='',assisted=false,review=false){
 const optional=key==='categoryId'&&(!kind||assisted||review);
 let n=categoryNode(id);
 if(n&&kind&&n.kind!==kind)n=null;
 const legacy=optional&&!n&&oldText;
 const current=n?(!kind?n.kind+' · ':'')+n.path:legacy||'请选择分类';
 const nodes=categoryIndex().ordered.filter(item=>!kind||item.kind===kind);
 const open=new Set();
 for(let p=n?.parentId;p;p=categoryNode(p)?.parentId)open.add(p);
 const rows=nodes.map(item=>{
  const folder=item.children.length>0,expanded=open.has(item.id);
  let shown=true;
  for(let p=item.parentId;p;p=categoryNode(p)?.parentId)if(!open.has(p)){shown=false;break}
  const fold=folder?`<button type="button" class="ct-fold" data-ct="fold" aria-expanded="${expanded}" aria-label="展开或收起 ${esc(item.name)} 的子分类" title="展开或收起子分类">${icon('down',15)}</button>`:'<span class="ct-fold" aria-hidden="true"></span>';
  return `<div class="ct-pick-row" data-pick-id="${esc(item.id)}" style="--level:${Math.min(5,item.depth-1)}"${shown?'':' hidden'}>${fold}<button type="button" class="ct-option" data-path-id="${esc(item.id)}" aria-pressed="${item.id===n?.id}" aria-label="${esc(item.name)}"><span>${esc(item.name)}</span><small class="ct-opt-path">${esc(item.path)}</small></button></div>`;
 }).join('');
 return `<div class="wide ct-picker" data-kind="${esc(kind)}">
 <span>${kind||'收支'}分类${optional?'（选填）':''}</span>
 <input class="ct-value" type="hidden" name="${key}" value="${esc(n?.id||'')}">
 ${legacy?`<input type="hidden" name="category" value="${esc(oldText)}">`:''}
 <details><summary><span class="ct-value-label">${esc(current)}</span>${icon('down',16)}</summary>
 <div class="ct-pick-body"><input type="search" class="ct-search" placeholder="输入名称，查找任意层级" aria-label="搜索收支分类" autocomplete="off">
 <div class="ct-choices">${rows}</div>
 <div class="ct-pick-tools">${optional?'<button type="button" class="link" data-path-id="">不指定分类</button>':''}
 ${assisted?'':`<button type="button" class="link" data-ct="add">${icon('add',14)}新增分类</button>`}</div>
 <div class="ct-quick" hidden></div></div></details></div>`;
}
function syncPicker(group){
 const query=group.querySelector('.ct-search').value.trim().toLowerCase();
 group.classList.toggle('is-searching',!!query);
 const rows=[...group.querySelectorAll('.ct-pick-row')];
 const byId=new Map(rows.map(row=>[row.dataset.pickId,row]));
 for(const row of rows){
  const node=categoryNode(row.dataset.pickId);
  if(!node)continue;
  let show=!query||node.path.toLowerCase().includes(query);
  if(!query)for(let p=node.parentId;p&&show;p=categoryNode(p)?.parentId){
   if(byId.get(p)?.querySelector('button.ct-fold')?.getAttribute('aria-expanded')!=='true')show=false;
  }
  row.hidden=!show;
 }
}
function pickCategory(group,id){
 const n=categoryNode(id);
 group.querySelector('.ct-value').value=id;
 group.querySelector('input[name=category]')?.remove();
 group.querySelector('.ct-value-label').textContent=n?(group.dataset.kind?'':n.kind+' · ')+n.path:'请选择分类';
 const search=group.querySelector('.ct-search');
 search.value='';
 const open=new Set();
 for(let p=n?.parentId;p;p=categoryNode(p)?.parentId)open.add(p);
 for(const row of group.querySelectorAll('.ct-pick-row')){
  row.querySelector('.ct-option').setAttribute('aria-pressed',String(row.dataset.pickId===id));
  row.querySelector('button.ct-fold')?.setAttribute('aria-expanded',String(open.has(row.dataset.pickId)));
 }
 syncPicker(group);
 group.querySelector('.ct-quick').hidden=true;
 group.querySelector('details').open=false;dirty=true;
 if(group.closest('form')?.dataset.purpose==='assist')assistance.changed=true;
}
function quickCategory(group){
 const val=group.querySelector('.ct-value').value,kind=group.dataset.kind||categoryNode(val)?.kind||'支出';
 const quick=group.querySelector('.ct-quick');
 const choices=(k,v)=>`<select aria-label="新增分类的上级" class="ct-quick-parent">${options([['','无上级（一级分类）'],...categoryChoices(k)],v)}</select>`;
 quick.innerHTML=`<b>添加到云端分类树</b>${group.dataset.kind?'':`<select aria-label="收支方向" class="ct-quick-kind">${options(['支出','收入'],kind)}</select>`}
 ${choices(kind,val)}<input maxlength="50" aria-label="新分类名称" placeholder="新分类名称" value="${esc(group.querySelector('.ct-search').value)}">
 <div><button type="button" data-ct="cancel" class="link">取消</button><button type="button" class="action" data-ct="create">创建并选中</button></div>`;
 quick.hidden=false;
 const sel=quick.querySelector('.ct-quick-kind');
 if(sel)sel.addEventListener('change',()=>quick.querySelector('.ct-quick-parent').outerHTML=choices(sel.value,''));
 quick.querySelector('input').focus();
}
async function createFromPicker(group){
 const box=group.querySelector('.ct-quick'),name=box.querySelector('input').value.trim();
 if(!name)throw Error('请填写新分类名称。');
 const kind=group.dataset.kind||box.querySelector('.ct-quick-kind').value;
 const parentId=box.querySelector('.ct-quick-parent').value;
 const form=group.closest('form'),field=group.querySelector('.ct-value').name;
 const before=new Set(selected);
 busy=true;form.inert=true;
 try{
  const answer=await commitChange('category',{op:'create',kind,parentId,name});
  selected=before;dirty=true;
  group.outerHTML=categoryPicker(field,group.dataset.kind,answer.id,'',false,form.dataset.purpose==='review');
  draw();toast('已新增分类。当前表单尚未提交。');
 }finally{form.inert=false;busy=false}
}
function pickerClick(event){
 const button=event.target.closest('button[data-path-id],button[data-ct]');
 if(!button||busy)return;
 const group=button.closest('.ct-picker');
 if(button.dataset.ct==='fold'){
  const expanded=button.getAttribute('aria-expanded')==='true';
  button.setAttribute('aria-expanded',String(!expanded));
  syncPicker(group);
 }
 else if(button.hasAttribute('data-path-id'))pickCategory(group,button.dataset.pathId);
 else if(button.dataset.ct==='add')quickCategory(group);
 else if(button.dataset.ct==='cancel')group.querySelector('.ct-quick').hidden=true;
 else createFromPicker(group).catch(errorMsg);
}
function pickerInput(event){
 const t=event.target;
 if(!t.matches('.ct-search'))return;
 syncPicker(t.closest('.ct-picker'));
}
function pickerKey(event){
 if(event.key!=='Enter'||event.isComposing||!event.target.closest('.ct-picker')||!event.target.matches('input'))return;
 event.preventDefault();
 const g=event.target.closest('.ct-picker');
 if(event.target.matches('.ct-search')){
  const visible=[...g.querySelectorAll('.ct-choices .ct-option')].filter(b=>!b.closest('.ct-pick-row').hidden);
  if(visible.length===1)visible[0].click();
 }else g.querySelector('[data-ct=create]').click();
}
