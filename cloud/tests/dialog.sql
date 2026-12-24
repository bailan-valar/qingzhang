-- 仅支持隔离测试。所有账号、设备和业务数据在事务内生成并回滚。
begin;
insert into auth.users(id,email,email_confirmed_at,is_anonymous,deleted_at,banned_until)
select ('00000000-0000-4000-8000-00000000000'||i)::uuid,
       i::text||'@example.invalid', case when i <> 3 then now() end, i = 4,
       case when i = 5 then now() end, case when i = 6 then now() + interval '1 hour' end
from generate_series(1,6) i;
insert into auth.sessions(id,user_id) select id,id from auth.users;
insert into qz_private.dialog_devices(id,user_id,digest)
select ('10000000-0000-4000-8000-00000000000'||i)::uuid,
       ('00000000-0000-4000-8000-00000000000'||i)::uuid,repeat(i::text,64)
from generate_series(1,6) i;
insert into qz_private.dialog_devices(id,user_id,digest,expires_at)
values ('10000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000001',
        repeat('7',64),now() - interval '1 minute');
update qz_private.dialog_devices set expires_at = now() + interval '1 hour' where digest = repeat('1',64);

do $$
declare
    r text;
    ns text;
    sig text;
    f oid;
    bad text;
    a uuid := '00000000-0000-4000-8000-000000000001';
begin
    if not (select relrowsecurity from pg_class where oid = 'qz_private.dialog_devices'::regclass) then
        raise exception '设备表缺少 RLS';
    end if;
    foreach r in array array['anon','authenticated','service_role'] loop
        if has_schema_privilege(r,'qz_private','usage')
           or has_table_privilege(r,'qz_private.dialog_devices','select,insert,update,delete,truncate')
           or has_function_privilege(r,'qz_private.workspace_snapshot(uuid,uuid)','execute')
           or has_function_privilege(r,'qz_private.apply_workspace(uuid,bigint,text,jsonb)','execute') then
            raise exception '角色 % 意外获得内部权限', r;
        end if;
        foreach ns in array array['public','qz_rpc'] loop
            foreach sig in array array['qz_dialog_read(text)','qz_dialog_commit(text,uuid,uuid,bigint,text,jsonb)'] loop
                f := (ns || '.' || sig)::regprocedure;
                if (select prosecdef from pg_proc where oid = f) <> (ns = 'qz_rpc')
                   or has_function_privilege(r,f,'execute') <> (r = 'service_role') then
                    raise exception '设备授权边界不符 % % %', r, ns, sig;
                end if;
            end loop;
        end loop;
    end loop;
    foreach bad in array array[repeat('F',64),repeat('g',64),repeat('a',63),repeat('b',65)] loop
        begin
            insert into qz_private.dialog_devices(user_id,digest) values(a,bad);
            raise exception '接受了格式错误的摘要';
        exception when check_violation then null;
        end;
    end loop;
    begin
        insert into qz_private.dialog_devices(user_id,digest) values(a,repeat('2',64));
        raise exception '重复绑定已注册摘要';
    exception when unique_violation then null;
    end;
end
$$;

set local role authenticated;
do $$
begin
    perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
    begin
        perform public.qz_dialog_read(repeat('1',64));
        raise exception '普通账号不应能调用对话入口';
    exception when insufficient_privilege then null;
    end;
end
$$;

set local role service_role;
do $$
declare
    a uuid := '00000000-0000-4000-8000-000000000001';
    b uuid := '00000000-0000-4000-8000-000000000002';
    da uuid := '10000000-0000-4000-8000-000000000001';
    db uuid := '10000000-0000-4000-8000-000000000002';
    payload jsonb := '[{"kind":"base","key":"现金","value":{"amount":200}}]';
    bad record;
    snapshot jsonb;
begin
    begin
        update qz_private.dialog_devices set user_id = b where id = da;
        raise exception '禁止通过 API 更换设备所有者';
    exception when insufficient_privilege then null;
    end;
    for bad in
        select repeat(i::text,64) as digest,
               ('00000000-0000-4000-8000-00000000000'||case when i = 7 then 1 else i end)::uuid as uid,
               ('10000000-0000-4000-8000-00000000000'||i)::uuid as did
        from generate_series(3,7) i
        union all values (repeat('f',64),a,da),('wrong',a,da),(null,a,da)
    loop
        begin
            perform public.qz_dialog_read(bad.digest);
            raise exception '无效授权可读取';
        exception when insufficient_privilege then null;
        end;
        begin
            perform public.qz_dialog_commit(bad.digest,bad.uid,bad.did,1,'account',payload);
            raise exception '无效授权可提交';
        exception when insufficient_privilege then null;
        end;
    end loop;
    for bad in select * from (values (b,da),(a,db),(b,db),(a,a),(null,da),(a,null)) as x(uid,did)
    loop
        begin
            perform public.qz_dialog_commit(repeat('1',64),bad.uid,bad.did,1,'account',payload);
            raise exception '设备、账号或摘要不匹配仍能提交';
        exception when insufficient_privilege then null;
        end;
    end loop;
    begin
        perform public.qz_workspace_commit(a,da,1,'account',payload);
        raise exception '网页接受了对话设备 ID';
    exception when insufficient_privilege then null;
    end;
    snapshot := public.qz_dialog_read(repeat('1',64));
    if snapshot - array['memberCode','books','sharedBooks'] is distinct from jsonb_build_object('owner',a,'sessionId',da,'accountEmail','1@example.invalid',
                  'revision',1,'touched',null,'records','[]'::jsonb) then
        raise exception '读取结果错误或包含多余字段';
    end if;
    if public.qz_dialog_commit(repeat('1',64),a,da,1,'account',payload)
       is distinct from '{"ok":true,"revision":2}'::jsonb then raise exception '对话写入失败'; end if;
    if public.qz_workspace_commit(a,a,1,'account',payload) is distinct from '{"ok":false,"conflict":true}'::jsonb then
        raise exception '旧版本网页覆盖了对话变更';
    end if;
    if public.qz_workspace_commit(a,a,2,'account','[{"kind":"base","key":"现金","value":{"amount":300}}]')
       is distinct from '{"ok":true,"revision":3}'::jsonb then raise exception '网页写入失败'; end if;
    if public.qz_dialog_commit(repeat('1',64),a,da,2,'account',payload)
       is distinct from '{"ok":false,"conflict":true}'::jsonb then raise exception '对话覆盖了网页变更'; end if;
    if public.qz_dialog_read(repeat('2',64))->'records' is distinct from '[]'::jsonb then
        raise exception '跨账号读取';
    end if;
end
$$;

reset role;
insert into qz_private.workspace_archives(user_id,ref,body)
values ('00000000-0000-4000-8000-000000000001','archive','{"private":true}');
do $$
begin
    if (select count(*) from qz_private.workspace_history) <> 2
       or not exists (select from qz_private.workspace_history where revision = 3 and event = 'account'
                      and prior = '{"amount":200}'::jsonb and next = '{"amount":300}'::jsonb) then
        raise exception '跨端历史不连续';
    end if;
end
$$;
set local role service_role;
do $$
declare snap jsonb := public.qz_dialog_read(repeat('1',64));
begin
    if snap->'records' is distinct from '[["base","现金",{"amount":300}]]'::jsonb
       or snap->>'revision' <> '3' or snap::text like '%'||repeat('1',64)||'%' then
        raise exception '对话读取错误或返回敏感内部字段';
    end if;
end
$$;
reset role;
update qz_private.dialog_devices set revoked_at = clock_timestamp() where digest = repeat('1',64);
set local role service_role;
do $$
begin
    begin
        perform public.qz_dialog_read(repeat('1',64));
        raise exception '已吊销设备仍能读取';
    exception when insufficient_privilege then null;
    end;
    begin
        perform public.qz_dialog_commit(repeat('1',64),'00000000-0000-4000-8000-000000000001',
            '10000000-0000-4000-8000-000000000001',3,'account','[{"kind":"base","key":"现金","value":null}]');
        raise exception '读取后吊销仍能提交';
    exception when insufficient_privilege then null;
    end;
end
$$;
set local role authenticated;
do $$
declare snap jsonb := public.qz_workspace_read();
begin
    if snap->'records' is distinct from '[["base","现金",{"amount":300}]]'::jsonb
       or snap->>'revision' <> '3' then raise exception '设备吊销影响网页账本'; end if;
end
$$;
reset role;
delete from auth.users where id = '00000000-0000-4000-8000-000000000001';
do $$
begin
    if (select count(*) from qz_private.dialog_devices) <> 5 then
        raise exception '删除账号未按所属关系清理设备';
    end if;
end
$$;
rollback;
