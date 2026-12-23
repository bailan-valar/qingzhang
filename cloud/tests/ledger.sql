-- 仅在隔离 PostgreSQL 中执行。所有模拟数据和身份在结束时回滚。
begin;
insert into auth.users(id, email, email_confirmed_at, is_anonymous) values
    ('00000000-0000-4000-8000-000000000001', 'alice@example.invalid', now(), false),
    ('00000000-0000-4000-8000-000000000002', 'bob@example.invalid', now(), false),
    ('00000000-0000-4000-8000-000000000003', 'pending@example.invalid', null, false),
    ('00000000-0000-4000-8000-000000000004', null, now(), true);
insert into auth.sessions (id, user_id) select id, id from auth.users;

do $$
declare
    sig text;
    outer_fn oid;
    inner_fn oid;
begin
    foreach sig in array array['qz_data()', 'qz_preview(jsonb)', 'qz_commit(uuid)'] loop
        outer_fn := ('public.' || sig)::regprocedure;
        inner_fn := ('qz_rpc.' || sig)::regprocedure;
        if (select prosecdef from pg_proc where oid = outer_fn)
           or not (select prosecdef from pg_proc where oid = inner_fn) then
            raise exception '接口 % 的权限边界不符', sig;
        end if;
        if has_function_privilege('anon', inner_fn, 'execute')
           or not has_function_privilege('authenticated', inner_fn, 'execute')
           or not has_function_privilege('authenticated', outer_fn, 'execute') then
            raise exception '接口 % 的执行授权不符', sig;
        end if;
    end loop;
end
$$;

set local role anon;
do $$
begin
    if has_schema_privilege('qz_rpc','usage') or has_schema_privilege('qz_private','usage')
       or has_function_privilege('public.qz_data()', 'execute')
       or has_function_privilege('public.qz_preview(jsonb)', 'execute')
       or has_function_privilege('public.qz_commit(uuid)', 'execute') then
        raise exception '匿名访问未关闭';
    end if;
end
$$;

set local role authenticated;
do $$
declare
    alice text := '00000000-0000-4000-8000-000000000001';
    bob text := '00000000-0000-4000-8000-000000000002';
    unverified text;
    spend jsonb := '{"日期":"2020-01-01","类型":"支出","金额":"28.01","支出用途":"个人日常支出",
                     "一级分类":"吃","账户":"模拟储蓄卡（1234）","备注":"午饭"}';
    transfer jsonb := '{"日期":"2020-01-02","类型":"转账","金额":"120","转出账户":"微信零钱",
                        "转入账户":"现金","备注":"提现"}';
    credit jsonb := '{"日期":"2020-02-02","类型":"退款","金额":"8.01","账户":"现金","备注":"退货"}';
    bad jsonb;
    p jsonb;
    response jsonb;
    snapshot jsonb;
    token uuid;
    prior uuid;
    original uuid;
    advance uuid;
begin
    if has_schema_privilege('qz_private','usage') then
        raise exception '客户端不应直接访问内表';
    end if;
    if not has_schema_privilege('qz_rpc','usage') or has_schema_privilege('qz_rpc','create') then
        raise exception '已登录用户只需内层接口的使用权限';
    end if;
    foreach unverified in array array['00000000-0000-4000-8000-000000000003',
        '00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000005'] loop
        perform set_config('request.jwt.claim.sub', unverified, true);
        begin
            perform public.qz_data();
            raise exception '未确认邮箱、匿名或无效账号不应读取数据';
        exception when insufficient_privilege then null;
        end;
        begin
            perform public.qz_preview(jsonb_build_object('action','manual','entry',spend));
            raise exception '未确认邮箱、匿名或无效账号不应写入数据';
        exception when insufficient_privilege then null;
        end;
    end loop;
    perform set_config('request.jwt.claim.sub', alice, true);
    perform set_config('qz.test_session',bob,true);
    begin
        perform public.qz_data();
        raise exception '不可使用另一个账号的会话';
    exception when insufficient_privilege then null;
    end;
    perform set_config('qz.test_session','',true);
    if public.qz_data()->>'accountEmail' is distinct from 'alice@example.invalid' then
        raise exception '未返回当前登录用户的邮箱';
    end if;
    foreach bad in array array[
        spend - '账户', spend - '支出用途', spend || '{"支出用途":"未知"}', spend || '{"账户":"支付宝"}',
        spend || '{"账户":"1234 5678 9012 3456"}', spend || '{"金额":"0"}', spend || '{"金额":"0.001"}',
        spend || '{"金额":1.10}', spend || '{"来源":"微信导入"}', spend || '{"日期":"2020-02-30"}',
        spend || '{"日期":"9999-01-01"}', spend || '{"时间":"24:11"}', spend || '{"类型":"任意"}',
        transfer - '转入账户', transfer || '{"转出账户":"信用卡（1234）","转入账户":"信用卡(1234)"}', credit
    ] loop
        begin
            perform public.qz_preview(jsonb_build_object('action','manual','entry',bad));
        exception when raise_exception then continue;
        end;
        raise exception '非法记录意外通过 %', bad;
    end loop;

    p := jsonb_build_object('action','manual','entry',spend);
    foreach bad in array array[
        p || '{"action":"import"}', p || '{"confirmDuplicate":true}', p || '{"confirmDuplicate":"true"}',
        p || jsonb_build_object('user_id', bob)
    ] loop
        begin
            perform public.qz_preview(bad);
        exception when raise_exception then continue;
        end;
        raise exception '非法请求意外通过 %', bad;
    end loop;
    token := (public.qz_preview(p)->>'ticket')::uuid;
    prior := (public.qz_preview(p)->>'ticket')::uuid;
    if public.qz_data()->'ledger' <> '[]'::jsonb then raise exception '预览影响账本'; end if;
    perform set_config('request.jwt.claim.sub', bob, true);
    begin
        perform public.qz_commit(token);
        raise check_violation using message = '跨用户使用了预览票据';
    exception when raise_exception then null;
    end;
    perform set_config('request.jwt.claim.sub', alice, true);
    response := public.qz_commit(token);
    original := (response->>'id')::uuid;
    if response is distinct from public.qz_commit(token) or original is null
       or public.qz_data()#>>'{ledger,0,account}' <> '模拟储蓄卡(1234)'
       or public.qz_data()#>>'{ledger,0,source}' <> '手动记账'
       or jsonb_array_length(public.qz_data()->'ledger') <> 1 then
        raise exception '幂等保存或账户规范化错误';
    end if;
    begin
        perform public.qz_commit(prior);
        raise check_violation using message = '另一设备上的旧预览仍然有效';
    exception when raise_exception then null;
    end;

    response := public.qz_preview(p);
    if coalesce(response#>>'{result,duplicate}','') = '' then raise exception '遗漏重复提示'; end if;
    begin
        perform public.qz_commit((response->>'ticket')::uuid);
        raise check_violation using message = '未确认重复直接入账';
    exception when raise_exception then null;
    end;
    response := public.qz_preview(p || '{"confirmDuplicate":true}');
    perform public.qz_commit((response->>'ticket')::uuid);

    credit := credit || jsonb_build_object('原单',original);
    begin
        perform public.qz_preview(jsonb_build_object('action','manual','entry',credit || '{"类型":"报销回款"}'));
        raise check_violation using message = '个人支出不应报销';
    exception when raise_exception then null;
    end;
    foreach p in array array[credit,transfer,transfer || '{"类型":"还款","日期":"2020-01-08"}',
        '{"类型":"收入","一级分类":"工资","金额":"200","日期":"2020-01-05","账户":"现金","备注":"测试工资"}'::jsonb,
        spend || '{"支出用途":"公司代报销","金额":"100.05"}'] loop
        response := public.qz_preview(jsonb_build_object('action','manual','entry',p));
        response := public.qz_commit((response->>'ticket')::uuid);
    end loop;
    advance := (response->>'id')::uuid;
    credit := credit || jsonb_build_object('原单',advance);
    foreach p in array array[credit, credit || '{"类型":"报销回款","金额":"92.04"}'] loop
        response := public.qz_preview(jsonb_build_object('action','manual','entry',p));
        perform public.qz_commit((response->>'ticket')::uuid);
    end loop;
    begin
        perform public.qz_preview(jsonb_build_object('action','manual','entry',credit || '{"金额":"0.01"}'));
        raise check_violation using message = '退款和回款超额';
    exception when raise_exception then null;
    end;
    snapshot := public.qz_data()->'ledger';
    if jsonb_array_length(snapshot) <> 9
       or not snapshot @> jsonb_build_array(jsonb_build_object('id',advance,'amount',10005,'net',9204,'outstanding',0))
       or not snapshot @> jsonb_build_array(jsonb_build_object('id',original,'amount',2801,'net',2000))
       or not snapshot @> '[{"kind":"退款","purpose":"个人日常支出"},{"kind":"报销回款","purpose":"公司代报销"}]'::jsonb
       or not snapshot @> '[{"kind":"转账","account":"微信零钱","toAccount":"现金","net":0}]'::jsonb then
        raise exception '跨月、金额或转账统计错误';
    end if;
    perform set_config('request.jwt.claim.sub', bob, true);
    if public.qz_data()->'ledger' <> '[]'::jsonb
       or public.qz_data()->>'accountEmail' is distinct from 'bob@example.invalid' then
        raise exception '跨用户读取';
    end if;
    begin
        perform public.qz_preview(jsonb_build_object('action','manual','entry',credit));
        raise check_violation using message = '跨用户关联原单';
    exception when raise_exception then null;
    end;
    response := public.qz_preview(jsonb_build_object('action','manual','entry',spend));
    perform public.qz_commit((response->>'ticket')::uuid);
    if jsonb_array_length(public.qz_data()->'ledger') <> 1 then raise exception '第二本账写入错误'; end if;
end
$$;

reset role;
insert into qz_private.previews(user_id, ticket, revision, item, blocked, expires_at)
    select user_id, '00000000-0000-4000-8000-000000000010', revision,
           '{"日期":"2020-02-01","类型":"收入","金额":"1","账户":"现金","备注":"过期预览","一级分类":"其他收入"}',
           false, clock_timestamp() - interval '1 second'
    from qz_private.book_versions where user_id = '00000000-0000-4000-8000-000000000002';
set local role authenticated;
do $$
begin
    perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
    begin
        perform public.qz_commit('00000000-0000-4000-8000-000000000010');
        raise check_violation using message = '过期票据仍然有效';
    exception when raise_exception then null;
    end;
end
$$;
reset role;
delete from auth.sessions where user_id='00000000-0000-4000-8000-000000000002';
set local role authenticated;
do $$
begin
    perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
    begin
        perform public.qz_data();
        raise exception '注销后不可继续使用旧会话';
    exception when insufficient_privilege then null;
    end;
end
$$;
reset role;
delete from auth.users where id = '00000000-0000-4000-8000-000000000001';
do $$
begin
    if exists (select from qz_private.entries where user_id = '00000000-0000-4000-8000-000000000001') then
        raise exception '删除 Auth 用户时未级联删除账目';
    end if;
end
$$;
rollback;
