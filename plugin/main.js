'use strict';
const { Plugin, ItemView, Modal, Notice, setIcon } = require('obsidian');
const { execFile } = require('child_process');
const { mountEditor, purposes, subcategories } = require('./editor');
const { python, bridge } = require('./local-config');
const VIEW = 'personal-ledger-imports';
const SCOPES = {live:'正式库',test:'测试库'};
const only = (x) => x !== undefined && x !== null && !['','/','—'].includes(String(x).trim());
const neutral = x => only(x) ? String(x) : '—';
const channel = x => x === '微信导入' ? 'wx' : 'ali';
const waiting = r => r.状态 === '待审核';
const flagged = r => waiting(r) && r.疑点.length > 0;
const needsNote = r => r.需说明 ?? flagged(r);
const number = r => r.编号 == null ? '原表 ' + r.本批行 : '#' + String(r.编号).padStart(2,'0');
const amount = r => (r.方向==='收入'?'+':r.方向==='支出'?'−':'') + '¥' + r.金额;
const tone = r => r.方向==='收入'?'positive':r.方向==='支出'?'expense':'neutral';
const labelTime = date => String(date || '').slice(0,16);
const money = x => '¥' + Number(String(x).replace(/,/g,'')).toLocaleString('zh-CN',{minimumFractionDigits:2, maximumFractionDigits:2});
const listTitle = x => x.来源+' · '+x.编号;
const same = (a,b) => a.编号 === b.编号 && a.本批行 === b.本批行;
function backend(req) {
  return new Promise((resolve,reject) => {
    const proc = execFile(python, ['-E','-s','-B',bridge], {
      windowsHide:true, timeout:60000, maxBuffer:32*1024*1024, encoding:'utf8'
    }, (err,out) => {
      let data;
      try { data=JSON.parse(out.replace(/^\uFEFF/,'')); }
      catch { return reject(new Error(err?.code === 'ENOENT'?'找不到本机记账程序，请检查安装路径。':'无法读取记账程序的返回值。请先刷新核对状态。')); }
      if (!data.ok) {
        const e=new Error(data.error || '操作失败，请刷新后重试。');
        e.committed=!!data.committed;
        reject(e);
      } else resolve(data);
    });
    proc.stdin.on('error',()=>{});
    proc.stdin.end(JSON.stringify(req),'utf8');
  });
}
function el(parent,tag,cls,text){
  const n=parent.ownerDocument.createElement(tag);
  if(cls) n.className=cls;
  if(text!=null) n.textContent=String(text);
  parent.appendChild(n);return n;
}
const div=(p,c,t)=>el(p,'div',c,t);
const span=(p,c,t)=>el(p,'span',c,t);
function glyph(p,icon,cls=''){
  const n=span(p,'pli-icon '+cls);setIcon(n,icon);n.setAttribute('aria-hidden','true');return n;
}
function btn(p,txt,icon,fn,cls='',tip){
  const b=el(p,'button','pli-btn '+cls); b.type='button';
  if(icon)glyph(b,icon);
  if(txt)span(b,'',txt);
  if(tip){b.title=tip;b.setAttribute('aria-label',tip);}
  b.addEventListener('click',fn);
  return b;
}
function field(p,name,value){
  const pair=div(p,'pli-pair');
  span(pair,'',name);span(pair,'',neutral(value));
  return pair;
}
function refundSummary(r){
  const original=r.关联原单;
  if(original)return [number(original),money(original.金额),original.状态,original.批次].join(' · ');
  if(!r.关联退款?.length)return '';
  return r.关联退款.length+' 笔 · '+r.关联退款.map(x=>number(x)+' '+money(x.金额)).join('、');
}
function refundDetails(p,r){
  const original=r.关联原单;
  if(original){
    el(p,'h3','','关联支出');
    field(p,'审核编号',original.批次+' · '+number(original));
    field(p,'支出时间',labelTime(original.日期));
    field(p,'原单金额',money(original.金额)+' · '+original.状态);
    if(original.状态==='已入账'&&original.已记编号?.length)
      field(p,'账本编号',original.已记编号.join('、'));
    else if(waiting(r)&&waiting(original))div(p,'pli-small','请先审核原支出，入账后才能关联账本编号。');
  }
  if(r.关联退款?.length){
    el(p,'h3','','关联退款 · '+r.关联退款.length+' 笔');
    for(const x of r.关联退款)
      field(p,number(x),[money(x.金额),x.状态,x.批次,labelTime(x.日期)].join(' · '));
  }
}
function choice(parent,values,active,fn,cls=''){
  const root=div(parent,'pli-choices '+cls);
  for(const [key,caption,n] of values){
    const a=btn(root,caption,'',()=>fn(key),key===active?'is-chosen':'');
    a.setAttribute('aria-pressed',String(key===active));
    if(n!=null)span(a,'pli-counter',n);
  }
  return root;
}
function badge(parent,text,cls=''){
  return span(parent,'pli-badge '+cls,text);
}
function status(p,r){
  if(flagged(r)){const tag=badge(p,needsNote(r)?'有疑点':'待补充','warn');glyph(tag,'alert-circle');}
  else badge(p,r.状态,waiting(r)?'wait':r.状态==='已入账'?'done':'');
}
function payee(r){
  const raw=r.原始||{};
  const value=raw.交易对方;
  return only(value)&&value!==r.摘要 ? value : '';
}
function account(r){
  const o=r.原始||{};
  const a=o.支付方式||o['收/付款方式'];
  if(only(a))return a;
  return o.当前状态==='已存入零钱'?'微信零钱':null;
}
function actionLabel(lines){
  return (lines||[]).map(v=>[v.一级分类,v.二级分类].filter(only).join(' / ')||v.类型).join(' + ') || '待确认用途';
}
function why(r){
  const notes=r.疑点;
  if(!notes.length) return '';
  const linked=notes.find(x=>x.includes('两笔转入相隔'));
  if(linked) return '同一联系人有多笔同额往来。'+linked.split('。').find(s=>s.includes('两笔转入相隔'))+'。';
  if(r.摘要==='零钱提现'&&r.建议.length===2)return '核对到账 '+money(r.建议[0].金额)+' 及手续费 '+money(r.建议[1].金额)+'。';
  return notes[0];
}
function signIcon(parent,r) {
  const chosen= r.摘要.includes('提现')?'landmark':r.摘要.includes('转账')?'arrow-right-left':
    r.摘要.includes('红包')?'gift':r.摘要.includes('顺丰')?'package':r.摘要.includes('保洁')?'sparkles':
    r.摘要.includes('蜜雪')?'cup-soda':r.方向==='收入'?'arrow-down-left':'shopping-bag';
  glyph(parent,chosen,'pli-symbol '+tone(r));
}
function srcIcon(parent,b){
  glyph(parent,b.来源==='微信导入'?'messages-square':'wallet','pli-symbol '+channel(b.来源));
}
function openNote(app,scope,id){
  const prefix='财务/导入记录库/';
  const file=prefix+(scope==='test'?'测试/':'')+(id?'批次/'+id:(scope==='test'?'测试记录':'导入记录库'))+'.md';
  const note=app.vault.getAbstractFileByPath(file);
  if(!note)return new Notice('暂未找到对应记录页，请先刷新导入记录。');
  app.workspace.getLeaf('tab').openFile(note);
}
// include parties.js

class LedgerView extends ItemView {
  constructor(leaf,plugin) {
    super(leaf); this.plugin=plugin;
    this.scope=null;this.batch=null;this.filter='all';this.term='';this.layout='cards';this.revision=0;this.shown=36;
  }
  getViewType(){return VIEW;}
  getDisplayText(){return this.partyMode?'交易对方':'导入记录';}
  getIcon(){return 'files';}
  getState(){return {scope:this.scope,batch:this.batch,layout:this.layout,partyMode:this.partyMode||''};}
  async setState(state,result){
    if(SCOPES[state?.scope])this.scope=state.scope;
    if(state?.batch)this.batch=state.batch;
    if(state?.layout==='rows')this.layout='rows';
    if(['parties','party-counts'].includes(state?.partyMode))this.partyMode=state.partyMode;
    await super.setState(state,result);
  }
  async onOpen(){
    this.contentEl.classList.add('pli-root','pli-theme');
    this.alive=true;
    await this.reload();
  }
  async onClose(){
    this.alive=false;this.revision++;this.dialog?.close();this.contentEl.replaceChildren();
  }
  async go(scope,batch=null,mode=''){
    if(this.partySaving)return;
    this.partyMode=mode;this.partyState=null;
    this.scope=scope;this.batch=batch;this.filter='all';this.term='';this.expanded=false;this.shown=36;
    this.contentEl.scrollTop=0;
    this.app.workspace.requestSaveLayout();
    await this.reload();
  }
  async reload(keep=false){
    const rev=++this.revision, top=keep?this.contentEl.scrollTop:0;
    const root=this.contentEl;
    if(!this.data){root.replaceChildren();div(root,'pli-empty','正在读取本地导入记录…');}
    root.setAttribute('aria-busy','true');
    try {
      const data=await backend({op:'list'});
      if(!this.alive||this.revision!==rev)return;
      if(!this.scope)this.scope=data.scopes.live.batches.length||!data.scopes.test.batches.length?'live':'test';
      if(this.batch && !data.scopes[this.scope].batches.some(b=>b.编号===this.batch))this.batch=null;
      const groups=this.partyMode?await backend({op:this.partyMode,scope:this.scope,batch:this.batch}):null;
      const detail=this.batch && !groups ? await backend({op:'detail',scope:this.scope,batch:this.batch}):null;
      if(!this.alive||this.revision!==rev)return;
      this.data=data;this.detail=detail;this.partyData=groups; this.paint(); root.scrollTop=top;
    } catch(e) {
      if(!this.alive||this.revision!==rev)return;
      this.data=null; root.replaceChildren(); const block=div(root,'pli-empty');
      div(block,'',e.message);btn(block,'重新读取','refresh-cw',()=>this.reload(),'primary');
      if(this.partyMode)btn(block,'返回导入记录','arrow-left',()=>this.go(this.scope,this.batch));
    } finally {
      if(this.revision===rev)root.removeAttribute('aria-busy');
    }
  }
  paint(){
    this.contentEl.replaceChildren();
    const wrap=div(this.contentEl,'pli-wrap');
    if(this.partyMode)return renderParties(this,wrap);
    const nav=div(wrap,'pli-nav');
    if(this.detail){
      btn(nav,'导入记录','arrow-left',()=>this.go(this.scope),'plain');
      glyph(nav,'chevron-right','muted');
      span(nav,'pli-code',this.batch);
    }else{
      glyph(nav,'wallet','muted');
      span(nav,'pli-code','个人账本');
      glyph(nav,'chevron-right','muted');span(nav,'pli-code','导入记录');
    }
    div(nav,'pli-grow');
    choice(nav,Object.entries(SCOPES),this.scope,k=>{if(k!==this.scope)this.go(k);},'pli-mode');
    btn(nav,'','refresh-cw',()=>this.reload(true),'square','刷新本地数据');
    btn(nav,'','file-text',()=>openNote(this.app,this.scope,this.batch),'square','打开对应的 Obsidian 笔记');
    const hero=div(wrap,'pli-hero'),title=div(hero,'pli-heading');
    const head=div(title,'pli-heading-row');
    if(this.detail)srcIcon(head,this.detail.batch);
    el(head,'h1','',this.detail?this.detail.batch.来源:'导入记录');
    if(this.scope==='test')badge(head,'测试库','test');
    if(this.detail){
      const x=this.detail.batch;
      const meta=div(title,'pli-subtitle');
      span(meta,'',labelTime(x.导入时间)+' 导入');
      btn(meta,this.expanded?'收起批次信息':'批次信息',this.expanded?'chevron-up':'chevron-down',()=>{this.expanded=!this.expanded;this.paint();},'plain');
      const actions=div(hero,'pli-party-actions');
      btn(actions,'按交易对方','users',()=>this.go(this.scope,this.batch,'parties'));
      const start=btn(actions,'逐笔核对','list-checks',()=>this.review(this.filtered.find(waiting)),'primary');
      this.start=start;
      if(this.expanded){
        const info=div(wrap,'pli-meta');
        field(info,'源文件',x.文件名);field(info,'数据范围',x.工作表+' · 第 '+x.首行+'–'+x.末行+' 行');
        field(info,'读取结果','读取 '+x.读取+' 条，新增 '+x.新增+' 条，重复 '+x.重复+' 条');
        field(info,'文件指纹',x.指纹);
      }
    }else{
      div(title,'pli-subtitle',this.scope==='test'?'测试库独立保存，审核结果不影响正式账本。':'选择批次，逐笔核对原始账单与入账信息。');
      btn(hero,'按交易对方','users',()=>this.go(this.scope,null,'parties'),'primary');
    }
    this.drawStats(wrap);
    this.tools=div(wrap,'pli-tools');
    this.results=div(wrap,'pli-results');
    this.drawTools();this.drawResults();
  }
  drawStats(wrap){
    const s=this.data.scopes[this.scope], b=this.detail?.batch;
    const box=div(wrap,'pli-stats');
    const rows=this.detail?.items||[];
    const total=b?rows.length:s.total;
    const pending=b?rows.filter(waiting).length:s.pending;
    const flaggedN=b?rows.filter(flagged).length:s.flagged;
    const complete=Math.max(0,total-pending);
    const parts=[[b?'批次明细':'导入批次',b?total:s.batches.length,b?'笔':'批','layers'],
      ['待审核',pending,'笔','clock-3'],['有疑点',flaggedN,'笔','alert-circle']];
    for(const [key,n,unit,ico] of parts){
      const m=div(box,'pli-stat'+(ico==='alert-circle'?' is-alert':''));
      const label=div(m,'pli-stat-label');glyph(label,ico);span(label,'',key);
      const val=div(m,'pli-val');el(val,'strong','',n);span(val,'',unit);
    }
    const progress=div(box,'pli-stat pli-overall');
    const label=div(progress,'pli-stat-label');glyph(label,'circle-check');span(label,'','审核进度');
    span(label,'pli-progress-label',complete+' / '+total);
    this.bar(progress,complete,total);
  }
  bar(p,n,total){
    const bar=div(p,'pli-track');
    div(bar,'pli-complete').style.width=(total?Math.round(1000*n/total)/10:0)+'%';
  }
  drawTools(){
    this.tools.replaceChildren();
    const rows=this.detail?.items||[];
    const opts=this.detail?[
      ['all','全部',rows.length],['flag','有疑点',rows.filter(flagged).length],
      ['wait','待审核',rows.filter(waiting).length],
      ['clean','无疑点',rows.filter(x=>waiting(x)&&!flagged(x)).length],
      ['done','已处理',rows.filter(x=>!waiting(x)).length]
    ]:[['all','全部来源'],['微信导入','微信导入'],['支付宝导入','支付宝导入']];
    choice(this.tools,opts,this.filter,k=>{this.filter=k;this.shown=36;this.drawTools();this.drawResults();},'pli-tabs');
    const right=div(this.tools,'pli-find');
    const search=div(right,'pli-search'); glyph(search,'search');
    const input=el(search,'input','');input.type='search';input.placeholder=this.detail?'搜索对方、金额、用途':'搜索批次、文件名';
    input.setAttribute('aria-label',input.placeholder);input.value=this.term;
    input.addEventListener('input',()=>{this.term=input.value;this.shown=36;this.drawResults();});
    if(this.detail){
      const modes=div(right,'pli-choices pli-layout');
      for(const [id,icon,label] of [['cards','layout-grid','卡片视图'],['rows','list','列表视图']]){
        const b=btn(modes,'',icon,()=>{this.layout=id;this.drawTools();this.drawResults();this.app.workspace.requestSaveLayout();},
          this.layout===id?'is-chosen square':'square',label);
        b.setAttribute('aria-pressed',String(this.layout===id));
      }
    }
  }
  drawResults(){
    const host=this.results;host.replaceChildren();
    const q=this.term.trim().toLowerCase().replace(/[,，¥￥]/g,'');
    const matches=t=>String(t).toLowerCase().replace(/[,，¥￥]/g,'').includes(q);
    if(!this.detail){
      const batches=this.data.scopes[this.scope].batches;
      const shown=batches.filter(b=>(this.filter==='all'||this.filter===b.来源)&&matches([b.编号,b.文件名,b.来源,b.导入时间]));
      if(!shown.length)return this.empty(batches.length===0? '暂无'+(this.scope==='live'?'正式':'测试')+'导入记录':'没有符合条件的批次');
      for(const b of shown.slice(0,this.shown))this.batchRow(host,b);
      this.more(shown.length);return;
    }
    const keep={all:()=>true,flag:flagged,wait:waiting,clean:r=>waiting(r)&&!flagged(r),done:r=>!waiting(r)};
    const filtered=this.filtered=this.detail.items.filter(r=>(keep[this.filter]||keep.all)(r)&&
      matches([r.摘要,r.编号,number(r),r.日期,r.金额,r.方向,r.来源,actionLabel(r.建议),r.疑点,r.单号尾号,...Object.values(r.原始||{}),draftLabel(r),refundSummary(r)]));
    this.start.disabled=!filtered.some(waiting);
    if(!filtered.length)return this.empty('没有符合条件的记录');
    const grid=div(host,'pli-grid '+(this.layout==='rows'?'as-rows':''));
    for(const r of filtered.slice(0,this.shown))this.card(grid,r);
    this.more(filtered.length);
  }
  empty(text){
    const p=div(this.results,'pli-empty');glyph(p,'inbox');div(p,'',text);
    if(this.filter!=='all'||this.term)btn(p,'清除筛选','rotate-ccw',()=>{this.filter='all';this.term='';this.drawTools();this.drawResults();});
    else if(!this.detail){
      const other=this.scope==='test'?'live':'test';
      if(this.data.scopes[other].batches.length)btn(p,'查看'+SCOPES[other],'arrow-right',()=>this.go(other));
      else div(p,'pli-muted','通过对话导入账单后，可在这里选择批次。');
    }
  }
  more(total){
    if(total>this.shown)btn(this.results,'继续显示 · 还剩 '+(total-this.shown)+' 条','chevron-down',()=>{this.shown+=36;this.drawResults();},'pli-more');
  }
  batchRow(p,b){
    const row=el(p,'button','pli-batch');row.type='button';row.addEventListener('click',()=>this.go(this.scope,b.编号));
    const top=div(row,'pli-batch-main');srcIcon(top,b);
    const body=div(top,'pli-batch-body'), title=div(body,'pli-title-line');
    el(title,'strong','',listTitle(b));
    badge(title,b.新增===0?'全部重复':b.待审核?'待审核':'已处理',b.待审核?'wait':'done');
    div(body,'pli-file',b.文件名).title=b.文件名;
    div(body,'pli-small',labelTime(b.导入时间)+'  ·  读取 '+b.读取+' 条  ·  新增 '+b.新增+' 条  ·  重复 '+b.重复+' 条');
    const summary=div(row,'pli-batch-sum');
    for(const k of ['待审核','其中有疑点']){
      const cell=div(summary,'');el(cell,'strong',k==='其中有疑点'?'warn':'',b[k]);span(cell,'',k);
    }
    const end=div(row,'pli-enter','查看明细');glyph(end,'chevron-right');
  }
  card(p,r){
    const card=el(p,'button','pli-card');card.type='button';
    card.setAttribute('aria-label',[number(r),r.摘要,amount(r),flagged(r)?'有疑点':r.状态].join(' '));
    card.addEventListener('click',()=>this.review(r));
    const top=div(card,'pli-card-head');signIcon(top,r);
    const body=div(top,'pli-card-title');
    el(body,'strong','',r.摘要).title=r.摘要;
    div(body,'pli-small',number(r)+'  ·  '+r.日期.slice(5));
    status(top,r);
    const val=div(card,'pli-amountline');
    el(val,'strong','pli-amount '+tone(r),amount(r));
    span(val,'pli-direction',r.方向);
    const fields=div(card,'pli-card-fields');
    field(fields,r.关联原单?'原表渠道':r.方向==='收入'?'收款账户':r.方向==='支出'?'付款方式':'到账账户',account(r)||'未列明');
    field(fields,waiting(r)?(r.草稿?'分类草稿':'入账建议'):'处理结果',waiting(r)?draftLabel(r)||actionLabel(r.建议):r.状态);
    const relation=refundSummary(r);
    if(relation)field(fields,r.关联原单?'关联原单':'关联退款',relation).title=relation;
    const reason=div(card,'pli-reason '+(flagged(r)?'warn':''));
    glyph(reason,flagged(r)?'alert-circle':'circle-check');
    const message=waiting(r)?(why(r)||'未发现疑点，等待审核。'):(r.说明||r.状态);
    span(reason,'',message).title=message;
    const foot=div(card,'pli-card-foot');
    span(foot,'',r.来源+' · 原表第 '+r.本批行+' 行'+(r.重复?' · 重复':''));
    const cta=span(foot,'pli-go',waiting(r)?'核对这笔':'查看详情');glyph(cta,'arrow-up-right');
  }
  review(r){
    if(!r||this.dialog)return;
    this.dialog=new CheckModal(this,r);
    this.dialog.open();
  }
}

function bindNextShortcut(dialog) {
  if(dialog.releaseNextShortcut)return;
  const win=dialog.modalEl.ownerDocument.defaultView;
  const next=event=>{
    if(!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
        event.key!=='ArrowDown' || event.isComposing || dialog.closed || !dialog.modalEl.isConnected)return;
    const modals=dialog.modalEl.ownerDocument.querySelectorAll('.modal-container .modal');
    if(modals.length && modals[modals.length-1]!==dialog.modalEl)return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if(!event.repeat && !dialog.busy && dialog.i+1<dialog.rows.length)dialog.move(1);
  };
  win.addEventListener('keydown',next,true);
  dialog.releaseNextShortcut=()=>{win.removeEventListener('keydown',next,true);dialog.releaseNextShortcut=null;};
}
function nextHint(dialog){
  const b=Array.from(dialog.actions.querySelectorAll('button')).find(x=>x.textContent==='下一笔');
  if(!b)return;
  b.title='下一笔（Ctrl + ↓）';
  b.setAttribute('aria-keyshortcuts','Control+ArrowDown');
  b.setAttribute('aria-label','下一笔');
  const k=b.ownerDocument.createElement('kbd');
  k.textContent='Ctrl ↓';k.setAttribute('aria-hidden','true');b.appendChild(k);
}

class CheckModal extends Modal {
  constructor(view,row){
    super(view.app);
    this.view=view;this.scopeName=view.scope;this.batch=view.batch;
    this.rows=view.filtered.slice();this.i=this.rows.findIndex(x=>same(x,row));
    this.busy=false;this.closed=false;
  }
  onOpen(){
    this.modalEl.classList.add('pli-modal','pli-theme');
    bindNextShortcut(this);
    this.scope.register([], 'ArrowLeft',e=>this.key(e,-1));
    this.scope.register([], 'ArrowRight',e=>this.key(e,1));
    this.render();
  }
  key(e,n){
    if(e.target.closest?.('input,textarea,select,[contenteditable]'))return;
    this.move(n);return false;
  }
  onClose(){
    this.releaseNextShortcut?.();
    this.closed=true;this.view.dialog=null;
    this.contentEl.replaceChildren();
    if(this.view.refreshNeeded){this.view.refreshNeeded=false;this.view.reload(true);}
  }
  get item(){return this.rows[this.i];}
  move(delta){
    if(this.busy||!this.rows[this.i+delta])return;
    const skip=()=>{this.i+=delta;this.render();};
    if(!this.dirty)return skip();
    this.message.replaceChildren();span(this.message,'','本笔修改还未提交。');
    btn(this.message,'放弃修改并切换','',skip,'plain');
  }
  render(){
    const r=this.item;
    if(this.view.partyMode)this.batch=this.view.batch||r.批次;
    this.dirty=false;this.preview=null;this.operation='通过';
    const notes={'通过':r.草稿?.说明||'','排除':''};
    this.contentEl.replaceChildren();
    const top=div(this.contentEl,'pli-dialog-top');
    el(top,'strong','',waiting(r)?'逐笔核对':'交易详情');
    badge(top,SCOPES[this.scopeName],this.scopeName==='test'?'test':'done');
    span(top,'pli-small',this.batch+' · '+number(r));
    div(top,'pli-grow');
    btn(top,'','chevron-left',()=>this.move(-1),'square','上一笔（←）').disabled=!this.i;
    span(top,'pli-small',String(this.i+1)+' / '+this.rows.length);
    btn(top,'','chevron-right',()=>this.move(1),'square','下一笔（Ctrl + ↓ 或 →）').disabled=this.i===this.rows.length-1;
    const columns=div(this.contentEl,'pli-dialog-body');
    const raw=div(columns,'pli-source');
    const topLine=div(raw,'pli-title-line');
    signIcon(topLine,r);el(topLine,'strong','',r.摘要);status(topLine,r);
    const amountLine=div(raw,'pli-amountline');
    el(amountLine,'strong','pli-amount '+tone(r),amount(r));span(amountLine,'pli-small',r.方向);
    refundDetails(raw,r);
    if(r.疑点.length){
      const box=div(raw,'pli-alert');
      const h=div(box,'pli-title-line');glyph(h,'alert-circle');el(h,'strong','',waiting(r)?'需要核对':'原始疑点');
      for(const why of r.疑点)div(box,'',why);
    }
    el(raw,'h3','','原始账单');
    field(raw,'来源',r.来源+' · 原表第 '+r.本批行+' 行');
    for(const [key,value] of Object.entries(r.原始||{})){
      if(!['金额','收/支','金额(元)'].includes(key))field(raw,key,value);
    }
    if(r.单号尾号)field(raw,'交易单号','•••• '+r.单号尾号);
    if(r.重复)field(raw,'导入情况','重复导入，沿用已有记录');
    const pane=div(columns,'pli-form');
    if(waiting(r)){
      if(r.草稿){
        const hint=div(pane,'pli-draft-hint');
        el(hint,'strong','','分类草稿 · '+draftLabel(r));
        if(r.草稿.性质==='借款')div(hint,'','借款仅作标记，请先核对借入或借出及对应往来账户。');
        if(r.草稿.说明)div(hint,'',r.草稿.说明);
      }
      const title=div(pane,'pli-title-line');
      el(title,'h3','','审核处理');
      choice(title,[['通过','入账'],['排除','排除']],'通过',k=>{
        if(this.busy || k===this.operation)return;
        notes[this.operation]=this.note.value;this.note.value=notes[k];
        this.operation=k;this.changed();this.entryPanel.hidden=k!=='通过';
        this.excluded.hidden=k!=='排除';
        this.updateNote();
        for(const b of title.querySelectorAll('button')){
          const active=b.textContent===(k==='通过'?'入账':'排除');
          b.classList.toggle('is-chosen',active);b.setAttribute('aria-pressed',String(active));
        }
      },'pli-mode');
      this.entryPanel=div(pane,'pli-editor-body');
      this.editor=mountEditor(this.entryPanel,withDraft(r),this.view.data.categories,()=>this.changed());
      this.excluded=div(pane,'pli-exclude','排除后保留原始记录和审核说明，不生成收支或账户变动。');
      this.excluded.hidden=true;
      const note=el(pane,'label','pli-note');
      this.noteLabel=span(note,'','审核说明');
      this.note=el(note,'textarea','');
      if(r.草稿?.说明)this.note.value=r.草稿.说明;
      this.note.maxLength=1000;
      this.note.addEventListener('input',()=>this.changed());
      this.updateNote();
      this.confirmBox=div(pane,'pli-confirm-box');this.confirmBox.hidden=true;
    } else {
      el(pane,'h3','','处理结果');
      field(pane,'状态',r.状态);field(pane,'审核时间',r.审核时间); field(pane,'审核说明',r.说明);
      for(const line of r.已记分录||[])this.lineSummary(pane,line);
    }
    this.bottom=div(this.contentEl,'pli-dialog-bottom');
    this.message=div(this.bottom,'pli-message');
    this.message.setAttribute('role','status');
    this.actions=div(this.bottom,'pli-actions');
    this.drawActions();
  }
  updateNote(){
    this.noteLabel.textContent=this.operation==='排除'?'排除原因（必填）':needsNote(this.item)?'核实结果（必填）':'审核说明（选填）';
    this.note.placeholder=this.operation==='排除'?'记录不入账的原因':needsNote(this.item)?'说明已核实的用途、实际到账金额等':'可补充本笔说明';
  }
  changed(){
    this.dirty=true;this.preview=null;this.message.replaceChildren();
    this.confirmBox.hidden=true;this.drawActions();
  }
  drawActions(){
    const a=this.actions;a.replaceChildren();
    if(this.busy){btn(a,'正在处理…','loader',()=>{},'primary').disabled=true;return;}
    if(this.preview)btn(a,'返回修改','',()=>this.changed());
    else if(this.i<this.rows.length-1){btn(a,'下一笔','',()=>this.move(1));nextHint(this);}
    else btn(a,'关闭','',()=>this.close());
    if(waiting(this.item)){
      const text=this.operation==='通过'?'入账':'排除';
      const caption=this.preview?(this.scopeName==='test'?'确认测试'+text:'确认'+text):'预览'+text;
      btn(a,caption,this.preview?'check':'eye',()=>this.submit(),(this.operation==='通过'?'primary':'exclude')+(this.preview?' pli-final':''));
    }
  }
  lineSummary(parent,line){
    const box=div(parent,'pli-preview-line');
    const t=div(box,'pli-title-line');
    el(t,'strong','',line.类型+'  '+money(line.金额));
    if(line.id)badge(t,line.id+(line.已撤销?' · 已撤销':''));
    for(const k of ['支出用途','一级分类','二级分类','账户','转出账户','转入账户','原单','商户','备注','性质','项目','不计预算'])
      if(only(line[k]))field(box,k,line[k]);
  }
  async submit(){
    if(this.busy||this.closed)return;
    const r=this.item, final=!!this.preview;
    this.message.replaceChildren();
    try{
      const decision={编号:r.编号,操作:this.operation,说明:this.note.value.trim()};
      if(this.operation==='通过')decision.分录=this.editor.read();
      if((needsNote(r)||this.operation==='排除')&&!decision.说明){
        this.note.focus();throw new Error('请填写'+(this.operation==='通过'?'核实结果':'排除原因'));
      }
      if(final&&JSON.stringify(this.preview)!==JSON.stringify(decision)){this.changed();throw new Error('内容已变更，请重新预览。');}
      this.busy=true;this.drawActions();
      this.modalEl.classList.add('pli-busy');
      this.contentEl.querySelector('.pli-dialog-body').inert=true;
      const result=await backend({op:final?'commit':'preview',scope:this.scopeName,batch:this.batch,version:r.版本,decision});
      if(!final){
        if(this.closed)return;
        this.preview=decision;
        const box=this.confirmBox;box.hidden=false;box.replaceChildren();
        el(box,'strong','',SCOPES[this.scopeName]+' · '+(decision.操作==='通过'?'拟入账':'拟排除')+' · 尚未保存');
        for(const line of decision.分录||[])this.lineSummary(box,line);
        if(decision.说明)field(box,'说明',decision.说明);
        if(this.scopeName==='test')div(box,'pli-small','只更新测试库，正式账本保持不变。');
        requestAnimationFrame(()=>box.scrollIntoView({block:'nearest'}));
      }else{
        new Notice(SCOPES[this.scopeName]+' · '+number(r)+' '+result.message);
        const rest=this.rows.slice(this.i+1).filter(waiting);
        const next=rest[0], mode=this.view.partyMode, state=this.view.partyState, batch=this.view.batch;
        this.dirty=false;this.view.refreshNeeded=false;this.close();
        await this.view.reload(true);
        if(next&&this.view.data&&this.view.alive&&this.view.scope===this.scopeName&&this.view.batch===batch&&
           this.view.partyMode===mode&&this.view.partyState===state&&!this.view.dialog){
          if(mode==='parties'){
            const pending=new Map(this.view.partyData.items.map(row=>[row.编号,row]));
            const remaining=rest.map(row=>pending.get(row.编号)).filter(Boolean);
            if(remaining.length)partyReview(this.view,remaining);
            return;
          }
          const hit=this.view.filtered.find(v=>waiting(v)&&same(next,v));
          if(hit)this.view.review(hit);
        }
      }
    }catch(e){
      if(final || e.committed){
        new Notice(e.message+' 请刷新核对本笔状态。',9000);
        this.close();await this.view.reload(true);
      }else if(!this.closed){
        this.message.textContent=e.message;
        if(e.message.includes('重复'))this.editor.showDuplicate(e.message);
      }
    }finally{
      this.busy=false;
      if(!this.closed){
        this.modalEl.classList.remove('pli-busy');
        this.contentEl.querySelector('.pli-dialog-body').inert=false;this.drawActions();
      }
    }
  }
}

module.exports=class LedgerImports extends Plugin{
  onload(){
    this.registerView(VIEW,leaf=>new LedgerView(leaf,this));
    this.addRibbonIcon('files','账单导入记录',()=>this.open());
    this.addCommand({id:'open-imports',name:'查看导入记录',callback:()=>this.open()});
    this.addCommand({id:'open-parties',name:'按交易对方批量处理',callback:()=>this.open(null,null,'parties')});
    this.registerObsidianProtocolHandler('ledger-imports',args=>{
      const scope=['test','live'].includes(args.scope)?args.scope:null;
      const batch=/^(WX|ALI)-\d+$/.test(args.batch)?args.batch:null;
      this.open(scope,batch,['parties','party-counts'].includes(args.view)?args.view:'');
    });
    this.registerEvent(this.app.vault.on('modify',file=>{
      if(!['财务/导入记录库/导入记录库.md','财务/导入记录库/测试/测试记录.md'].includes(file.path))return;
      clearTimeout(this.timer);
      this.timer=setTimeout(()=>{
        for(const leaf of this.app.workspace.getLeavesOfType(VIEW)){
          if(leaf.view.dialog||leaf.view.partySaving)leaf.view.refreshNeeded=true;else leaf.view.reload?.(true);
        }
      },650);
    }));
    this.register(()=>clearTimeout(this.timer));
  }
  async open(scope=null,batch=null,partyMode=''){
    const workspace=this.app.workspace;
    let leaf=workspace.getLeavesOfType(VIEW).find(l=>!l.view.dialog&&!l.view.partySaving);
    if(!leaf){
      leaf=workspace.getLeaf('tab');
      await leaf.setViewState({type:VIEW,active:true,state:{scope,batch,partyMode}});
    }
    await workspace.revealLeaf(leaf);
    if(leaf.view instanceof LedgerView && !leaf.view.dialog){
      if(leaf.view.partyMode!==partyMode||leaf.view.batch!==batch||(scope&&scope!==leaf.view.scope)||!leaf.view.data)
        await leaf.view.go(scope||leaf.view.scope,batch,partyMode);
      else await leaf.view.reload(true);
    }
  }
};
