-- Requires 003_dialog and the book sharing migration.
-- Apply the same account-status check to web reads and owner commits that
-- dialog, plugin and shared access already use. Previously only those other
-- paths checked deleted_at and banned_until.
begin;

create or replace function qz_private.user_active(u uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
    select exists (
        select from auth.users a where a.id = u
          and a.email_confirmed_at is not null and a.is_anonymous is false
          and a.deleted_at is null
          and (a.banned_until is null or a.banned_until <= statement_timestamp())
    )
$$;

create or replace function qz_private.owner_id() returns uuid
language plpgsql stable set search_path = '' as $$
declare
    u uuid := auth.uid();
begin
    -- An access token may be unexpired after logout. Verify that the session still exists.
    if u is null or not exists (
        select from auth.users a join auth.sessions s on s.user_id = a.id
        where a.id = u and s.id = (auth.jwt()->>'session_id')::uuid
    ) or not qz_private.user_active(u) then
        raise insufficient_privilege using message = '请先确认电子邮件并登录青账。';
    end if;
    return u;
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
          and a.deleted_at is null
          and (a.banned_until is null or a.banned_until <= statement_timestamp())
    ) then
        raise insufficient_privilege using message = '会话已失效，请重新登录。';
    end if;
    return qz_private.apply_workspace(p_owner,p_revision,p_action,p_changes);
end
$$;

revoke all on function qz_private.user_active(uuid)
    from public, anon, authenticated, service_role;

commit;
