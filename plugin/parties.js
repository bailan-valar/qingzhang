// This module is bundled in the same scope as LedgerView and CheckModal.
function reimbursementLabel(d){
  return d.性质==='支出'&&d.支出用途==='公司代报销'&&d.报销账户?'报销账户 · '+d.报销账户:'';
}
function draftLabel(r){
  const d=r.草稿;
  const accounts=d?.性质==='退款'?d.账户||'到账账户待核对':
    d?.转出账户&&d.转入账户?d.转出账户+' → '+d.转入账户:'';
  return d?[d.性质,d.一级分类,d.二级分类,d.支出用途,d.项目,reimbursementLabel(d),accounts].filter(Boolean).join(' · '):'';
}
const sameDraftFields=(a,b)=>['性质','一级分类','二级分类','支出用途','项目','报销账户','转出账户','转入账户','说明']
  .every(k=>(a[k]||'')===(b[k]||''));
function withDraft(r){
  const d=r.草稿;
  if(!d || r.建议.length>1)return r;
  const original=r.建议[0]||{};
  const match=original.类型===d.性质&&d.性质!=='退款';
  // Borrowing is a review label only. It must not become an expense or income.
  const line={...(match?original:{}),类型:d.性质==='借款'?'':d.性质,金额:r.金额};
  const raw=r.原始||{};
  const clean=x=>only(x)&&!/[\r\n|<>]|!\[/.test(x);
  if(!line.商户 && clean(raw.交易对方))line.商户=raw.交易对方;
  const note=raw.商品说明||raw.商品;
  if(!line.备注&&clean(note))line.备注=note;
  if(d.性质==='收入' && d.一级分类)line.一级分类=d.一级分类;
  if(d.性质==='退款'){
    // Never substitute an import review number for a posted expense ID.
    const source=r.关联原单, posted=source?.已记编号;
    if(source?.编号===d.原单审核编号&&source?.状态==='已入账'&&
       Array.isArray(posted)&&posted.length===1&&/^b\d{6}-\d{3,}$/.test(posted[0]))
      line.原单=posted[0];
    // An explicit blank prevents the editor falling back to a raw payment channel.
    line.账户=d.账户||'';
  }
  if(['转账','还款'].includes(d.性质)&&d.转出账户&&d.转入账户){
    line.转出账户=d.转出账户;
    line.转入账户=d.转入账户;
  }
  if(d.性质==='支出'){
    if(d.一级分类&&d.一级分类!==line.一级分类){line.一级分类=d.一级分类;delete line.二级分类;}
    if(d.二级分类)line.二级分类=d.二级分类;
    if(d.支出用途)line.支出用途=d.支出用途;
    if(d.项目)line.项目=d.项目;
    const reimbursement=reimbursementLabel(d);
    if(reimbursement){
      const notes=[line.备注].filter(only);
      if(clean(raw.备注)&&!notes.some(x=>x.includes(raw.备注)))notes.push(raw.备注);
      if(!notes.some(x=>x.split('，').includes(reimbursement)))notes.push(reimbursement);
      line.备注=notes.join('，');
    }
  }
  return {...r,建议:[line]};
}
const manualRow=r=>!!(r.单独核对?.length||r.关联原单||r.草稿?.性质==='退款');
const reviewLater=r=>manualRow(r)||!!(r.草稿&&r.批审限制);
const partyKey=(src,name)=>JSON.stringify([src,name]);
const flowOf=r=>['收入','支出'].includes(r.方向)?r.方向:'其他';
function partyGroups(items){
  const map=new Map();
  for(const r of items){
    const label=String(r.原始?.交易对方||'').trim();
    const name=only(label)&&!/^([?？*＊]+)$/.test(label)?label:'未列明对方';
    const key=partyKey(r.来源,name);
    if(!map.has(key))map.set(key,{key,来源:r.来源,交易对方:name,支出:0,收入:0,其他:0,笔数:0,异常:0,drafted:0,rows:[]});
    const g=map.get(key);g.rows.push(r);g.笔数++;g[flowOf(r)]++;
    if(reviewLater(r))g.异常++;
    if(r.草稿)g.drafted++;
  }
  return Array.from(map.values());
}
function partySelect(p,label,opts,current,fn){
  const s=el(p,'select','pli-psel');
  s.setAttribute('aria-label',label);
  for(const [value,text] of opts)el(s,'option','',text).value=value;
  s.value=current;
  if(fn)s.addEventListener('change',()=>fn(s.value));
  return s;
}
function partySearch(p,placeholder,value,fn){
  const box=div(p,'pli-search');glyph(box,'search');
  const t=el(box,'input','');t.type='search';t.value=value;t.placeholder=placeholder;t.setAttribute('aria-label',placeholder);
  t.addEventListener('input',()=>fn(t.value));
}
function partyReview(view,rows,first=rows[0]){
  if(!first||view.partySaving)return;
  view.filtered=rows;view.review(first);
}
function partyStat(p,caption,n,tip){
  const s=div(p,'pli-stat');div(s,'pli-stat-label',caption);
  const value=div(s,'pli-val');el(value,'strong','',n.toLocaleString('zh-CN'));span(value,'',tip);
}
function partySum(rows){
  const sum=rows.reduce((tot,r)=>tot+BigInt(r.金额.replace(/[,\.]/g,'')),0n);
  return '¥'+(sum/100n).toLocaleString('zh-CN')+'.'+String(sum%100n).padStart(2,'0');
}
function renderParties(view,wrap){
  const file=view.partyMode==='party-counts', data=view.partyData;
  const s=view.partyState ||= {source:'',term:'',min:1,sort:'笔数',limit:50,tab:'all',pick:new Set()};
  const groups=file?data.groups:partyGroups(data.items);
  const current=!file&&groups.find(g=>g.key===s.key);
  const nav=div(wrap,'pli-nav');
  btn(nav,view.batch||'导入记录','arrow-left',()=>view.go(view.scope,view.batch),'plain');
  glyph(nav,'chevron-right','muted');
  if(current)btn(nav,'交易对方','',()=>{s.key=null;s.pick.clear();view.paint();view.contentEl.scrollTop=s.top||0;},'plain');
  else span(nav,'pli-code','交易对方');
  div(nav,'pli-grow');
  choice(nav,Object.entries(SCOPES),view.scope,k=>{if(k!==view.scope)view.go(k,null,view.partyMode);},'pli-mode');
  btn(nav,'','refresh-cw',()=>{s.pick.clear();view.reload(true);},'square','刷新本地数据');
  if(current)return renderPartyDetail(view,wrap,s,current);
  const hero=div(wrap,'pli-hero'),title=div(hero,'pli-heading');
  const h=div(title,'pli-heading-row');
  el(h,'h1','','按交易对方');badge(h,view.batch||'全部批次');if(view.scope==='test')badge(h,'测试库','test');
  div(title,'pli-subtitle',file?'统计完整原文件。选择一组预览，确认后仅将新增记录放入待审。':'按来源和对方原名分别计数。未分类的记录仍在待审，切换到「全部」可逐笔核对剩余记录。');
  choice(hero,[['parties','待审分组'],['party-counts','原文件频次']],view.partyMode,
    m=>{if(view.partyMode!==m)view.go(view.scope,view.batch,m);},'pli-mode');
  const n=file?data.total:data.items.length;
  const stats=div(wrap,'pli-stats');
  partyStat(stats,file?'原文件行数':'待审核',n,file?'行':'笔');
  partyStat(stats,'交易对方',groups.length,'组');
  partyStat(stats,'出现至少 2 次',groups.filter(g=>g.笔数>=2).length,'组');
  if(file)partyStat(stats,'未列明对方',data.unknown,'行');
  else partyStat(stats,'已存分类草稿',data.items.filter(r=>r.草稿).length,'笔');
  if(file){
    for(const msg of data.warnings||[])div(wrap,'pli-draft-hint warn',msg);
    div(wrap,'pli-phelp','已匹配 '+data.files+' 份文件，含 '+data.zero+' 行零金额。未列明对方的行不参与排名。遮掩名称可能对应不同的人，异常栏包含退款或未完成交易。');
  }
  const controls=div(wrap,'pli-tools pli-pcontrols');
  if(!file){
    const single=data.items.filter(reviewLater).length;
    choice(controls,[['all','全部'],['empty','未分类'],['marked','已存草稿'],['manual','单独核对',single]],
      s.tab,k=>{s.tab=k;s.limit=50;view.paint();},'pli-tabs');
    div(controls,'pli-grow');
  }
  const selectors=div(controls,'pli-party-actions');
  const update=(k,t)=>{s[k]=t;s.limit=50;draw();};
  partySelect(selectors,'来源',[['','全部来源'],['微信导入','微信导入'],['支付宝导入','支付宝导入']],s.source,x=>update('source',x));
  partySelect(selectors,'最低频次',[[1,'不限笔数'],[2,'至少 2 笔'],[3,'至少 3 笔'],[5,'至少 5 笔'],[10,'至少 10 笔'],[20,'至少 20 笔']],s.min,x=>update('min',Number(x)));
  partySelect(selectors,'排序',['笔数','支出','收入','其他','异常'].map(x=>[x,(x==='异常'&&!file?'单独核对':x)+'最多']),s.sort,x=>update('sort',x));
  partySearch(selectors,'搜索交易对方',s.term,x=>update('term',x));
  const host=div(wrap,'pli-presults');
  function draw(){
    host.replaceChildren();
    const take=r=>s.tab==='manual'?reviewLater(r):s.tab==='marked'?!!r.草稿:s.tab==='empty'?!r.草稿:true;
    const base=!file&&s.tab!=='all'?partyGroups(data.items.filter(take)):groups;
    const list=base.filter(g=>(!s.source||g.来源===s.source)&&g.笔数>=s.min&&g.交易对方.toLowerCase().includes(s.term.trim().toLowerCase()))
      .sort((a,b)=>b[s.sort]-a[s.sort]||b.笔数-a.笔数||a.交易对方.localeCompare(b.交易对方,'zh-CN'));
    const line=div(host,'pli-party-actions pli-pcaption');
    const covered=list.reduce((x,g)=>x+g.笔数,0);
    el(line,'strong','',list.length+' 组 · '+covered+(file?' 行':' 笔'));
    span(line,'pli-small',n?'占'+(file?'原文件':'待审核')+' '+(100*covered/n).toFixed(1)+'%':'');
    div(line,'pli-grow');
    if(!file){
      const queue=list.flatMap(g=>g.rows);
      btn(line,'逐笔核对筛选结果','list-checks',()=>partyReview(view,queue),'').disabled=!queue.length;
    }
    if(!list.length){
      const msg=div(host,'pli-empty',n?'没有符合条件的交易对方':'暂无'+(file?'可统计的原文件':'待审核记录'));
      if(n)btn(msg,'重置筛选','rotate-ccw',()=>{view.partyState=null;view.paint();});
      return;
    }
    const grid=div(host,'pli-ptable'+(file?' is-file':''));
    const head=div(grid,'pli-prow pli-phead');
    for(const label of ['交易对方','笔数','支出','收入','其他',file?'异常':'需单核',file?'操作':'草稿',''])span(head,'',label);
    const max=Math.max(...list.map(g=>g.笔数));
    for(const g of list.slice(0,s.limit)){
      const row=el(grid,file?'div':'button','pli-prow');
      const who=div(row,'pli-pwho');srcIcon(who,g);
      const name=div(who,'');el(name,'strong','',g.交易对方);div(name,'pli-small',g.来源+(g.遮掩?' · 名称遮掩':''));
      const cell=div(row,'pli-pcount');el(cell,'strong','',g.笔数);view.bar(cell,g.笔数,max);
      for(const key of ['支出','收入','其他','异常']){
        const value=span(row,key==='异常'&&g[key]?'warn':'',g[key]||'—');
        value.dataset.label=(key==='异常'&&!file?'单核':key);
      }
      const marker=span(row,'',file?'':g.drafted||'—');
      if(!file){
        row.type='button';glyph(row,'chevron-right','muted');
        row.addEventListener('click',()=>{
          s.top=view.contentEl.scrollTop;s.key=g.key;s.keyword='';s.direction='';s.pick.clear();s.show=80;
          s.narrow=s.tab;view.paint();view.contentEl.scrollTop=0;
        });
        marker.dataset.label='草稿';
      }else{
        if(g.遮掩||['支付宝','微信','微信支付','微信红包'].includes(g.交易对方)){
          span(marker,'pli-small','仅统计');
        }else{
          btn(marker,'提取预览','',()=>{
            if(view.dialog||view.partySaving)return;
            view.dialog=new PartyExtract(view,g);view.dialog.open();
          },'plain');
        }
        span(row,'','');
      }
    }
    if(list.length>s.limit)btn(host,'继续显示 · 还剩 '+(list.length-s.limit)+' 组','chevron-down',()=>{s.limit+=50;draw();},'pli-more');
  }
  draw();
}
class PartyExtract extends Modal {
  constructor(view,g){
    super(view.app);this.view=view;this.g=g;
    this.req={scope:view.scope,batch:view.batch,来源:g.来源,交易对方:g.交易对方};
  }
  async onOpen(){
    this.modalEl.classList.add('pli-theme','pli-gpreview');
    const p=this.contentEl,g=this.g,req=this.req;
    const title=div(p,'pli-title-line');
    el(title,'h2','','提取到待审核');badge(title,SCOPES[req.scope],req.scope==='test'?'test':'warn');
    div(p,'pli-pamount',g.交易对方+' · '+g.来源);
    div(p,'pli-small','原文件 '+g.笔数+' 行 · 支出 '+g.支出+' · 收入 '+g.收入+' · 其他 '+g.其他);
    const summary=div(p,'pli-draft-hint','正在匹配原文件、核对已有记录…');
    const buttons=div(p,'pli-party-actions');
    const back=btn(buttons,'取消','',()=>this.close());
    try{
      const preview=await backend({...req,op:'extract-preview'});
      if(this.closed)return;
      if(preview.count!==g.笔数)throw new Error('原文件行数已变化，请先刷新。');
      summary.textContent='新增待审 '+preview.added+' 笔 · 已有 '+preview.existing+' 笔 · 跳过零元 '+preview.zero+' 行';
      div(summary,'pli-phelp','按原表保留不同方向和交易状态，分组后再核对。提取不会直接入账。');
      if(!preview.added){
        if(preview.existing)btn(buttons,'查看待审分组','',()=>this.showGroup(),'primary');
        return;
      }
      const submit=btn(buttons,'确认提取到'+SCOPES[req.scope],'download',async()=>{
        if(this.busy||this.closed)return;
        this.busy=true;this.view.partySaving=true;submit.disabled=back.disabled=true;
        summary.textContent='正在保存待审核记录…';
        try{
          const result=await backend({...req,op:'extract-confirm',token:preview.token});
          new Notice(result.batchId+' · 新增待审核 '+result.added+' 笔');
          this.busy=false;this.view.partySaving=false;
          if(!this.closed)await this.showGroup();
          else if(this.view.alive)await this.view.reload(true);
        }catch(e){
          summary.textContent=e.message;back.disabled=false;
          if(this.closed||e.committed)new Notice(e.message,9000);
        }finally{this.busy=false;this.view.partySaving=false;}
      },'primary');
    }catch(e){summary.textContent=e.message;summary.classList.add('warn');}
  }
  async showGroup(){
    const v=this.view,g=this.g;
    v.refreshNeeded=false;this.close();
    if(!v.alive)return;
    await v.go(this.req.scope,null,'parties');
    if(v.alive&&v.partyMode==='parties'&&v.partyState&&v.scope===this.req.scope){
      Object.assign(v.partyState,{key:partyKey(g.来源,g.交易对方),term:g.交易对方,source:g.来源,
        direction:'',keyword:'',narrow:'all',show:80});
      v.paint();
    }
  }
  onClose(){
    this.closed=true;this.view.dialog=null;
    if(this.view.refreshNeeded&&!this.busy){this.view.refreshNeeded=false;this.view.reload(true);}
  }
}

function renderPartyDetail(view,wrap,s,g){
  const hero=div(wrap,'pli-hero'),title=div(hero,'pli-heading');
  const head=div(title,'pli-heading-row');srcIcon(head,g);el(head,'h1','',g.交易对方);
  if(view.scope==='test')badge(head,'测试库','test');
  div(title,'pli-subtitle',g.来源+' · '+g.笔数+' 笔待审核 · '+g.异常+' 笔需单独核对');
  const manual=g.rows.filter(reviewLater);
  btn(hero,'全组单独核对 '+manual.length+' 笔','list-checks',()=>partyReview(view,manual)).disabled=!manual.length;
  const flows=['支出','收入','其他'].filter(k=>g[k]);
  if(flows.length===1)s.direction=flows[0];
  const filters=div(wrap,'pli-tools pli-pcontrols');
  function switchFilter(k,value){s[k]=value;s.show=80;s.pick.clear();view.paint();}
  const flowOptions=flows.map(k=>[k,k,g[k]]);
  if(flows.length>1)flowOptions.unshift(['','全部方向',g.笔数]);
  choice(filters,flowOptions,s.direction,x=>switchFilter('direction',x),'pli-tabs');
  const side=div(filters,'pli-party-actions');
  partySelect(side,'处理情况',[['all','全部待审'],['available','可选记录'],['manual','单独核对'],['marked','已存草稿'],['empty','未分类']],s.narrow,
    x=>switchFilter('narrow',x));
  partySearch(side,'商品、说明、日期或金额',s.keyword,x=>{s.keyword=x;s.pick.clear();s.show=80;draw();});
  const bar=div(wrap,'pli-pbar'),body=div(wrap,'pli-pdetail'),list=div(body,'pli-pitems'),panel=div(body,'pli-pform');
  const toast=div(panel,'pli-pnotice');toast.setAttribute('role','status');
  const form=div(panel,'');
  let visible=[],eligible=[],planned=null;
  function draw(){
    bar.replaceChildren();list.replaceChildren();
    const q=s.keyword.trim().toLowerCase().replace(/,/g,'');
    visible=g.rows.filter(r=>(!s.direction||flowOf(r)===s.direction)&&
      (s.narrow==='manual'?reviewLater(r):s.narrow==='available'?!manualRow(r):s.narrow==='marked'?r.草稿:s.narrow==='empty'?!r.草稿:true)&&
      [r.摘要,r.日期,r.金额,number(r),r.批次,r.草稿?.说明,draftLabel(r),refundSummary(r),...Object.values(r.原始||{})].join(' ').toLowerCase().replace(/,/g,'').includes(q));
    eligible=visible.filter(r=>!manualRow(r)&&s.direction&&flowOf(r)===s.direction);
    s.pick=new Set(eligible.filter(r=>s.pick.has(r.版本)).map(r=>r.版本));
    const selected=eligible.filter(r=>s.pick.has(r.版本));
    const lbl=el(bar,'label','pli-pcheck'),all=el(lbl,'input','');all.type='checkbox';
    all.checked=!!eligible.length&&selected.length===eligible.length;all.indeterminate=!!selected.length&&!all.checked;
    all.disabled=!eligible.length;span(lbl,'',s.direction?'全选可处理的 '+eligible.length+' 笔':'请先选择收支方向');
    all.addEventListener('change',()=>{s.pick=new Set(all.checked?eligible.map(r=>r.版本):[]);draw();});
    div(bar,'pli-grow');btn(bar,'逐笔查看 '+visible.length+' 笔','',()=>partyReview(view,visible),'plain').disabled=!visible.length;
    if(!visible.length)div(list,'pli-empty','没有匹配的记录，请调整筛选条件。');
    for(const r of visible.slice(0,s.show)){
      const row=div(list,'pli-pitem');
      const tick=el(row,'input','');tick.type='checkbox';tick.disabled=!s.direction||manualRow(r);
      tick.setAttribute('aria-label','选择 '+number(r));tick.checked=s.pick.has(r.版本);
      if(tick.checked)row.classList.add('is-picked');
      tick.addEventListener('change',()=>{
        if(tick.checked)s.pick.add(r.版本);else s.pick.delete(r.版本);
        row.classList.toggle('is-picked',tick.checked);
        all.checked=!!eligible.length&&s.pick.size===eligible.length;all.indeterminate=!!s.pick.size&&!all.checked;renderForm();
      });
      const txt=div(row,'pli-pitem-body');
      const meta=div(txt,'pli-title-line');
      span(meta,'pli-small',number(r)+' · '+labelTime(r.日期)+' · '+r.批次);
      if(manualRow(r))badge(meta,'单独核对','warn');
      else if(r.草稿)badge(meta,'已存草稿','done');
      const raw=r.原始||{};
      const desc=[raw.商品说明||raw.商品,raw.交易分类||raw.交易类型,r.摘要].find(only);
      div(txt,'pli-pitem-label',desc);
      div(txt,'pli-small',[r.方向,account(r),raw.当前状态||raw.交易状态].filter(only).join(' · '));
      if(r.草稿)div(txt,'pli-pmark',draftLabel(r));
      const relation=refundSummary(r);
      if(relation)div(txt,'pli-small',(r.关联原单?'关联原单 · ':'关联退款 · ')+relation);
      if(manualRow(r))div(txt,'pli-small warn',r.单独核对?.join('。')||'关联退款须单独核对');
      else if(r.批审限制)div(txt,'pli-small warn',r.草稿.性质==='支出'?r.批审限制:'请逐笔核对实际性质和账户');
      else if(needsNote(r))div(txt,'pli-small warn',why(r));
      const end=div(row,'pli-pend');
      el(end,'strong','',amount(r));btn(end,'核对','',()=>partyReview(view,visible,r),'plain');
    }
    if(visible.length>s.show)btn(list,'继续显示 · 还剩 '+(visible.length-s.show)+' 笔','chevron-down',()=>{s.show+=80;draw();},'pli-more');
    renderForm();
  }
  function renderForm(){
    form.replaceChildren();toast.textContent='';
    const selected=eligible.filter(r=>s.pick.has(r.版本));
    const h=div(form,'pli-title-line');el(h,'strong','','统一分类');div(h,'pli-grow');badge(h,'已选 '+selected.length+' 笔','done');
    if(!selected.length){
      div(form,'pli-phelp',!s.direction?'同一对方可能既有转入又有转出，请先选方向。':
        eligible.length?'勾选相同性质的记录，先保存分类草稿。可分多次选择，未勾选的保留原样。':'当前记录需要逐笔核对，或已被筛选条件排除。');
      return;
    }
    const first=selected[0].草稿;
    const sameDraft=first&&selected.every(r=>JSON.stringify(r.草稿)===JSON.stringify(first));
    const draft=planned||(sameDraft?first:{});
    div(form,'pli-pamount',s.direction+'合计 '+partySum(selected));
    const controls=div(form,'pli-pfields');
    const fieldSelect=(name,items,value,placeholder)=>{
      const holder=el(controls,'label','');span(holder,'',name);
      const options=[['',placeholder],...items.map(x=>[x,x])];
      return partySelect(holder,name,options,value||'');
    };
    const kind=fieldSelect('交易性质',[s.direction,'转账','借款','还款'],draft.性质,'请选择性质');
    const category=fieldSelect('一级分类',view.data.categories,draft.一级分类,'保留原建议');
    const subLabel=el(controls,'label','');span(subLabel,'','二级分类');
    const sub=el(subLabel,'input','');sub.type='text';sub.value=draft.二级分类||'';
    sub.placeholder='保留原建议，或输入分类';sub.setAttribute('aria-label','二级分类');
    const options=el(subLabel,'datalist','');options.id='pli-sub-'+Date.now();
    sub.setAttribute('list',options.id);
    function suggest(){
      options.replaceChildren();
      for(const name of subcategories[category.value]||[])el(options,'option','').value=name;
    }
    category.addEventListener('input',()=>{sub.value='';suggest();});suggest();
    const purpose=fieldSelect('支出用途',purposes,draft.支出用途,'留待补充');
    const reimbursementLabelEl=el(controls,'label','');span(reimbursementLabelEl,'','报销账户');
    const reimbursement=el(reimbursementLabelEl,'input','');reimbursement.type='text';
    reimbursement.value=draft.报销账户||'';reimbursement.setAttribute('aria-label','报销账户');
    reimbursement.placeholder='选填，仅作报销备注';
    const projectLabel=el(controls,'label','');span(projectLabel,'','项目');
    const project=el(projectLabel,'input','');project.type='text';project.value=draft.项目||'';
    project.placeholder='选填';project.setAttribute('aria-label','项目');
    const accounts=['转出账户','转入账户'].map(name=>{
      const label=el(controls,'label','');span(label,'',name);
      const input=el(label,'input','');input.type='text';input.value=draft[name]||'';
      input.placeholder='可留空，或同时填写双方账户';input.setAttribute('aria-label',name);
      return {name,label,input};
    });
    const noteLabel=el(controls,'label','');span(noteLabel,'','共同说明');
    const note=el(noteLabel,'textarea','');note.value=draft.说明||'';note.maxLength=1000;
    note.placeholder='填写已核实的商品、用途或往来事由';
    const info=div(form,'pli-small');
    const actions=div(form,'pli-pbuttons');
    const rows=selected.map(r=>({编号:r.编号,版本:r.版本}));
    const request={scope:view.scope,batch:view.batch,rows};
    const getDraft=()=>{
      const value={性质:kind.value};
      if(kind.value==='支出'){
        if(category.value)value.一级分类=category.value;
        if(category.value&&sub.value.trim())value.二级分类=sub.value.trim();
        if(purpose.value)value.支出用途=purpose.value;
        if(purpose.value==='公司代报销'&&reimbursement.value.trim())value.报销账户=reimbursement.value.trim();
        if(project.value.trim())value.项目=project.value.trim();
        }else if(['转账','还款'].includes(kind.value)){
          for(const {name,input} of accounts)if(input.value.trim())value[name]=input.value.trim();
      }
      if(note.value.trim())value.说明=note.value.trim();
      return value;
    };
    function refreshButtons(){
      const edits=getDraft();toast.textContent='';actions.replaceChildren();
      const expense=kind.value==='支出';
      const isSaved=sameDraft&&sameDraftFields(edits,first);
      for(const {label} of accounts)label.hidden=!['转账','还款'].includes(kind.value);
      category.parentElement.hidden=purpose.parentElement.hidden=projectLabel.hidden=!expense;
      reimbursementLabelEl.hidden=!expense||purpose.value!=='公司代报销';
      subLabel.hidden=!expense||!category.value;
      info.textContent=expense?'仅成功的普通商户支出可合并审核。请指定分类和用途，有疑点时填写共同说明。':
        kind.value==='借款'?'仅标记借款，借入或借出及往来账户需单独核对。':'保存分类后仍待审核，转账和还款需逐笔核对两端账户。';
      if(selected.some(r=>r.草稿)&&!isSaved)info.textContent+=' 保存将替换所选记录的旧草稿。';
      if(!isSaved)btn(actions,'保存 '+selected.length+' 笔草稿','save',()=>save(request,edits),'primary').disabled=!kind.value;
      if(selected.every(r=>r.草稿))btn(actions,'清除所选草稿','eraser',()=>save(request,null));
      const blocked=selected.filter(r=>r.批审限制);
      if(isSaved&&expense&&category.value&&purpose.value&&!blocked.length){
        btn(actions,'预览批量入账','eye',()=>preview(request,selected),'primary');
      }else if(isSaved&&expense&&category.value&&purpose.value&&blocked.length){
        info.textContent=blocked.length+' 笔暂不能批量入账。'+blocked[0].批审限制;
        if(blocked.length<selected.length)btn(actions,'仅选可预览的 '+(selected.length-blocked.length)+' 笔','check',()=>{
          s.pick=new Set(selected.filter(r=>!r.批审限制).map(r=>r.版本));draw();
        });
      }
      if(isSaved)btn(actions,'逐笔核对所选','list-checks',()=>partyReview(view,selected));
    }
    controls.addEventListener('input',()=>{planned=getDraft();refreshButtons();});refreshButtons();
  }
  async function run(fn){
    if(view.partySaving||!wrap.isConnected)return;
    view.partySaving=true;wrap.inert=true;wrap.setAttribute('aria-busy','true');toast.textContent='正在校验…';
    try{await fn();}
    catch(e){
      toast.textContent=e.message;
      if(e.committed){new Notice(e.message,9000);s.pick.clear();await view.reload(true);}
    }finally{
      view.partySaving=false;wrap.inert=false;wrap.removeAttribute('aria-busy');
      if(view.refreshNeeded&&view.alive&&!view.dialog){view.refreshNeeded=false;await view.reload(true);}
    }
  }
  function save(request,draft){
    return run(async()=>{
      const result=await backend({...request,op:'draft',draft});
      new Notice((draft?'已保存':'已清除')+result.count+' 笔草稿，仍为待审核');
      if(!view.alive)return;
      const ids=new Set(request.rows.map(x=>x.编号));
      s.pick.clear();s.narrow='all';s.keyword='';view.refreshNeeded=false;
      await view.reload(true);
      if(draft&&view.alive&&view.partyState===s&&view.partyData?.items){
        for(const r of view.partyData.items)if(ids.has(r.编号)&&r.草稿&&
          sameDraftFields(draft,r.草稿))s.pick.add(r.版本);
        view.paint();
      }
    });
  }
  function preview(request,selected){
    return run(async()=>{
      const data=await backend({...request,op:'group-preview'});
      if(!view.alive||!wrap.isConnected)return;
      toast.textContent='';
      const modal=new GroupPreview(view,request,data,g.交易对方,selected);
      view.dialog=modal;modal.open();
    });
  }
  draw();
}
class GroupPreview extends Modal {
  constructor(view,req,data,name,selected){
    super(view.app);Object.assign(this,{view,req,data,name,selected});
  }
  onOpen(){
    this.modalEl.classList.add('pli-theme','pli-gpreview');
    const p=this.contentEl,{req,data}=this;
    const top=div(p,'pli-title-line');el(top,'h2','','批量入账预览');
    badge(top,SCOPES[req.scope],req.scope==='test'?'test':'warn');
    div(p,'pli-pamount',this.name+' · '+data.count+' 笔 · '+money(data.amount));
    const detail=div(p,'pli-plines');
    const byId=new Map(this.selected.map(r=>[r.编号,r]));
    for(const row of data.lines){
      const r=byId.get(row.编号),line=row.分录;
      const box=div(detail,'pli-preview-line');
      const title=div(box,'pli-title-line');
      el(title,'strong','',number(r)+' · '+money(line.金额));
      span(title,'pli-small',r.来源+' · '+r.批次+' · '+labelTime(r.日期));
      div(box,'',[line.一级分类,line.二级分类,line.支出用途,line.项目,line.账户].filter(only).join(' · '));
      if(only(line.备注))div(box,'pli-small',line.备注);
      if(only(row.说明))div(box,'pli-small','核实说明 · '+row.说明);
    }
    div(p,'pli-phelp',req.scope==='test'?'仅写入测试账本。':'确认后将写入正式账本，并更新审核状态。');
    const msg=div(p,'pli-pnotice');msg.setAttribute('role','status');
    const actions=div(p,'pli-party-actions');
    const cancel=btn(actions,'返回核对','',()=>this.close());
    const confirm=btn(actions,req.scope==='test'?'确认测试入账':'确认正式入账','check',async()=>{
      if(this.busy||this.closed)return;
      this.busy=true;confirm.disabled=cancel.disabled=true;
      this.view.partySaving=true;msg.textContent='正在保存，请勿重复提交。';
      try{
        const res=await backend({...req,op:'group-commit',token:data.token});
        new Notice(SCOPES[req.scope]+'已入账 '+res.count+' 笔');
      }catch(e){new Notice(e.message+' 请刷新核对状态。',9000);}
      finally{
        this.view.partySaving=false;this.view.refreshNeeded=false;this.busy=false;
        this.view.partyState?.pick.clear();if(!this.closed)this.close();
        if(this.view.alive)await this.view.reload(true);
      }
    },'primary');
  }
  onClose(){
    this.closed=true;this.view.dialog=null;
    if(this.view.refreshNeeded&&!this.busy){this.view.refreshNeeded=false;this.view.reload(true);}
  }
}
