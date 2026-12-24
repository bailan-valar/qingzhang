// Full web / dialog / PostgreSQL exercise. The only double is the local PostgREST transport.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {isolatedPG} from './database.mjs';
import {handler} from '../domain/workspace.mjs';
import {dialogHandler} from '../domain/dialog.mjs';
import {handle} from '../worker.mjs';

const alice=randomUUID(), bob=randomUUID(), carol=randomUUID(), device=randomUUID();
const token='qzd_'+randomBytes(32).toString('base64url');
const digest=createHash('sha256').update(token).digest('hex');
const env={SUPABASE_URL:'https://isolated.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_local'};
const origin='https://test.invalid';
const quote=value=>value===null?'null':"'"+(typeof value==='string'?value:JSON.stringify(value)).replaceAll("'","''")+"'";
await isolatedPG(async (sql,source)=>{
  sql(source('../supabase/migrations/20261223111218_book_sharing.sql'));
  sql(`insert into auth.users(id,email_confirmed_at,email) values
    ('${alice}',now(),'private@example.invalid'),('${bob}',now(),'bob@example.invalid'),('${carol}',now(),'carol@example.invalid');
    insert into auth.sessions(id,user_id) select id,id from auth.users;
    insert into qz_private.dialog_devices(id,user_id,digest) values('${device}','${bob}','${digest}');`);
  for(const role of ['authenticated','anon','service_role']){
    const f='qz_book_access(uuid,uuid,text,uuid,bigint,text,jsonb)';
    assert.equal(sql(`select has_function_privilege('${role}','public.${f}','execute') and
      has_function_privilege('${role}','qz_rpc.${f}','execute')`),role==='service_role'?'t':'f');
    for(const table of ['book_members','books']){
      assert.equal(sql(`select relrowsecurity and not has_table_privilege('${role}',oid,'select,insert,update,delete')
        from pg_class where oid='qz_private.${table}'::regclass`),'t');
    }
  }
  let fault, beforePost;
  function rpc(name,params,auth){
    assert.ok(['qz_workspace_read','qz_workspace_commit','qz_dialog_read','qz_dialog_commit','qz_book_access'].includes(name));
    const role=auth?"set role authenticated; set request.jwt.claim.sub="+quote(auth.slice(7))+";":"set role service_role;";
    const args=Object.entries(params).map(([k,v])=>k+'=>'+quote(v)).join(',');
    try{
      return Response.json(JSON.parse(sql('\\set VERBOSITY verbose\n'+role+'select public.'+name+'('+args+');')));
    }catch(e){
      if(e.stderr?.includes('42501'))return Response.json({},{status:403});
      fault=e;
      throw e;
    }
  }
  const web=handler(async (name,params,auth)=>{
    if(params.p_op==='post'&&beforePost){const f=beforePost;beforePost=null;await f()}
    return rpc(name,params,auth);
  });
  const dialog=dialogHandler({origin:env.SUPABASE_URL,serviceKey:'sb_secret_test',transport:async(url,init)=>
    rpc(url.split('/').at(-1),JSON.parse(init.body))});
  async function send(who,action='data',payload={},shareId='',status=200){
    const marker=randomUUID();
    const response=who===device?await dialog(new Request(env.SUPABASE_URL+'/functions/v1/qz-dialog',{
      method:'POST',body:JSON.stringify({action,payload:shareId?{...payload,shareId}:payload}),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-Qingzhang-Expected-Owner':bob}
    })):await handle(new Request(origin+'/api/'+action,{
      method:action==='data'?'GET':'POST',body:action==='data'?undefined:JSON.stringify(payload),
      headers:{Origin:origin,'X-Qingzhang':'1','Content-Type':'application/json','X-Qingzhang-Session':marker,
        Cookie:'__Host-qz-auth='+marker+'~'+who,...(shareId?{'X-Qingzhang-Share':shareId}:{})}
    }),env,(url,init)=>web(new Request(url,init)));
    if(fault)throw fault;
    const data=await response.json();
    assert.equal(response.status,status,[who,action,status,data.error].join(' '));
    if(response.ok){
      assert.equal(data.shareId,shareId||undefined);
      if(who===device)assert.equal(response.headers.get('X-Qingzhang-Owner'),bob);
    }
    return data;
  }
  const home=await send(alice), peer=await send(device), third=await send(carol);
  assert.equal(home.books.length,2);
  assert.equal(home.memberCode,(await send(alice)).memberCode);
  assert.notEqual(home.memberCode,alice);
  assert.deepEqual(peer.sharedBooks,[]);
  let revision=1;
  async function change(action,body,status=200){
    const saved=await send(alice,action,{revision,...body},'',status);
    if(status===200)assert.equal(saved.revision,++revision);
    return saved.id;
  }
  const manage=(request,status)=>change('manage',request,status);
  const purpose='家庭共同开支', name='出游';
  const create={op:'create',name,purpose};
  const id=await manage(create);
  await manage(create,400);
  await manage({...create,name:' 个 人 支 出 '},400);
  await manage({op:'delete',id:'family'},400);
  await manage({op:'rename',id,name:'<script>'},400);
  const empty=await manage({...create,name:'空账'});
  await manage({op:'delete',id:empty});
  await send(bob,'manage',{revision:1,op:'delete',id},'',400);
  const grant={op:'grant',id,role:'viewer',code:peer.memberCode,alias:'小林'};
  await manage({...grant,code:home.memberCode},400);
  await manage({...grant,role:'owner'},400);
  await manage({...grant,code:randomUUID()},400);
  await change('account',{name:'旅费',group:'家庭共同',ownerType:'本人',alias:'private-alias',book:name,
    base:{date:'2020-01-01',amount:654321}});
  const expense={类型:'支出',账户:'旅费',金额:'25.21',日期:'2020-04-01',备注:'车票',账本:name,一级分类:'出行'};
  const first=await change('manual',{entry:expense});
  const confidential=await change('manual',{entry:{...expense,账本:'个人支出',金额:'12.00',备注:'private-memo',账户:'private-card'}});
  await change('category',{op:'create',name:'private-category',kind:'支出',parentId:''});
  await change('manual',{entry:{类型:'收入',账户:'private-card',金额:'10',日期:expense.日期,备注:'private-money',一级分类:'工资'}});
  await manage({op:'delete',id},400);
  await manage(grant);
  await manage({...grant,code:third.memberCode,alias:'小陈'});
  await manage({...grant,id:'family',alias:'小林家人'});
  const share=(await send(bob)).sharedBooks.find(s=>s.name===name).id;
  const read=()=>send(bob,'data',{},share);
  const scoped=await read();
  assert.equal(scoped.revision,revision);
  assert.equal(scoped.ledger.length,1);
  assert.equal(scoped.ledger[0].id,first);
  assert.deepEqual(scoped.accountPrefs,[{book:name,name:'旅费'}]);
  assert.deepEqual(scoped.accountBases,[]);
  assert.doesNotMatch(JSON.stringify(scoped),/private-|private@|654321|小陈|小林/);
  assert.deepEqual(scoped,await send(device,'data',{},share));
  assert.equal((await send(alice)).books.find(b=>b.id===id).members.length,2);
  assert.equal((await send(bob)).sharedBooks.length,2);
  await send(carol,'data',{},share,404);
  await send(alice,'data',{},share,404);
  const entry={...expense,金额:'28',备注:'午餐',分类编号:scoped.categories.find(c=>c.name==='吃').id};
  delete entry.一级分类;
  for(const action of ['preview','manual','account','manage','review','category','classify','book','tag','tagging']){
    await send(bob,action,{revision,entry},share,400);
  }
  await manage({...grant,role:'editor'});
  for(const patch of [{账户:'private-card'},{账本:'个人支出'},{类型:'转账'},{类型:'退款',原单:confidential},
      {账本:''},{分类编号:'private'},{支出用途:'公司代报销'}]){
    await send(device,'manual',{revision,entry:{...entry,...patch}},share,400);
  }
  await send(bob,'manage',{revision,...grant},share,400);
  await send(bob,'preview',{revision,entry},share);
  const saved=await send(device,'manual',{revision,entry},share);
  assert.equal(saved.revision,++revision);
  assert.equal(sql(`select actor_id from qz_private.workspace_history where user_id='${alice}' and revision=${revision}`),bob);
  assert.equal((await send(bob)).ledger.length,0);
  assert.equal((await send(alice)).ledger.find(r=>r.id===saved.id).book,name);
  await send(device,'manual',{revision:revision-1,entry},share,409);
  const refund={类型:'退款',金额:'5',日期:expense.日期,备注:'退票',账户:'旅费',原单:first};
  await send(bob,'manual',{revision,entry:refund},share);
  revision++;
  assert.equal((await read()).ledger.find(r=>r.id===first).net,2021);
  await manage({op:'rename',id,name:'假期'});
  const renamed=await read();
  assert.ok(renamed.ledger.every(r=>r.book==='假期'));
  assert.equal(renamed.accountPrefs[0].book,'假期');
  assert.equal(renamed.books[0].name,'假期');
  assert.equal(renamed.books[0].role,'editor');
  const earn={...entry,类型:'收入',账本:'假期',分类编号:scoped.categories.find(c=>c.name==='工资').id};
  await send(bob,'manual',{revision,entry:earn},share);
  revision++;
  assert.equal((await read()).ledger.filter(r=>r.kind==='收入').length,1);
  beforePost=()=>manage({op:'revoke',id,code:grant.code});
  await send(bob,'manual',{revision,entry:{...earn,金额:'3'}},share,404);
  await send(device,'data',{},share,404);
  assert.equal((await send(bob)).sharedBooks.length,1);
  assert.equal((await send(carol)).sharedBooks.length,1);
  assert.equal((await send(alice)).revision,revision);
  await manage(grant);
  await send(bob,'data',{},share,404);
  const fresh=(await send(bob)).sharedBooks.find(s=>s.name==='假期');
  assert.notEqual(fresh.id,share);
  await send(bob,'manual',{revision,entry:earn},fresh.id,400);
  // Both owners can use the same name. No implicit switch when the local version matches.
  await send(bob,'manage',{...create,name:'假期',revision:1});
  assert.deepEqual((await send(bob)).ledger,[]);
  assert.equal((await send(bob,'data',{},fresh.id)).ledger.length,4);
  // Shared views include the local side of income/expense pairs only.
  await change('account',{name:'private-card',group:'个人资产',ownerType:'本人',book:'个人支出',base:null});
  const transfer={类型:'转账',日期:expense.日期,金额:'66',备注:'转入',转出账户:'private-card',转入账户:'旅费'};
  await change('manual',{entry:{...transfer,转账性质:'收支',支出分类编号:entry.分类编号,收入分类编号:earn.分类编号}});
  await change('manual',{entry:{...transfer,金额:'67',转账性质:'内部转账'}});
  const pair=await send(bob,'data',{},fresh.id);
  assert.equal(pair.ledger.length,5);
  assert.equal(pair.ledger.find(r=>r.transferMode==='收支').kind,'收入');
  assert.doesNotMatch(JSON.stringify(pair),/private-|fromBook|toBook|peerAccount|内部转账/);
  // Historical records may lack a book. Never infer income or advances from an account.
  const old={date:expense.日期,time:'',amount:1200,net:1200,kind:'支出',purpose,category:'吃',
    outstanding:0,memo:'旧记录',account:'老账户',source:'微信导入',id:'legacy'};
  const seed=(kind,key,value)=>({kind,key,value});
  const changes=[seed('ledger',old.id,old),
    seed('ledger','advance',{...old,id:'advance',purpose:'公司代报销',memo:'private-advance'}),
    seed('pref',old.account,{name:old.account,book:purpose,alias:'private-owner',group:'家庭共同'}),
    seed('note','1',{edit:{book:'假期',purpose,note:'private-review'}}),
    seed('import','1',{memo:'private-import'})];
  const initial=rpc('qz_workspace_commit',{p_owner:alice,p_session:alice,p_revision:revision,p_action:'manual',p_changes:changes});
  assert.equal((await initial.json()).revision,++revision);
  await manage({...grant,id:'family',role:'editor'});
  const homeId=(await send(bob)).sharedBooks.find(s=>s.name===purpose).id;
  const legacy=await send(device,'data',{},homeId);
  assert.deepEqual(legacy.ledger.map(r=>r.id),[old.id]);
  assert.doesNotMatch(JSON.stringify(legacy),/private-/);
  await send(device,'manual',{revision,entry:{...refund,原单:old.id,账户:old.account}},homeId);
  revision++;
  assert.equal((await send(device,'data',{},homeId)).ledger.find(r=>r.id===old.id).net,700);
  await manage({op:'rename',id,name:'旅途'});
  const updated=await send(alice);
  assert.equal(updated.review.notes[1].edit.book,'旅途');
  assert.ok(updated.ledger.filter(r=>r.transferMode).every(r=>r.toBook==='旅途'));
  await manage({op:'revoke',id,code:grant.code});
  await manage({op:'revoke',id,code:third.memberCode});
  await manage({op:'delete',id},400);
  sql(`update qz_private.dialog_devices set revoked_at=now() where id='${device}';`);
  await send(device,'data',{},fresh.id,401);
  console.log('多人账本：网页与设备、权限隔离、成员记账退款、改名、版本、撤权竞争及重新授权全部通过。');
});
