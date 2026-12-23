-- 在 001 之上安装。qz_private、qz_rpc 均须留在 Data API 公开模式之外。
begin;

-- 阻止切换期间旧版新增流水。已有流水须先单独迁移和校验，原始表始终保留。
lock table qz_private.book_versions, qz_private.previews, qz_private.entries in access exclusive mode;
do $$
begin
    if exists (select from qz_private.entries) then
        raise exception 'QZ_V1_NOT_EMPTY 旧版已有流水，请先完成旧账迁移与核验。';
    end if;
    if exists (select from qz_private.previews where expires_at > clock_timestamp()) then
        raise exception 'QZ_V1_PENDING 旧版还有未过期的预览，请待其失效后再切换。';
    end if;
end
$$;
revoke execute on function public.qz_data(), public.qz_preview(jsonb), public.qz_commit(uuid),
    qz_rpc.qz_data(), qz_rpc.qz_preview(jsonb), qz_rpc.qz_commit(uuid)
    from public, anon, authenticated, service_role;

create table qz_private.workspace_heads (
    user_id uuid primary key references auth.users(id) on delete cascade,
    revision bigint not null default 1 check (revision >= 1),
    touched timestamptz not null default clock_timestamp()
);
create table qz_private.workspace_records (
    user_id uuid not null references qz_private.workspace_heads(user_id) on delete cascade,
    kind text not null check (kind in ('ledger','import','batch','note','base','pref','meta','category')),
    ref text not null check (ref <> ''),
    body jsonb not null check (jsonb_typeof(body) = 'object'),
    primary key (user_id,kind,ref)
);
create table qz_private.workspace_history (
    user_id uuid not null references qz_private.workspace_heads(user_id) on delete cascade,
    revision bigint not null check (revision >= 1),
    kind text not null,
    ref text not null,
    prior jsonb,
    next jsonb,
    event text not null,
    updated timestamptz not null,
    primary key (user_id,revision,kind,ref)
);
-- 迁移原始档与当前数据分离，不得经正常读写接口访问。
create table qz_private.workspace_archives (
    user_id uuid not null references qz_private.workspace_heads(user_id) on delete cascade,
    ref text not null check (ref <> ''),
    body jsonb not null check (jsonb_typeof(body) = 'object'),
    primary key (user_id,ref)
);
alter table qz_private.workspace_heads enable row level security;
alter table qz_private.workspace_records enable row level security;
alter table qz_private.workspace_history enable row level security;
alter table qz_private.workspace_archives enable row level security;
revoke all on schema qz_private from public, anon, authenticated, service_role;
revoke all on qz_private.workspace_heads, qz_private.workspace_records,
    qz_private.workspace_history, qz_private.workspace_archives from public, anon, authenticated, service_role;

-- 首次读取不会写入。空账本在第一次成功提交后才创建数据库记录。
create function qz_rpc.qz_workspace_read() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    u uuid := qz_private.owner_id();
begin
    return (
        select jsonb_build_object(
            'owner', u, 'sessionId', (auth.jwt()->>'session_id')::uuid, 'accountEmail', a.email,
            'revision', coalesce(h.revision, 1), 'touched', h.touched,
            'records', coalesce((
                select jsonb_agg(jsonb_build_array(kind,ref,body) order by kind,ref)
                from qz_private.workspace_records where user_id = u
            ), '[]'::jsonb)
        )
        from auth.users a left join qz_private.workspace_heads h on h.user_id = a.id
        where a.id = u
    );
end
$$;

-- 仅 Worker 使用服务端凭证调用。身份参数来自上面的读取，变更取自服务端 plan。
-- 不接受浏览器直接提供的身份、记录或版本历史。
create function qz_rpc.qz_workspace_commit(
    p_owner uuid, p_session uuid, p_revision bigint, p_action text, p_changes jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    rev bigint;
    stamp timestamptz;
begin
    if not exists (
        select from auth.sessions s join auth.users a on a.id = s.user_id
        where s.id = p_session and s.user_id = p_owner
          and a.email_confirmed_at is not null and a.is_anonymous is false
    ) then
        raise insufficient_privilege using message = '会话已失效，请重新登录。';
    end if;
    if p_action is null or p_action not in ('manual','review','account','company','category','classify','book')
       or jsonb_typeof(p_changes) is distinct from 'array' then
        raise exception '不支持该账本操作。';
    end if;
    if jsonb_array_length(p_changes) = 0 or exists (
        select from jsonb_array_elements(p_changes) as x(c)
        where jsonb_typeof(c) is distinct from 'object'
           or jsonb_typeof(c->'kind') is distinct from 'string'
           or c->>'kind' not in ('ledger','import','batch','note','base','pref','meta','category')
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

create function public.qz_workspace_read() returns jsonb
language sql stable security invoker set search_path = '' as $$
    select qz_rpc.qz_workspace_read()
$$;
create function public.qz_workspace_commit(
    p_owner uuid, p_session uuid, p_revision bigint, p_action text, p_changes jsonb
) returns jsonb
language sql security invoker set search_path = '' as $$
    select qz_rpc.qz_workspace_commit($1,$2,$3,$4,$5)
$$;

revoke all on function public.qz_workspace_read(), qz_rpc.qz_workspace_read(),
    public.qz_workspace_commit(uuid,uuid,bigint,text,jsonb),
    qz_rpc.qz_workspace_commit(uuid,uuid,bigint,text,jsonb)
    from public, anon, authenticated, service_role;
grant usage on schema qz_rpc to authenticated, service_role;
grant execute on function public.qz_workspace_read(), qz_rpc.qz_workspace_read() to authenticated;
grant execute on function public.qz_workspace_commit(uuid,uuid,bigint,text,jsonb),
    qz_rpc.qz_workspace_commit(uuid,uuid,bigint,text,jsonb) to service_role;
commit;
