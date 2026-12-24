import {plan, claimSync} from './logic.mjs';
import {projectCategories} from './categories.mjs';
import {buildClaims, storedClaims} from './claims.mjs';
import {toClaimStore} from './claim-store.mjs';
import {management, sharedView, checkMemberEntry, uuid} from './sharing.mjs';

const actions=new Set(['data','preview','manual','review','account','company','category','classify','book','manage','import','rule','tag','tagging','claim','bearer']);
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
const conflict=()=>reply({error:'账本已在其他页面更新，请刷新后再提交。'},409);
const denied=()=>reply({error:'请重新登录。'},401);
const lost=()=>reply({code:'share',error:'该账本未共享给你或权限已变更。'},404);
const invalid=error=>reply({code:'validation',error:error.slice(0,180)},400);
const unavailable=()=>reply({error:'暂时无法连接账本。'},502);
const isObject=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);

export function unpack({revision,touched,accountEmail,records,books,memberCode,sharedBooks}){
  if (!Number.isSafeInteger(revision)||revision<1||!Array.isArray(records))throw Error('账本格式无效。');
  const d={revision,touched,accountEmail,ledger:[],categories:[],tags:[],imports:[],batches:[],importRules:[],
    review:{notes:Object.create(null),warning:'',version:String(revision)},accountBases:[],accountPrefs:[],warnings:[],
    counterparties:[],claimRecords:[],claimLinks:[]};
  const lists={ledger:d.ledger,category:d.categories,tag:d.tags,import:d.imports,batch:d.batches,base:d.accountBases,
    pref:d.accountPrefs,counterparty:d.counterparties,claim:d.claimRecords,claimLink:d.claimLinks,rule:d.importRules};
  if(books)Object.assign(d,{books,memberCode,sharedBooks});
  for(const [kind,ref,value] of records){
    if(kind==='note')d.review.notes[ref]=value;
    else if(kind==='meta')d.review.warning=value.warning||'';
    else lists[kind].push(value);
  }
  d.batches.sort((a,b)=>b.date.localeCompare(a.date)||b.id.localeCompare(a.id));
  return d;
}

// User JWT authenticates the read. The write identity and session are taken
// exclusively from that read, never from the request body. The database checks
// both again, and commits a single validated plan with a revision precondition.
export function handler(rpc){
  return async req=>{
    try {
      if(req.method!=='POST')return reply({error:'仅支持 POST。'},405);
      const auth=req.headers.get('Authorization')||'';
      if (!/^Bearer [\w.-]+$/i.test(auth))return denied();
      if (!req.headers.get('Content-Type')?.startsWith('application/json'))return reply({},415);
      if(Number(req.headers.get('Content-Length'))>2500000)return reply({},413);
      const raw=await req.text();
      if(raw.length>2500000)return reply({},413);
      let input;
      try{input=JSON.parse(raw)}catch{return reply({},400)}
      if(!isObject(input)||!actions.has(input.action)||!isObject(input.payload)
         ||Object.keys(input).some(k=>k!=='action'&&k!=='payload'))return reply({},400);
      const {action,payload:{shareId,...payload}}=input;
      if(shareId!==undefined&&(typeof shareId!=='string'||!uuid.test(shareId)))return lost();
      const read=await rpc('qz_workspace_read',{},auth);
      if([401,403].includes(read.status))return denied();
      if(!read.ok)return unavailable();
      const snapshot=await read.json();
      if(!snapshot?.owner||!snapshot?.sessionId)return denied();
      const access=(op,revision=null,body=null)=>rpc('qz_book_access',{
        p_owner:snapshot.owner,p_session:snapshot.sessionId,p_digest:null,
        p_share:shareId??null,p_revision:revision,p_op:op,p_body:body
      });
      let data,shared;
      if(shareId){
        if(!snapshot.sharedBooks?.some(b=>b.id===shareId))return lost();
        const response=await access('read');
        if([401,403].includes(response.status))return denied();
        if(!response.ok)return unavailable();
        const scoped=await response.json();
        if(scoped?.denied||scoped?.shareId!==shareId||scoped.book?.id!==shareId||
          !['viewer','editor'].includes(scoped.book.role))return lost();
        data=unpack(scoped);
        shared=sharedView(data,scoped,snapshot);
        if(action==='data')return reply(shared);
        try{checkMemberEntry(shared,action,payload.entry)}
        catch(e){return invalid(e.message)}
        // Only scoped raw rows reach the planner, so duplicate searches stay private
        // and a refund preserves the original record exactly.
        data.books=shared.books;
        data.categories=shared.categories;
      }else{
        data=unpack(snapshot);
        if(action==='data'){
          const projected=projectCategories(data);
          const claims=projected.claimRecords?.length?storedClaims(projected):buildClaims(projected);
          return reply({...projected,claims,claimStore:toClaimStore(claims)});
        }
      }
      if(payload.revision!==data.revision)return conflict();
      const id='QZ-'+crypto.randomUUID();
      const beijing=new Date(Date.now()+8*3600000).toISOString();
      let p;
      try{p=action==='manage'?{request:management(data,payload)}:
        plan(data,action,payload,id,beijing.slice(0,10),beijing.slice(11,16))}
      catch(e){return invalid(e?.constructor===Error?e.message:'请检查提交内容。')}
      // Keep the persisted claim entities in the same transaction as every
      // owner-side ledger/pref change. Replay only the fields claims depend on;
      // the database still validates and commits all changes atomically.
      if(!shareId&&!p.request&&action!=='preview'&&action!=='claim'&&Array.isArray(p.changes)&&p.changes.length){
        try{
          const next={...data,ledger:data.ledger.slice(),accountPrefs:data.accountPrefs.slice()};
          for(const c of p.changes){
            if(c.kind==='ledger'){
              if(c.value===null)next.ledger=next.ledger.filter(x=>x.id!==c.key);
              else{const i=next.ledger.findIndex(x=>x.id===c.key);if(i<0)next.ledger.push(c.value);else next.ledger[i]=c.value;}
            }else if(c.kind==='pref'){
              if(c.value===null)next.accountPrefs=next.accountPrefs.filter(x=>x.name!==c.key);
              else{const i=next.accountPrefs.findIndex(x=>x.name===c.key);if(i<0)next.accountPrefs.push(c.value);else next.accountPrefs[i]=c.value;}
            }
          }
          const synced=claimSync(next);
          if(synced.changes.length)p.changes=[...p.changes,...synced.changes];
        }catch{/* claim persistence must never block an otherwise valid ledger write */}
      }
      const scope=shareId?{shareId}:{};
      if(action==='preview')return reply({...p.result,revision:data.revision,...scope});
      if(!p.request&&!p.changes.length){
        if(p.noop)return reply({ok:true,revision:data.revision,...(p.result||{}),...scope});
        return conflict();
      }
      const saved=p.request?await access('manage',data.revision,p.request)
        :shareId?await access('post',data.revision,p.changes):await rpc('qz_workspace_commit',{
        p_owner:snapshot.owner,p_session:snapshot.sessionId,p_revision:data.revision,
        p_action:action,p_changes:p.changes
      });
      if([401,403].includes(saved.status))return denied();
      if(!saved.ok)return unavailable();
      const result=await saved.json();
      if(result?.denied)return lost();
      if(result?.invalid)return invalid(result.invalid);
      if(result?.conflict)return conflict();
      if(!result?.ok||result.revision!==data.revision+1)return unavailable();
      return reply({ok:true,revision:result.revision,...scope,...p.result,
        ...(action==='manual'?{id}:action==='manage'?{id:result.id}:{})});
    }catch{return unavailable()}
  };
}
