-- 在 002 之上安装。注册及吊销仅限管理员，API 无权修改设备或绑定账户。
-- qz_private 和 qz_rpc 始终留在 Data API 公开模式之外。
begin;

create table qz_private.dialog_devices (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    digest text not null unique check (digest collate "C" ~ '^[0-9a-f]{64}$'),
    created_at timestamptz not null default clock_timestamp(),
    revoked_at timestamptz,
    expires_at timestamptz
);
create index on qz_private.dialog_devices(user_id);
alter table qz_private.dialog_devices enable row level security;
revoke all on qz_private.dialog_devices from public, anon, authenticated, service_role;

-- 共用工作区投影。两个入口在调用前分别核验当前网页会话或已注册设备。
create function qz_private.workspace_snapshot(p_owner uuid, p_identity uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
    select jsonb_build_object(
        'owner', p_owner, 'sessionId', p_identity, 'accountEmail', a.email,
        'revision', coalesce(h.revision, 1), 'touched', h.touched,
        'records', coalesce((
            select jsonb_agg(jsonb_build_array(kind,ref,body) order by kind,ref)
            from qz_private.workspace_records where user_id = p_owner
        ), '[]'::jsonb)
    )
    from auth.users a left join qz_private.workspace_heads h on h.user_id = a.id
    where a.id = p_owner
$$;

-- 将 002 的变更校验、版本锁、历史和写入提取到同一私有函数。它不具备提权能力。
create function qz_private.apply_workspace(
    p_owner uuid, p_revision bigint, p_action text, p_changes jsonb
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
    rev bigint;
    stamp timestamptz;
begin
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

revoke all on function qz_private.workspace_snapshot(uuid,uuid),
    qz_private.apply_workspace(uuid,bigint,text,jsonb)
    from public, anon, authenticated, service_role;

-- 保留网页接口签名、权限和原有会话校验。设备身份不可作为网页登录凭证。
create or replace function qz_rpc.qz_workspace_read() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    u uuid := qz_private.owner_id();
begin
    return qz_private.workspace_snapshot(u, (auth.jwt()->>'session_id')::uuid);
end
$$;

create or replace function qz_rpc.qz_workspace_commit(
    p_owner uuid, p_session uuid, p_revision bigint, p_action text, p_changes jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if not exists (
        select from auth.sessions s join auth.users a on a.id = s.user_id
        where s.id = p_session and s.user_id = p_owner
          and a.email_confirmed_at is not null and a.is_anonymous is false
    ) then
        raise insufficient_privilege using message = '会话已失效，请重新登录。';
    end if;
    return qz_private.apply_workspace(p_owner,p_revision,p_action,p_changes);
end
$$;

-- 对话入口仅供独立服务调用。读操作从设备确定唯一用户，不接收用户指定的账号。
create function qz_rpc.qz_dialog_read(p_digest text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    owner_id uuid;
    device_id uuid;
begin
    select d.user_id, d.id into owner_id, device_id
    from qz_private.dialog_devices d join auth.users a on a.id = d.user_id
    where d.digest = p_digest and d.revoked_at is null
      and (d.expires_at is null or d.expires_at > statement_timestamp())
      and a.email_confirmed_at is not null and a.is_anonymous is false
      and a.deleted_at is null and (a.banned_until is null or a.banned_until <= statement_timestamp());
    if not found then
        raise insufficient_privilege using message = '设备授权无效。';
    end if;
    return qz_private.workspace_snapshot(owner_id,device_id);
end
$$;

create function qz_rpc.qz_dialog_commit(
    p_digest text, p_owner uuid, p_session uuid, p_revision bigint, p_action text, p_changes jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    expiry timestamptz;
    result jsonb;
begin
    -- FOR SHARE 与更新 revoked_at 的操作互斥，直至事务结束。
    select d.expires_at into expiry
    from qz_private.dialog_devices d join auth.users a on a.id = d.user_id
    where d.digest = p_digest and d.id = p_session and d.user_id = p_owner and d.revoked_at is null
      and a.email_confirmed_at is not null and a.is_anonymous is false
      and a.deleted_at is null and (a.banned_until is null or a.banned_until <= statement_timestamp())
    for share of d;
    if not found or expiry <= clock_timestamp() then
        raise insufficient_privilege using message = '设备授权无效。';
    end if;
    result := qz_private.apply_workspace(p_owner,p_revision,p_action,p_changes);
    -- 等待同一本账的版本锁时如果设备过期，本次变更须整体回滚。
    if expiry <= clock_timestamp() then
        raise insufficient_privilege using message = '设备授权无效。';
    end if;
    return result;
end
$$;

create function public.qz_dialog_read(p_digest text) returns jsonb
language sql stable security invoker set search_path = '' as $$
    select qz_rpc.qz_dialog_read($1)
$$;
create function public.qz_dialog_commit(
    p_digest text, p_owner uuid, p_session uuid, p_revision bigint, p_action text, p_changes jsonb
) returns jsonb
language sql security invoker set search_path = '' as $$
    select qz_rpc.qz_dialog_commit($1,$2,$3,$4,$5,$6)
$$;

revoke all on function public.qz_dialog_read(text), qz_rpc.qz_dialog_read(text),
    public.qz_dialog_commit(text,uuid,uuid,bigint,text,jsonb),
    qz_rpc.qz_dialog_commit(text,uuid,uuid,bigint,text,jsonb)
    from public, anon, authenticated, service_role;
grant execute on function public.qz_dialog_read(text), qz_rpc.qz_dialog_read(text),
    public.qz_dialog_commit(text,uuid,uuid,bigint,text,jsonb),
    qz_rpc.qz_dialog_commit(text,uuid,uuid,bigint,text,jsonb) to service_role;
commit;
