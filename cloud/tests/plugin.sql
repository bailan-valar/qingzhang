-- 仅在一次性本地 PostgreSQL 实例中运行。测试身份、摘要和资源均为虚构数据。
begin;
insert into auth.users(id,email,email_confirmed_at)
select ('00000000-0000-4000-8000-00000000000'||i)::uuid, i::text||'@example.invalid',now()
from generate_series(1,2) i;
insert into auth.sessions(id,user_id) select id,id from auth.users;
do $$
declare
    role_name text;
    ns text;
    sig text;
    f oid;
    obj oid;
begin
    foreach role_name in array array['anon','authenticated','service_role'] loop
        foreach obj in array array['qz_private.plugin_clients'::regclass,'qz_private.plugin_codes'::regclass,
            'qz_private.plugin_connections'::regclass,'qz_private.plugin_tokens'::regclass] loop
            if not (select relrowsecurity from pg_class where oid = obj)
               or has_table_privilege(role_name,obj,'select,insert,update,delete,truncate')
               or has_schema_privilege(role_name,'qz_private','usage') then
                raise exception '插件表权限错误';
            end if;
        end loop;
        foreach ns in array array['public','qz_rpc'] loop
            foreach sig in array array['qz_plugin_consent(text,jsonb)','qz_plugin_token(text,jsonb)',
                'qz_plugin_read(text,text)','qz_plugin_commit(text,text,uuid,uuid,bigint,text,jsonb)'] loop
                f := (ns || '.' || sig)::regprocedure;
                if (select prosecdef from pg_proc where oid = f) <> (ns = 'qz_rpc')
                   or has_function_privilege(role_name,f,'execute') <>
                      (case when sig = 'qz_plugin_consent(text,jsonb)' then role_name = 'authenticated'
                       else role_name = 'service_role' end) then
                    raise exception '接口权限错误 % % %', role_name,ns,sig;
                end if;
            end loop;
        end loop;
    end loop;
end
$$;

do $$
declare
    a uuid := '00000000-0000-4000-8000-000000000001';
    b uuid := '00000000-0000-4000-8000-000000000002';
    client text := 'qzp_'||repeat('j',43);
    other text := 'qzp_'||repeat('x',43);
    uri text := 'https://chatgpt.com/connector_platform_oauth_redirect';
    uri2 text := 'https://chatgpt.com/connector/oauth/t_2-abc';
    resource text := 'https://ledger.example.invalid/mcp';
    scope_all text := 'ledger.read ledger.write review.write';
    reg jsonb := jsonb_build_object('client_id',client,'redirect_uri',uri);
    base jsonb := reg || jsonb_build_object('resource',resource,'challenge',repeat('Z',43));
    consent jsonb := base || jsonb_build_object('code_hash',repeat('a',64),'scope',scope_all);
    exchange jsonb := base || jsonb_build_object('code_hash',repeat('a',64),'access_hash',repeat('1',64),'refresh_hash',repeat('2',64));
    rotate jsonb := jsonb_build_object('client_id',client,'resource',resource,'refresh_hash',repeat('2',64),
                                    'access_hash',repeat('9',64),'new_refresh_hash',repeat('0',64));
    invalid jsonb := '{"ok":false}';
    valid jsonb := '{"ok":true}';
    manual jsonb := '[{"kind":"ledger","key":"L-1","value":{"kind":"支出","id":"L-1","amount":100}},
                      {"kind":"category","key":"ex_food","value":{"name":"吃"}}]';
    note jsonb := '[{"kind":"note","key":"17","value":{"edit":{"status":"已核对"}}}]';
    input jsonb;
    response jsonb;
    sid uuid;
    sid_b uuid;
    sid_r uuid;
    bad record;
begin
    set local role service_role;
    foreach input in array array[
        reg || '{"client_id":"qzp_bad"}',reg || '{"redirect_uri":"https://chatgpt.com.other.invalid/connector_platform_oauth_redirect"}',
        reg || jsonb_build_object('redirect_uri',uri2||'/extra'),reg || jsonb_build_object('redirect_uri',uri||'?x=1'),
        reg || '{"redirect_uri":"https://chatgpt.com/connector/oauth/.."}'
    ] loop
        if public.qz_plugin_token('register',input) is distinct from invalid then raise exception 'DCR 校验失效'; end if;
    end loop;
    if public.qz_plugin_token('register',reg) is distinct from valid then raise exception 'DCR 注册失败'; end if;
    if public.qz_plugin_token('register',reg || jsonb_build_object('redirect_uri',uri2)) is distinct from invalid then
        raise exception '已注册的回调地址被覆盖';
    end if;
    if public.qz_plugin_token('register',jsonb_build_object('client_id',other,'redirect_uri',uri2))
       is distinct from valid then raise exception '第二种回调不可用'; end if;

    set local role authenticated;
    perform set_config('request.jwt.claim.sub',a::text,true);
    if public.qz_plugin_consent('list','{}') is distinct from '{"email":"1@example.invalid","connections":[]}'::jsonb then
        raise exception '空连接或邮箱不符';
    end if;
    foreach input in array array[
        consent || jsonb_build_object('client_id','qzp_'||repeat('t',43)),
        consent || jsonb_build_object('redirect_uri',uri2),
        consent || jsonb_build_object('client_id',other),
        consent || '{"scope":"ledger.write"}',consent || '{"scope":"ledger.read admin"}',
        consent || '{"scope":"ledger.read ledger.read"}',consent || '{"scope":"ledger.read offline_access"}',
        consent || '{"code_hash":"bad"}',consent || '{"challenge":"bad"}',consent || jsonb_build_object('owner',b)
    ] loop
        if public.qz_plugin_consent('grant',input) is distinct from invalid then raise exception '非法授权未拒绝'; end if;
    end loop;
    if public.qz_plugin_consent('grant',consent) is distinct from valid then raise exception '同意授权失败'; end if;
    if public.qz_plugin_consent('grant',consent) is distinct from invalid then raise exception '重用授权码'; end if;
    perform public.qz_plugin_consent('grant',base || jsonb_build_object('code_hash',repeat('b',64),'scope','ledger.read'));
    perform public.qz_plugin_consent('grant',base || jsonb_build_object('code_hash',repeat('c',64),'scope','ledger.read ledger.write'));
    perform public.qz_plugin_consent('grant',base || jsonb_build_object('code_hash',repeat('e',64),'scope','ledger.read'));
    perform set_config('request.jwt.claim.sub',b::text,true);
    perform public.qz_plugin_consent('grant',base || jsonb_build_object('code_hash',repeat('d',64),'scope','ledger.read review.write'));
    reset role;
    update qz_private.plugin_codes set expires_at = now() - interval '1 minute' where code_hash = repeat('e',64);
    set local role service_role;
    foreach input in array array[
        exchange || jsonb_build_object('client_id',other),exchange || jsonb_build_object('redirect_uri',uri2),
        exchange || jsonb_build_object('code_hash',repeat('e',64)),
        exchange || '{"resource":"https://wrong.invalid/mcp"}',exchange || jsonb_build_object('challenge',repeat('x',43)),
        exchange || '{"refresh_hash":"bad"}',exchange || '{"scope":"admin"}'
    ] loop
        if public.qz_plugin_token('exchange',input) is distinct from invalid then raise exception '换取绑定不严'; end if;
    end loop;
    if public.qz_plugin_token('exchange',exchange)
       is distinct from jsonb_build_object('ok',true,'scope',scope_all,'expires_in',3600) then raise exception '换取失败'; end if;
    if public.qz_plugin_token('exchange',exchange || jsonb_build_object('access_hash',repeat('9',64),'refresh_hash',repeat('0',64)))
       is distinct from invalid then raise exception '授权码回放'; end if;
    for bad in select * from (values ('b','3','4'),('c','5','6'),('d','7','8')) as x(code,acc,ref) loop
        response := public.qz_plugin_token('exchange',base || jsonb_build_object('code_hash',repeat(bad.code,64),
                                              'access_hash',repeat(bad.acc,64),'refresh_hash',repeat(bad.ref,64)));
        if response->>'ok' is distinct from 'true' then raise exception '签发测试令牌失败'; end if;
    end loop;
    response := public.qz_plugin_read(repeat('1',64),resource);
    sid := (response->>'sessionId')::uuid;
    sid_b := (public.qz_plugin_read(repeat('7',64),resource)->>'sessionId')::uuid;
    sid_r := (public.qz_plugin_read(repeat('3',64),resource)->>'sessionId')::uuid;
    if response - array['memberCode','books','sharedBooks'] is distinct from jsonb_build_object('owner',a,'sessionId',sid,'accountEmail','1@example.invalid',
       'revision',1,'touched',null,'records','[]'::jsonb,'scope',scope_all) then raise exception '读取不符'; end if;
    foreach input in array array[
        rotate || jsonb_build_object('client_id',other),rotate || '{"resource":"https://other.invalid/mcp"}',
        rotate || jsonb_build_object('refresh_hash',repeat('1',64)),
        rotate || jsonb_build_object('access_hash',repeat('3',64))
    ] loop
        if public.qz_plugin_token('refresh',input) is distinct from invalid then raise exception '刷新绑定不严'; end if;
    end loop;
    if public.qz_plugin_token('refresh',rotate) is distinct from jsonb_build_object('ok',true,'scope',scope_all,'expires_in',3600)
       then raise exception '轮换失败'; end if;
    if public.qz_plugin_token('refresh',rotate || jsonb_build_object('access_hash',repeat('a',64),'new_refresh_hash',repeat('b',64)))
       is distinct from invalid then raise exception '旧刷新令牌回放'; end if;
    for bad in select * from (values ('1',resource),('2',resource),('0',resource),('9','other'),('f',resource)) as x(k,url) loop
        begin
            perform public.qz_plugin_read(repeat(bad.k,64),bad.url);
            raise exception '无效或已轮换令牌可读';
        exception when insufficient_privilege then null;
        end;
    end loop;
    for bad in select * from (values
        ('9',resource,b,sid,'manual',manual),('9',resource,a,sid_b,'manual',manual),
        ('9','wrong',a,sid,'manual',manual),('1',resource,a,sid,'manual',manual),
        ('3',resource,a,sid_r,'manual',manual),('7',resource,b,sid_b,'manual',manual),
        ('5',resource,a,(public.qz_plugin_read(repeat('5',64),resource)->>'sessionId')::uuid,'review',note),
        ('9',resource,a,sid,'review',note || note),('9',resource,a,sid,'review',manual),
        ('9',resource,a,sid,'account',manual),('9',resource,a,sid,'manual',manual || note),
        ('9',resource,a,sid,'manual','[{"kind":"ledger","key":"1","value":null}]'::jsonb),
        ('9',resource,a,sid,'manual','[{"kind":"ledger","key":"1","value":{}},{"kind":"ledger","key":"2","value":{}}]'::jsonb)
    ) as x(k,url,uid,connection,action,changes) loop
        begin
            perform public.qz_plugin_commit(repeat(bad.k,64),bad.url,bad.uid,bad.connection,1,bad.action,bad.changes);
            raise exception '越权提交未拒绝 %', bad.action;
        exception when insufficient_privilege then null;
        end;
    end loop;
    if public.qz_plugin_commit(repeat('9',64),resource,a,sid,1,'manual',manual)
       is distinct from '{"ok":true,"revision":2}'::jsonb then raise exception '手动记账失败'; end if;
    if public.qz_plugin_commit(repeat('9',64),resource,a,sid,1,'manual',manual)
       is distinct from '{"ok":false,"conflict":true}'::jsonb then raise exception '旧版本冲突未拦截'; end if;
    perform public.qz_plugin_commit(repeat('9',64),resource,a,sid,2,'manual',
        '[{"kind":"ledger","key":"R","value":{"kind":"退款","original":"L-1"}},
          {"kind":"ledger","key":"L-1","value":{"kind":"支出","net":50}}]');
    perform public.qz_plugin_commit(repeat('9',64),resource,a,sid,3,'manual',
        '[{"kind":"ledger","key":"T","value":{"kind":"支出","transferId":"T"}},
          {"kind":"ledger","key":"T-in","value":{"kind":"收入","transferId":"T"}}]');
    if public.qz_plugin_commit(repeat('7',64),resource,b,sid_b,1,'review',note)
       is distinct from '{"ok":true,"revision":2}'::jsonb then raise exception '审核提交失败'; end if;
    if public.qz_plugin_read(repeat('9',64),resource)->>'revision' is distinct from '4' then
        raise exception '跨账号或双行记账错误';
    end if;
    set local role authenticated;
    response := public.qz_plugin_consent('list','{}');
    if response->>'email' <> '2@example.invalid' or jsonb_array_length(response->'connections') <> 1
       or (response#>'{connections,0}') - array['id','scope','created_at','expires_at'] <> '{}'::jsonb then
        raise exception '授权列表越权';
    end if;
    if public.qz_plugin_consent('revoke',jsonb_build_object('id',sid)) is distinct from invalid then
        raise exception '他人可撤销';
    end if;
    perform set_config('request.jwt.claim.sub',a::text,true);
    if public.qz_plugin_consent('revoke',jsonb_build_object('id',sid)) is distinct from valid then
        raise exception '撤销失败';
    end if;
    set local role service_role;
    if public.qz_plugin_token('revoke',jsonb_build_object('client_id',other,'token_hash',repeat('4',64)))
       is distinct from invalid then raise exception '不同客户端可撤销'; end if;
    if public.qz_plugin_token('revoke',jsonb_build_object('client_id',client,'token_hash',repeat('4',64)))
       is distinct from valid then raise exception '令牌撤销失败'; end if;
    if public.qz_plugin_token('refresh',rotate || jsonb_build_object('refresh_hash',repeat('0',64),
           'access_hash',repeat('a',64),'new_refresh_hash',repeat('b',64))) is distinct from invalid then
        raise exception '已撤销连接可刷新';
    end if;
    reset role;
    update qz_private.plugin_tokens set expires_at = now() - interval '1 second' where digest = repeat('5',64);
    update auth.users set banned_until = now() + interval '1 hour' where id = b;
    set local role service_role;
    for bad in select * from (values ('9'),('3'),('5'),('7')) as x(k) loop
        begin
            perform public.qz_plugin_read(repeat(bad.k,64),resource);
            raise exception '撤销、过期或禁用账号仍可读取';
        exception when insufficient_privilege then null;
        end;
    end loop;
    begin
        perform public.qz_plugin_commit(repeat('9',64),resource,a,sid,4,'manual',manual);
        raise exception '撤销后仍可提交';
    exception when insufficient_privilege then null;
    end;
    reset role;
end
$$;
rollback;
