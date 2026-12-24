-- Isolated database check for the import action. All rows are rolled back.
begin;
insert into auth.users(id,email,email_confirmed_at,is_anonymous,deleted_at)
values ('00000000-0000-4000-8000-000000000001','importer@example.invalid',now(),false,null);
insert into qz_private.dialog_devices(id,user_id,digest)
values ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001',repeat('1',64));
set local role service_role;
do $$
declare
    r jsonb;
    snap jsonb;
begin
    r := public.qz_dialog_commit(repeat('1',64),
        '00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',1,'import',
        '[{"kind":"batch","key":"live-WX-0001","value":{"id":"WX-0001","scope":"live","source":"微信导入","total":1,"added":1,"ids":[1]}},{"kind":"import","key":"live-1","value":{"id":1,"scope":"live","source":"微信导入","status":"待审核","amount":1234}}]'::jsonb);
    if r is distinct from '{"ok":true,"revision":2}'::jsonb then
        raise exception '对话导入动作未保存：%', r;
    end if;
    snap := public.qz_dialog_read(repeat('1',64));
    if snap->>'revision' <> '2' or jsonb_array_length(snap->'records') <> 2
       or not exists (select from jsonb_array_elements(snap->'records') as x(e)
                      where e->>0 = 'import' and e->>1 = 'live-1'
                        and e->2->>'status' = '待审核' and e->2->>'amount' = '1234') then
        raise exception '导入记录未出现在快照中：%', snap;
    end if;
    if public.qz_dialog_commit(repeat('1',64),
        '00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',1,'import',
        '[{"kind":"import","key":"live-2","value":{"id":2}}]'::jsonb) is distinct from '{"ok":false,"conflict":true}'::jsonb then
        raise exception '旧版本导入覆盖了已保存的导入';
    end if;
    begin
        perform public.qz_dialog_commit(repeat('1',64),
            '00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',2,'invented',
            '[{"kind":"import","key":"live-3","value":{"id":3}}]'::jsonb);
        raise exception '未知动作仍可写入';
    exception when others then
        if sqlerrm = '未知动作仍可写入' then raise; end if;
    end;
end
$$;
rollback;
