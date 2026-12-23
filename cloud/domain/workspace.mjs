import {plan} from './logic.mjs';
import {projectCategories} from './categories.mjs';

const actions=new Set(['data','preview','manual','review','account','company','category','classify','book']);
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
const conflict=()=>reply({error:'账本已在其他页面更新，请刷新后再提交。'},409);
const denied=()=>reply({error:'请重新登录。'},401);
const unavailable=()=>reply({error:'暂时无法连接账本。'},502);
const isObject=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);

export function unpack({revision,touched,accountEmail,records}){
  if (!Number.isSafeInteger(revision)||revision<1||!Array.isArray(records))throw Error('账本格式无效。');
  const d={revision,touched,accountEmail,ledger:[],categories:[],imports:[],batches:[],
    review:{notes:Object.create(null),warning:'',version:String(revision)},accountBases:[],accountPrefs:[],warnings:[]};
  const lists={ledger:d.ledger,category:d.categories,import:d.imports,batch:d.batches,base:d.accountBases,pref:d.accountPrefs};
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
      const {action,payload}=input;
      const read=await rpc('qz_workspace_read',{},auth);
      if([401,403].includes(read.status))return denied();
      if(!read.ok)return unavailable();
      const snapshot=await read.json();
      if(!snapshot?.owner||!snapshot?.sessionId)return denied();
      const data=unpack(snapshot);
      if(action==='data')return reply(projectCategories(data));
      if(payload.revision!==data.revision)return conflict();
      const id='QZ-'+crypto.randomUUID();
      const day=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
      let p;
      try{p=plan(data,action,payload,id,day)}
      catch(e){return reply({code:'validation',error:e?.constructor===Error?e.message.slice(0,180):'请检查提交内容。'},400)}
      if(action==='preview')return reply({...p.result,revision:data.revision});
      if(!p.changes.length)return conflict();
      const saved=await rpc('qz_workspace_commit',{
        p_owner:snapshot.owner,p_session:snapshot.sessionId,p_revision:data.revision,
        p_action:action,p_changes:p.changes
      });
      if([401,403].includes(saved.status))return denied();
      if(!saved.ok)return unavailable();
      const result=await saved.json();
      if(result?.conflict)return conflict();
      if(!result?.ok||result.revision!==data.revision+1)return unavailable();
      return reply({ok:true,revision:result.revision,...p.result,...(action==='manual'?{id}:{})});
    }catch{return unavailable()}
  };
}
