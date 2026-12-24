-- Requires the bearer-action migration. Adds private import-rule records and
-- the "rule" action. No business rows are created by this migration. Rules
-- are only visible in the owner's workspace; shared views never receive them.

begin;

do $$
declare c record;
begin
    for c in
        select conname from pg_constraint
        where conrelid = 'qz_private.workspace_records'::regclass
          and contype = 'c'
          and pg_get_constraintdef(oid) ilike '%kind%'
    loop
        execute format('alter table qz_private.workspace_records drop constraint %I', c.conname);
    end loop;
end
$$;
alter table qz_private.workspace_records add constraint workspace_records_kind_check
    check (kind in ('ledger','import','batch','note','base','pref','meta','category','tag','counterparty','claim','claimLink','rule'));

create or replace function qz_private.apply_workspace(
    p_owner uuid, p_revision bigint, p_action text, p_changes jsonb
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
    rev bigint;
    stamp timestamptz;
begin
    if p_action is null or p_action not in ('manual','review','account','company','category','classify','book','import','tag','tagging','claim','bearer','rule')
       or jsonb_typeof(p_changes) is distinct from 'array' then
        raise exception '不支持该账本操作。';
    end if;
    if jsonb_array_length(p_changes) = 0 or exists (
        select from jsonb_array_elements(p_changes) as x(c)
        where jsonb_typeof(c) is distinct from 'object'
           or jsonb_typeof(c->'kind') is distinct from 'string'
           or c->>'kind' not in ('ledger','import','batch','note','base','pref','meta','category','tag','counterparty','claim','claimLink','rule')
           or jsonb_typeof(c->'key') is distinct from 'string' or c->>'key' = ''
           or not (c ? 'value') or jsonb_typeof(c->'value') not in ('object','null')
           or c - array['kind','key','value'] <> '{}'::jsonb
    ) or exists (
        select from jsonb_array_elements(p_changes) as x(c)
        group by c->>'kind', c->>'key' having count(*) > 1
    ) then
        raise exception '请检查变更记录的类型、内容和重复编号。';
    end if;

    -- 同一用户并发首次写入由唯一键串行化。后续写入按版本比较并更新，
    -- 其他用户使用各自的行锁。任何后续失败都会回滚本次版本更新。
    if p_revision = 1 then
        insert into qz_private.workspace_heads(user_id) values (p_owner) on conflict do nothing;
    end if;
    update qz_private.workspace_heads set revision = revision + 1, touched = clock_timestamp()
    where user_id = p_owner and revision = p_revision
    returning revision, touched into rev, stamp;
    if not found then
        return '{"ok":false,"conflict":true}'::jsonb;
    end if;

    insert into qz_private.workspace_history(user_id,revision,kind,ref,prior,next,event,updated)
    select p_owner, rev, c->>'kind', c->>'key', r.body, nullif(c->'value','null'::jsonb), p_action, stamp
    from jsonb_array_elements(p_changes) as x(c)
    left join qz_private.workspace_records r
      on r.user_id = p_owner and r.kind = c->>'kind' and r.ref = c->>'key';
    delete from qz_private.workspace_records r using qz_private.workspace_history h
    where h.user_id = p_owner and h.revision = rev and h.next is null
      and r.user_id = h.user_id and r.kind = h.kind and r.ref = h.ref;
    insert into qz_private.workspace_records(user_id,kind,ref,body)
    select user_id,kind,ref,next from qz_private.workspace_history
    where user_id = p_owner and revision = rev and next is not null
    on conflict (user_id,kind,ref) do update set body = excluded.body;
    return jsonb_build_object('ok',true,'revision',rev);
end
$$;

commit;
