import assert from 'node:assert/strict';
import test from 'node:test';
import {handler} from '../domain/workspace.mjs';

const tokenA='Bearer synthetic.a', tokenB='Bearer synthetic.b';
const alice={owner:'owner-a',sessionId:'session-a',accountEmail:'a@example.invalid',revision:3,records:[]};
const bob={owner:'owner-b',sessionId:'session-b',accountEmail:'b@example.invalid',revision:3,records:[]};
const entry={类型:'支出',日期:'2020-06-01',金额:'28.01',账本:'个人支出',账户:'现金',一级分类:'吃',备注:'模拟午餐'};
const payload={revision:3,entry};
const prior={id:'QZ-previous',date:entry.日期,kind:'支出',amount:2801,net:2801,category:'吃',
  purpose:'个人日常支出',memo:entry.备注,account:'现金',outstanding:0};
const existing={...alice,records:[['ledger',prior.id,prior]]};
const forbidden=status=>Response.json({error:'private detail'},{status});

// Only the RPC boundary is simulated. Inspect calls after the response so the
// handler's catch-all cannot conceal failed assertions in the fake transport.
function setup({read=()=>alice,commit=()=>({ok:true,revision:4})}={}){
  const calls=[];
  const serve=handler(async (name,args,auth)=>{
    calls.push({name,args,auth});
    const value=name==='qz_workspace_read'?read(auth):commit(args);
    return value instanceof Response?value:Response.json(value);
  });
  async function send(action,body={},options={}){
    const {token=tokenA,method='POST',raw,headers={}}=options;
    const req=new Request('https://ledger.example/functions/v1/qz-ledger',{
      method,headers:{'Content-Type':'application/json',...(token?{Authorization:token}:{}),...headers},
      body:method==='GET'?undefined:raw??JSON.stringify({action,payload:body})
    });
    const response=await serve(req);
    assert.match(response.headers.get('Cache-Control'),/no-store/);
    const data=await response.json();
    assert.doesNotMatch(JSON.stringify(data),/private detail|synthetic\.[ab]|session-[ab]|owner-[ab]/);
    return {status:response.status,data};
  }
  return {send,calls};
}

test('workspace rejects missing credentials and invalid requests before any RPC',async()=>{
  const {send,calls}=setup();
  for(const token of [null,'Basic test','Bearer abc extra']){
    assert.equal((await send('manual',payload,{token})).status,401);
  }
  assert.equal((await send('data',{},{method:'GET'})).status,405);
  assert.equal((await send('data',{},{headers:{'Content-Type':'text/plain'}})).status,415);
  assert.equal((await send('data',{},{headers:{'Content-Length':'2500001'}})).status,413);
  for(const raw of ['{','null','[]','{"action":"manual","payload":[]}',
    '{"action":"data","payload":{},"owner":"another"}']){
    assert.equal((await send('data',{},{raw})).status,400);
  }
  for(const action of ['commit','stage','activate','proof','status'])assert.equal((await send(action)).status,400);
  assert.deepEqual(calls,[]);
});

test('a rejected read or incomplete identity cannot reach the privileged commit',async()=>{
  for(const value of [forbidden(401),forbidden(403),{...alice,owner:null},{...alice,sessionId:''}]){
    const {send,calls}=setup({read:()=>value});
    assert.equal((await send('manual',payload)).status,401);
    assert.deepEqual(calls,[{name:'qz_workspace_read',args:{},auth:tokenA}]);
  }
});

test('reads project the current user’s rows, categories and review notes without server identity fields',async()=>{
  const read=auth=>auth===tokenA?{...existing,records:[...existing.records,
    ['batch','old',{id:'old',date:'2020-01-01'}],['batch','new',{id:'new',date:'2020-02-01'}],
    ['note','5',{stage:'初判'}],['pref','现金',{name:'现金',alias:'示例账户'}]]}:bob;
  const {send,calls}=setup({read});
  const a=await send('data',{owner:bob.owner});
  const b=await send('data',{owner:alice.owner},{token:tokenB});
  assert.equal(a.status,200);
  assert.equal(b.status,200);
  assert.equal(a.data.accountEmail,alice.accountEmail);
  assert.equal(b.data.accountEmail,bob.accountEmail);
  assert.equal(a.data.ledger[0].book,'个人支出');
  assert.deepEqual(a.data.ledger[0].categoryPath,['吃']);
  assert.deepEqual(a.data.batches.map(row=>row.id),['new','old']);
  assert.equal(a.data.review.notes['5'].stage,'初判');
  assert.equal(a.data.accountPrefs[0].alias,'示例账户');
  assert.deepEqual(b.data.ledger,[]);
  assert.deepEqual(b.data.accountPrefs,[]);
  assert.deepEqual(b.data.review.notes,{});
  assert.deepEqual(calls.map(c=>c.auth),[tokenA,tokenB]);
});

test('preview is read only, duplicate writes require explicit confirmation',async()=>{
  const {send,calls}=setup({read:()=>existing});
  const preview=await send('preview',payload);
  assert.deepEqual(preview,{status:200,data:{revision:3,duplicate:{
    id:prior.id,date:prior.date,kind:'支出',amount:2801
  }}});
  const rejected=await send('manual',payload);
  assert.equal(rejected.status,400);
  assert.equal(rejected.data.code,'validation');
  assert.match(rejected.data.error,/重复/);
  assert.deepEqual(calls.map(c=>c.name),['qz_workspace_read','qz_workspace_read']);
  const saved=await send('manual',{...payload,confirmDuplicate:true});
  assert.equal(saved.status,200);
  assert.equal(saved.data.revision,4);
  assert.match(saved.data.id,/^QZ-[a-f0-9-]{36}$/);
  assert.equal(calls[3].args.p_changes[0].key,saved.data.id);
});

test('account cutoffs use Beijing minutes through commit and readback',async t=>{
  t.mock.method(Date,'now',()=>Date.parse('2024-02-28T16:01:49Z'));
  const name='示例账户';
  const account={revision:3,name,group:'负债'};
  const base={date:'2024-02-29',time:'00:01',amount:-125};
  let snapshot=alice;
  const {send,calls}=setup({read:()=>snapshot,commit:({p_changes})=>{
    snapshot={...alice,revision:4,records:p_changes.map(({kind,key,value})=>[kind,key,value])};
    return {ok:true,revision:4};
  }});
  for(const invalid of [
    ...['00:02','24:00','00:60','0:01','00:01:00',' 00:01',null,1,[]].map(time=>({...base,time})),
    {...base,date:'2024-03-01'},{...base,date:'2023-02-29'},{...base,amount:1.5},
  ]){
    const rejected=await send('account',{...account,base:invalid});
    assert.equal(rejected.status,400);
    assert.equal(rejected.data.code,'validation');
  }
  assert.ok(calls.every(c=>c.name==='qz_workspace_read'));
  assert.equal((await send('account',{...account,base})).status,200);
  assert.deepEqual((await send('data')).data.accountBases,[{name,...base}]);
});

test('legacy account forms keep an unchanged timed balance, explicit blank returns to day end',async()=>{
  const name='模拟现金', date='2020-01-02', amount=0;
  const old={name,date,amount,time:'10:02'};
  for(const [base,value] of [
    [{date,amount},old],
    [{date,amount,time:''},{name,date,amount}],
    [{date,amount:125},{name,date,amount:125}],
    [{date:'2020-01-01',amount},{name,date:'2020-01-01',amount}],
    [{date,amount,time:'00:00'},{name,date,amount,time:'00:00'}],
    [{date,amount,time:'23:59'},{name,date,amount,time:'23:59'}],
    [null,null],
  ]){
    const {send,calls}=setup({read:()=>({...alice,records:[['base',name,old]]})});
    const result=await send('account',{revision:3,name,group:'个人资产',alias:'备用',base});
    assert.equal(result.status,200);
    assert.deepEqual(calls[1].args.p_changes.find(c=>c.kind==='base'),{kind:'base',key:name,value});
  }
});

test('interleaved writes use the owner and session from their own authenticated read',async()=>{
  const {send,calls}=setup({read:auth=>auth===tokenA?alice:bob});
  const results=await Promise.all([[tokenA,bob],[tokenB,alice]].map(([token,other])=>
    send('manual',{...payload,owner:other.owner,sessionId:other.sessionId,p_changes:[]},{token})));
  const writes=calls.filter(c=>c.name==='qz_workspace_commit');
  assert.equal(writes.length,2);
  assert.notEqual(results[0].data.id,results[1].data.id);
  for(const [i,expected] of [alice,bob].entries()){
    const {status,data}=results[i];
    assert.equal(status,200);
    assert.equal(data.ok,true);
    const write=writes.find(c=>c.args.p_changes[0].key===data.id);
    assert.equal(write.auth,undefined);
    const {p_changes,...identity}=write.args;
    assert.deepEqual(identity,{p_owner:expected.owner,p_session:expected.sessionId,p_revision:3,p_action:'manual'});
    assert.equal(p_changes.length,1);
    const [change]=p_changes;
    assert.equal(change.kind,'ledger');
    assert.equal(change.value.id,data.id);
    assert.equal(change.value.amount,2801);
    assert.equal(change.value.source,'手动记账');
  }
});

test('another user cannot refund a missing original, a valid refund changes both records atomically',async()=>{
  const {send,calls}=setup({read:auth=>auth===tokenA?existing:bob});
  const refund={revision:3,entry:{类型:'退款',日期:'2020-06-02',原单:prior.id,金额:'3.01',账户:'现金',备注:'模拟退款'}};
  const rejected=await send('manual',refund,{token:tokenB});
  assert.equal(rejected.status,400);
  assert.match(rejected.data.error,/原支出/);
  assert.equal(calls.length,1);
  const saved=await send('manual',refund);
  assert.equal(saved.status,200);
  const changes=calls[2].args.p_changes;
  assert.equal(changes.length,2);
  assert.equal(changes.find(c=>c.key===prior.id).value.net,2500);
  assert.equal(changes.find(c=>c.key===saved.data.id).value.original,prior.id);
});

test('stale input and concurrent commit both produce conflict without automatic retries',async()=>{
  const {send,calls}=setup({commit:()=>({conflict:true})});
  for(const action of ['manual','preview','review','account','book','category','classify','company','tag','tagging']){
    assert.equal((await send(action,{revision:2})).status,409);
  }
  assert.ok(calls.every(c=>c.name==='qz_workspace_read'));
  assert.equal((await send('manual',payload)).status,409);
  assert.equal(calls.filter(c=>c.name==='qz_workspace_commit').length,1);
});

test('invalid snapshots, revoked sessions and ambiguous writes never report success',async()=>{
  for(const read of [()=>forbidden(500),()=>({...alice,revision:0}),()=>{throw Error('private detail');}]){
    const {send,calls}=setup({read});
    assert.equal((await send('manual',payload)).status,502);
    assert.equal(calls.length,1);
  }
  for(const [response,status] of [[forbidden(403),401],[forbidden(500),502],[{ok:true,revision:5},502],[{},502]]){
    const {send,calls}=setup({commit:()=>response});
    assert.equal((await send('manual',payload)).status,status);
    assert.equal(calls.length,2);
  }
});

test('owner ledger writes atomically include persisted claim, counterparty and link changes',async()=>{
 const advance={id:'adv-auto',date:'2020-05-01',time:'09:00',kind:'支出',amount:1000,net:1000,outstanding:1000,
   category:'差旅',purpose:'公司代报销',company:'模拟公司',memo:'模拟垫付',account:'现金',source:'手动记账'};
 const read=()=>({...alice,records:[['ledger',advance.id,advance]]});
 const {send,calls}=setup({read});
 const result=await send('manual',payload);
 assert.equal(result.status,200);
 assert.equal(result.data.revision,4);
 const commit=calls.find(c=>c.name==='qz_workspace_commit');
 assert.ok(commit);
 const kinds=commit.args.p_changes.map(c=>c.kind);
 assert.ok(kinds.includes('claim'));
 assert.ok(kinds.includes('claimLink'));
 assert.ok(kinds.includes('counterparty'));
 assert.equal(kinds.filter(k=>k==='ledger').length,1,'only the newly entered ledger row is written');
 const claim=commit.args.p_changes.find(c=>c.kind==='claim'&&c.key==='advance:adv-auto');
 assert.equal(claim.value.principal,1000);
  assert.equal(claim.value.status,'open');
});

test('rule action commits private suggestion definitions through the workspace handler',async()=>{
  const {send,calls}=setup();
  const before=await send('data');
  assert.deepEqual(before.data.importRules,[]);
  const result=await send('rule',{revision:3,op:'create',rule:{
    name:'停车提示',enabled:true,source:'',priority:10,direction:'支出',partyMode:'',
    party:'',keywords:['停车'],exclude:['停车券'],apply:'hint',result:{type:'支出',advice:'请核对实际用途'},
  }});
  assert.equal(result.status,200);
  assert.equal(result.data.revision,4);
  assert.match(result.data.id,/^QZ-[a-f0-9-]{36}$/);
  const commit=calls.find(call=>call.name==='qz_workspace_commit');
  assert.ok(commit);
  assert.equal(commit.args.p_action,'rule');
  assert.equal(commit.args.p_changes.length,1);
  assert.equal(commit.args.p_changes[0].kind,'rule');
  assert.equal(commit.args.p_changes[0].key,result.data.id);
  assert.deepEqual(commit.args.p_changes[0].value.result,{type:'支出',advice:'请核对实际用途'});
});
