-- Isolated PostgreSQL only. The web path must reject banned and soft-deleted accounts.
begin;
insert into auth.users(id,email,email_confirmed_at,is_anonymous) values
    ('00000000-0000-4000-8000-000000000008','banned@example.invalid',now(),false),
    ('00000000-0000-4000-8000-000000000009','deleted@example.invalid',now(),false);
insert into auth.sessions(id,user_id) select id,id from auth.users
    where id in ('00000000-0000-4000-8000-000000000008','00000000-0000-4000-8000-000000000009');
update auth.users set banned_until = now() + interval '1 hour'
    where id = '00000000-0000-4000-8000-000000000008';
update auth.users set deleted_at = now()
    where id = '00000000-0000-4000-8000-000000000009';

set local role authenticated;
do $$
declare
    u uuid;
begin
    foreach u in array array['00000000-0000-4000-8000-000000000008'::uuid,
                             '00000000-0000-4000-8000-000000000009'::uuid] loop
        perform set_config('request.jwt.claim.sub',u::text,true);
        begin
            perform public.qz_workspace_read();
            raise exception '封禁或软删账号仍可读取网页账本';
        exception when insufficient_privilege then null;
        end;
    end loop;
end
$$;
reset role;

set local role service_role;
do $$
declare
    u uuid;
    change jsonb := '[{"kind":"pref","key":"现金","value":{"name":"现金"}}]';
begin
    foreach u in array array['00000000-0000-4000-8000-000000000008'::uuid,
                             '00000000-0000-4000-8000-000000000009'::uuid] loop
        begin
            perform public.qz_workspace_commit(u,u,1,'account',change);
            raise exception '封禁或软删账号仍可提交网页变更';
        exception when insufficient_privilege then null;
        end;
    end loop;
end
$$;
reset role;
rollback;
