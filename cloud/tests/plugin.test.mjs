import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {handle} from '../worker.mjs';
import {pluginHandler} from '../domain/plugin.mjs';
import {isolatedPG} from './database.mjs';

const site='https://ledger.example.com',resource=site+'/mcp';
const env={QZ_PLUGIN_ORIGIN:site,SUPABASE_URL:'https://isolated.supabase.co',
  SUPABASE_PUBLISHABLE_KEY:'sb_publishable_simulated',AUTH_LIMIT:{limit:async()=>({success:true})}};
const callback='https://chatgpt.com/connector_platform_oauth_redirect';
const scope='ledger.read ledger.write review.write rule.write';
const random=()=>randomBytes(32).toString('base64url');
const client_id='qzp_'+random(),state=random();
const marker=randomUUID(),webToken=random();
const cookie='__Host-qz-auth='+marker+'~'+webToken;
const userHeaders={'X-Qingzhang':'1','X-Qingzhang-Session':marker,Cookie:cookie,Origin:site};
function query(client=client_id,verifier=random(),extra={}){
  return '?'+new URLSearchParams({response_type:'code',code_challenge_method:'S256',state,client_id:client,
    code_challenge:createHash('sha256').update(verifier).digest('base64url'),resource,redirect_uri:callback,scope,...extra});
}
function fixture(rpc=()=>{throw Error('Unexpected RPC')}) {
  const handler=pluginHandler({site,rpc});
  const transport=async(url,init)=>{
    assert.ok(url.startsWith(env.SUPABASE_URL+'/'));
    if(url.endsWith('/rest/v1/rpc/qz_plugin_consent')){
      assert.equal(init.headers.Authorization,'Bearer '+webToken);
      return rpc('qz_plugin_consent',JSON.parse(init.body));
    }
    assert.equal(url,env.SUPABASE_URL+'/functions/v1/qz-plugin');
    assert.ok(!init.headers.Cookie&&!init.headers.cookie);
    assert.notEqual(init.headers.Authorization,'Bearer '+webToken);
    return handler(new Request(url,init));
  };
  return (path,body,headers={})=>{
    const form=body instanceof URLSearchParams;
    const init=body?{method:'POST',body:form?body:JSON.stringify(body),
      headers:{'Content-Type':form?'application/x-www-form-urlencoded':'application/json',...headers}}:{headers};
    return handle(new Request(site+path,init),env,transport);
  };
}
const msg=(method,params={})=>({jsonrpc:'2.0',id:7,method,params});
const invoke=(name,args={})=>msg('tools/call',{name,arguments:args});
test('MCP discovery, initialization, annotations and bearer challenge without web credentials',async()=>{
  const send=fixture();
  const server=await (await send('/.well-known/oauth-authorization-server')).json();
  assert.equal(server.issuer,site);
  assert.equal(server.authorization_response_iss_parameter_supported,true);
  assert.deepEqual(server.code_challenge_methods_supported,['S256']);
  for(const suffix of ['','/mcp']){
    const meta=await (await send('/.well-known/oauth-protected-resource'+suffix)).json();
    assert.equal(meta.resource,resource);
    assert.deepEqual(meta.authorization_servers,[site]);
  }
  const start=await (await send('/mcp',msg('initialize',{protocolVersion:'2025-06-18'}))).json();
  assert.equal(start.result.protocolVersion,'2025-06-18');
  assert.equal((await send('/mcp',{jsonrpc:'2.0',method:'notifications/initialized'})).status,202);
  const {result}=await (await send('/mcp',msg('tools/list'))).json();
  assert.equal(result.tools.length,14);
  assert.equal(result.tools.filter(t=>!t.annotations.readOnlyHint).length,5);
  for(const t of result.tools){
    assert.equal(t.inputSchema.additionalProperties,false);
    assert.equal(t.securitySchemes[0].type,'oauth2');
    assert.deepEqual(t._meta.securitySchemes,t.securitySchemes);
    const denied=await send('/mcp',invoke(t.name),{Cookie:cookie,Authorization:'Bearer '+webToken});
    assert.equal(denied.status,401);
    assert.ok(denied.headers.get('WWW-Authenticate').includes(site+'/.well-known/oauth-protected-resource/mcp'));
  }
  assert.equal((await send('/mcp',msg('ping'),{Origin:'https://elsewhere.example'})).status,403);
  assert.equal((await send('/mcp')).status,405);
  assert.equal((await send('/mcp?access_token=bad',msg('ping'))).status,400);
});
test('OAuth requires exact redirects, PKCE, resource, active tab and deliberate consent',async()=>{
  const send=fixture();
  for(const redirect_uri of ['https://chatgpt.com.other.test/connector/oauth/example',callback+'?next=x',callback+'#x','http://chatgpt.com/connector/oauth/a']){
    assert.equal((await send('/oauth/register',{redirect_uris:[redirect_uri]})).status,400);
    assert.equal((await send('/oauth/request'+query(undefined,undefined,{redirect_uri}))).status,400);
  }
  for(const extra of [{resource:'https://other.test/mcp'},{code_challenge_method:'plain'},{state:''},{scope:'ledger.read admin'}])
    assert.equal((await send('/oauth/authorize'+query(undefined,undefined,extra))).status,400);
  assert.equal((await send('/oauth/request'+query()+'&state=second')).status,400);
  assert.equal((await send('/api/plugin-session')).status,403);
  assert.equal((await send('/api/plugin-session',null,{'X-Qingzhang':'1'})).status,401);
  const denial={decision:'deny',query:query()};
  assert.equal((await send('/api/plugin-consent',denial,{...userHeaders,'X-Qingzhang-Session':randomUUID()})).status,401);
  assert.equal((await send('/api/plugin-consent',denial,{...userHeaders,Origin:'https://other.test'})).status,403);
  const back=new URL((await (await send('/api/plugin-consent',denial,userHeaders)).json()).redirect);
  assert.equal(back.searchParams.get('iss'),site);
  assert.equal(back.searchParams.get('state'),state);
  assert.equal(back.searchParams.get('error'),'access_denied');
  assert.ok(!back.searchParams.has('code'));
});
test('OAuth public traffic does not trust session IDs, raw digests, reused website auth or malformed values',async()=>{
  const send=fixture();
  const post=p=>send('/oauth/token',new URLSearchParams({resource,client_id,grant_type:'authorization_code',...p}));
  const code='qzc_'+random();
  for(const p of [{code,resource:site},{code,code_verifier:'short',redirect_uri:callback},{code_hash:'fake',challenge:random()},
                  {code,grant_type:'password'},{client_id:'unregistered'}, {grant_type:'refresh_token',refresh_token:webToken}]){
    assert.equal((await post(p)).status,400);
  }
  assert.equal((await send('/oauth/token',new URLSearchParams('client_id=a&client_id=b'))).status,400);
  const limited=fixture(async op=>{
    assert.equal(op,'qz_plugin_read');
    return Response.json({scope:'ledger.read',sessionId:randomUUID(),owner:randomUUID(),records:[],revision:1});
  });
  const res=await limited('/mcp',invoke('save_entry'),{Authorization:'Bearer qza_'+random()});
  assert.equal(res.status,403);
  assert.match(res.headers.get('WWW-Authenticate'),/insufficient_scope/);
  const withoutRule=fixture(async op=>{
    assert.equal(op,'qz_plugin_read');
    return Response.json({scope:'ledger.read ledger.write review.write',sessionId:randomUUID(),owner:randomUUID(),records:[],revision:1});
  });
  const noRule=await withoutRule('/mcp',invoke('save_import_rule'),{Authorization:'Bearer qza_'+random()});
  assert.equal(noRule.status,403);
  assert.match(noRule.headers.get('WWW-Authenticate'),/rule\.write/);
});

// Full HTTP-to-PostgreSQL path, replacing only the network and PostgREST transport.
if(process.argv.includes('--database'))test('Plugin grant, preview, single commit, readback, refresh and revocation',async()=>{
  await isolatedPG(async(sql,source)=>{
    sql(source('../supabase/migrations/004_plugin.sql'));
    sql(source('../supabase/migrations/20261224103000_import_rules.sql'));
    sql(source('../supabase/migrations/20261224105000_plugin_rules.sql'));
    const owner=randomUUID();
    sql(`insert into auth.users(id,email,email_confirmed_at) values ('${owner}','tester@example.invalid',now());
      insert into auth.sessions(id,user_id) values ('${owner}','${owner}');`);
    const send=fixture(async (name,params)=>{
      assert.ok(['qz_plugin_token','qz_plugin_read','qz_plugin_commit','qz_plugin_consent'].includes(name));
      const literal=v=>typeof v==='number'?String(v):"'"+(typeof v==='string'?v:JSON.stringify(v)).replaceAll("'","''")+"'";
      const args=Object.entries(params).map(([k,v])=>{
        assert.match(k,/^p_[a-z_]+$/);
        return k+'=>'+literal(v);
      }).join(',');
      const role=name==='qz_plugin_consent'?"set role authenticated; set request.jwt.claim.sub='"+owner+"';":"set role service_role;";
      try{return Response.json(JSON.parse(sql('\\set VERBOSITY verbose\n'+role+'select public.'+name+'('+args+');')))}
      catch(e){
        if(name==='qz_plugin_read'&&String(e.stderr).includes('42501'))return Response.json({},{status:403});
        throw e;
      }
    });
    const reg=await send('/oauth/register',{redirect_uris:[callback],token_endpoint_auth_method:'none'});
    assert.equal(reg.status,201);
    const {client_id}=await reg.json(),verifier=random(),q=query(client_id,verifier);
    assert.equal((await send('/oauth/authorize'+q)).headers.get('location'),site+'/plugin'+q);
    assert.equal((await (await send('/oauth/request'+q)).json()).scope,scope);
    const me=async()=> (await send('/api/plugin-session',null,userHeaders)).json();
    assert.deepEqual(await me(),{email:'tester@example.invalid',connections:[]});
    const grant=await send('/api/plugin-consent',{decision:'allow',query:q},userHeaders);
    const back=new URL((await grant.json()).redirect);
    assert.equal(back.searchParams.get('iss'),site);
    assert.equal(back.searchParams.get('state'),state);
    const code=back.searchParams.get('code');
    const exchange=p=>send('/oauth/token',new URLSearchParams({resource,client_id,...p}));
    const fields={grant_type:'authorization_code',code,redirect_uri:callback,code_verifier:verifier};
    assert.equal((await exchange({...fields,code_verifier:random()})).status,400);
    const tokens=await (await exchange(fields)).json();
    assert.equal(tokens.scope,scope);
    assert.equal((await exchange(fields)).status,400);
    const use=(name,args={},token=tokens.access_token)=>send('/mcp',invoke(name,args),{Authorization:'Bearer '+token});
    const run=async (name,args,token)=>{
      const out=await (await use(name,args,token)).json();
      assert.ok(!JSON.stringify(out).includes('tester@example.invalid'));
      assert.ok(out.result.structuredContent,JSON.stringify(out));
      return out.result.structuredContent;
    };
    const categories=await run('list_categories',{kind:'支出',search:'日用购物'});
    const entry={kind:'支出',amountYuan:'1.23',memo:'虚构文具',book:'个人支出',account:'现金',categoryId:categories.items[0].id};
    const {revision,previewId}=await run('preview_entry',{entry});
    assert.equal((await run('list_entries')).matched,0);
    const save={entry,revision,previewId,confirm:true};
    for(const altered of [{previewId:undefined},{entry:{...entry,amountYuan:'7.89'}},{confirm:false}]){
      assert.equal((await (await use('save_entry',{...save,...altered})).json()).result.isError,true);
    }
    assert.equal((await run('list_entries')).matched,0);
    const written=await run('save_entry',save);
    assert.equal(written.revision,revision+1);
    assert.equal((await (await use('save_entry',save)).json()).result.isError,true);
    assert.equal((await run('list_entries')).matched,1);
    assert.equal((await run('preview_entry',{entry})).duplicate.id,written.id);
    const beforeRule=await run('list_import_rules');
    assert.equal(beforeRule.matched,0);
    const ruleDraft={name:'模拟停车提示',source:'支付宝导入',direction:'支出',keywords:['停车'],apply:'hint',
      result:{type:'支出',categoryId:categories.items[0].id,advice:'请核对用途'}};
    const ruleSaved=await run('save_import_rule',{rule:ruleDraft,revision:beforeRule.revision,confirm:true});
    assert.equal(ruleSaved.created,true);
    assert.equal(ruleSaved.revision,beforeRule.revision+1);
    const ruleListed=await run('list_import_rules');
    assert.equal(ruleListed.matched,1);
    assert.equal(ruleListed.items[0].id,ruleSaved.id);
    assert.equal(ruleListed.items[0].categoryPath,'日用购物');
    const ruleDisabled=await run('set_import_rule_enabled',{id:ruleSaved.id,enabled:false,revision:ruleListed.revision,confirm:true});
    assert.equal(ruleDisabled.enabled,false);
    assert.equal(ruleDisabled.revision,ruleListed.revision+1);
    const afterRuleDisable=await run('list_import_rules');
    assert.equal(afterRuleDisable.items[0].enabled,false);
    const ruleDeleted=await run('delete_import_rule',{id:ruleSaved.id,revision:afterRuleDisable.revision,confirm:true});
    assert.equal(ruleDeleted.deleted,true);
    assert.equal((await run('list_import_rules')).matched,0);
    assert.equal((await run('list_entries')).matched,1,'import rules never post ledger rows');
    const refresh={grant_type:'refresh_token',refresh_token:tokens.refresh_token};
    const renewed=await (await exchange(refresh)).json();
    assert.equal((await exchange(refresh)).status,400);
    assert.equal((await use('list_entries')).status,401);
    assert.equal((await run('list_entries',{},renewed.access_token)).items[0].id,written.id);
    const [connection]=(await me()).connections;
    assert.equal((await send('/api/plugin-revoke',{id:connection.id},userHeaders)).status,200);
    assert.equal((await use('list_entries',{},renewed.access_token)).status,401);
    assert.deepEqual((await me()).connections,[]);
  });
});
