-- Isolated database check for hierarchical bill tags. All rows roll back.
begin;
insert into auth.users(id,email,email_confirmed_at,is_anonymous,deleted_at)
values ('00000000-0000-4000-8000-000000000021','tags@example.invalid',now(),false,null);
insert into qz_private.dialog_devices(id,user_id,digest)
values ('10000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000021',repeat('b',64));
set local role service_role;
do $$
declare
    u uuid := '00000000-0000-4000-8000-000000000021';
    d uuid := '10000000-0000-4000-8000-000000000021';
    r jsonb;
    snap jsonb;
begin
    r := public.qz_dialog_commit(repeat('b',64),u,d,1,'tag',
        '[{"kind":"tag","key":"t1","value":{"id":"t1","name":"出行","parentId":""}}]'::jsonb);
    if r is distinct from '{"ok":true,"revision":2}'::jsonb then
        raise exception '标签创建动作未保存：%', r;
    end if;
    r := public.qz_dialog_commit(repeat('b',64),u,d,2,'tagging',
        '[{"kind":"ledger","key":"bill1","value":{"id":"bill1","kind":"支出","amount":100,"book":"个人支出","purpose":"个人日常支出","tagIds":["t1"]}}]'::jsonb);
    if r is distinct from '{"ok":true,"revision":3}'::jsonb then
        raise exception '标签分配动作未保存：%', r;
    end if;
    snap := public.qz_dialog_read(repeat('b',64));
    if snap->>'revision' <> '3'
       or not exists (select from jsonb_array_elements(snap->'records') as x(e)
                      where e->>0 = 'tag' and e->>1 = 't1' and e->2->>'name' = '出行')
       or not exists (select from jsonb_array_elements(snap->'records') as x(e)
                      where e->>0 = 'ledger' and e->>1 = 'bill1' and e->2->'tagIds' = '["t1"]'::jsonb) then
        raise exception '标签或账单标签编号未出现在快照中：%', snap;
    end if;
    r := public.qz_dialog_commit(repeat('b',64),u,d,3,'tag',
        '[{"kind":"tag","key":"t2","value":{"id":"t2","name":"餐饮","parentId":""}}]'::jsonb);
    if r is distinct from '{"ok":true,"revision":4}'::jsonb then
        raise exception '第二个标签未保存：%', r;
    end if;
    begin
        perform public.qz_dialog_commit(repeat('b',64),u,d,4,'invented',
            '[{"kind":"tag","key":"t3","value":{"id":"t3","name":"未知动作","parentId":""}}]'::jsonb);
        raise exception '未知动作仍可写入';
    exception when others then
        if sqlerrm = '未知动作仍可写入' then raise; end if;
    end;
end
$$;
reset role;
do $$
declare
    shared jsonb;
begin
    shared := qz_private.shared_records('00000000-0000-4000-8000-000000000021'::uuid,'个人支出');
    if not exists (select from jsonb_array_elements(shared->'records') as x(e)
                   where e->>0 = 'tag' and e->>1 = 't2' and e->2->>'name' = '餐饮') then
        raise exception '共享账本读取缺少标签记录：%', shared;
    end if;
end
$$;
rollback;
