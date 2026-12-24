-- 仅供隔离 PostgreSQL 验证。两个用户使用相同业务编号和独立会话。
begin;
insert into auth.users(id,email,email_confirmed_at,is_anonymous) values
    ('00000000-0000-4000-8000-000000000001','a@example.invalid',now(),false),
    ('00000000-0000-4000-8000-000000000002','b@example.invalid',now(),false),
    ('00000000-0000-4000-8000-000000000003','pending@example.invalid',null,false),
    ('00000000-0000-4000-8000-000000000004',null,now(),true);
insert into auth.sessions(id,user_id) select id,id from auth.users;
do $$
declare
    r text;
    ns text;
    sig text;
    ident oid;
    obj oid;
begin
    foreach r in array array['anon','authenticated','service_role'] loop
        if has_schema_privilege(r,'qz_private','usage') then raise exception '内部表不应开放'; end if;
        foreach obj in array array[
            'qz_private.workspace_heads'::regclass,'qz_private.workspace_records'::regclass,
            'qz_private.workspace_history'::regclass,'qz_private.workspace_archives'::regclass
        ] loop
            if not (select relrowsecurity from pg_class where oid = obj)
               or has_table_privilege(r,obj,'select,insert,update,delete,truncate') then
                raise exception '记录表未隔离';
            end if;
        end loop;
        foreach ns in array array['public','qz_rpc'] loop
            foreach sig in array array['qz_data()','qz_preview(jsonb)','qz_commit(uuid)',
                'qz_workspace_read()','qz_workspace_commit(uuid,uuid,bigint,text,jsonb)'] loop
                ident := (ns || '.' || sig)::regprocedure;
                if (select prosecdef from pg_proc where oid = ident) <> (ns = 'qz_rpc') then
                    raise exception '函数权限类型不符 %', sig;
                end if;
                if has_function_privilege(r,ident,'execute') <>
                   ((r = 'authenticated' and sig = 'qz_workspace_read()')
                   or (r = 'service_role' and sig = 'qz_workspace_commit(uuid,uuid,bigint,text,jsonb)')) then
                    raise exception '函数授权不符 % % %', r, ns, sig;
                end if;
            end loop;
        end loop;
    end loop;
end
$$;

set local role authenticated;
do $$
declare
    a uuid := '00000000-0000-4000-8000-000000000001';
    b uuid := '00000000-0000-4000-8000-000000000002';
    snap jsonb;
begin
    perform set_config('request.jwt.claim.sub',a::text,true);
    snap := public.qz_workspace_read();
    if snap - array['memberCode','books','sharedBooks'] <> jsonb_build_object('owner',a,'sessionId',a,'accountEmail','a@example.invalid',
                                  'revision',1,'touched',null,'records','[]'::jsonb) then
        raise exception '空账本不符';
    end if;
    begin
        perform public.qz_workspace_commit(a,a,1,'manual','[{"kind":"ledger","key":"1","value":{}}]');
        raise exception '浏览器不应直接写账';
    exception when insufficient_privilege then null;
    end;
    perform set_config('qz.test_session',b::text,true);
    begin
        perform public.qz_workspace_read();
        raise exception '会话与用户不匹配';
    exception when insufficient_privilege then null;
    end;
    perform set_config('qz.test_session','',true);
end
$$;
reset role;
do $$
begin
    if exists (select from qz_private.workspace_heads) then raise exception '读取改变了空账本'; end if;
end
$$;

set local role service_role;
do $$
declare
    a uuid := '00000000-0000-4000-8000-000000000001';
    b uuid := '00000000-0000-4000-8000-000000000002';
    u uuid;
    bad jsonb;
    snapshot jsonb;
    changes jsonb := '[{"kind":"pref","key":"现金","value":{"name":"现金"}},
                      {"kind":"base","key":"现金","value":{"amount":600}}]';
begin
    foreach u in array array['00000000-0000-4000-8000-000000000003'::uuid,
                             '00000000-0000-4000-8000-000000000004'::uuid] loop
        begin
            perform public.qz_workspace_commit(u,u,1,'account',changes);
            raise exception '未验证或匿名用户意外写入';
        exception when insufficient_privilege then null;
        end;
    end loop;
    begin
        perform public.qz_workspace_commit(a,b,1,'account',changes);
        raise exception '跨用户会话提交';
    exception when insufficient_privilege then null;
    end;
    if public.qz_workspace_commit(a,a,9,'account',changes) <> '{"ok":false,"conflict":true}'::jsonb then
        raise exception '初次写入错误版本未拒绝';
    end if;
    if public.qz_workspace_commit(a,a,1,'account',changes) <> '{"ok":true,"revision":2}'::jsonb then
        raise exception '首批提交失败';
    end if;
    if public.qz_workspace_commit(a,a,1,'account',changes) <> '{"ok":false,"conflict":true}'::jsonb then
        raise exception '重复提交未阻止';
    end if;
    foreach bad in array array[
        '[]'::jsonb,changes || changes,
        '[{"kind":"archive","key":"1","value":{}}]'::jsonb,
        '[{"kind":"base","key":"现金"}]'::jsonb,
        '[{"kind":"pref","key":"现金","value":[]}]'::jsonb,
        '[{"kind":"note","key":"1","value":{},"user_id":"other"}]'::jsonb
    ] loop
        begin
            perform public.qz_workspace_commit(a,a,2,'account',bad);
        exception when raise_exception then continue;
        end;
        raise exception '无效变更未阻止';
    end loop;
    if public.qz_workspace_commit(a,a,2,'account',
        '[{"kind":"pref","key":"现金","value":{"name":"现金","group":"资产"}},
          {"kind":"base","key":"现金","value":null}]') <> '{"ok":true,"revision":3}'::jsonb then
        raise exception '修改和删除未提交';
    end if;
    snapshot := public.qz_workspace_commit(b,b,1,'account',changes);
    if snapshot <> '{"ok":true,"revision":2}'::jsonb then raise exception '独立版本错误'; end if;
end
$$;
reset role;
insert into qz_private.workspace_archives(user_id,ref,body) values
    ('00000000-0000-4000-8000-000000000001','1','{"private":true}');
do $$
declare
    a uuid := '00000000-0000-4000-8000-000000000001';
begin
    if (select count(*) from qz_private.workspace_history where user_id = a) <> 4
       or not exists (select from qz_private.workspace_history where user_id = a and event = 'account'
           and revision = 3 and kind = 'base' and prior = '{"amount":600}'::jsonb and next is null)
       or not exists (select from qz_private.workspace_history where user_id = a and event = 'account'
           and revision = 3 and kind = 'pref' and prior = '{"name":"现金"}'::jsonb and next->>'group' = '资产') then
        raise exception '更新与删除未生成完整历史';
    end if;
end
$$;
set local role authenticated;
do $$
declare
    snap jsonb;
begin
    perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
    snap := public.qz_workspace_read();
    if snap->>'revision' <> '3' or snap->>'touched' is null
       or snap->'records' <> '[["pref","现金",{"name":"现金","group":"资产"}]]'::jsonb then
        raise exception '读取结果不符或含原始档';
    end if;
    perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
    snap := public.qz_workspace_read();
    if snap->>'revision' <> '2' or snap->>'accountEmail' <> 'b@example.invalid'
       or snap->'records' <> '[["base","现金",{"amount":600}],["pref","现金",{"name":"现金"}]]'::jsonb then
        raise exception '用户数据混淆';
    end if;
end
$$;
reset role;
delete from auth.sessions where user_id = '00000000-0000-4000-8000-000000000002';
set local role service_role;
do $$
declare b uuid := '00000000-0000-4000-8000-000000000002';
begin
    perform public.qz_workspace_commit(b,b,2,'account','[{"kind":"base","key":"现金","value":null}]');
    raise exception '注销后仍可提交';
exception when insufficient_privilege then null;
end
$$;
reset role;
delete from auth.users where id = '00000000-0000-4000-8000-000000000001';
do $$
begin
    if (select count(*) from qz_private.workspace_heads) <> 1
       or (select count(*) from qz_private.workspace_records) <> 2
       or (select count(*) from qz_private.workspace_history) <> 2
       or exists (select from qz_private.workspace_archives) then
        raise exception '级联删除不完整或误删其他用户';
    end if;
end
$$;
rollback;
