-- 远程插件使用独立授权，网页会话只用于用户同意或撤销。
-- qz_rpc 与 qz_private 保持非公开。仅保存授权码、访问令牌和刷新令牌的摘要。
begin;
create table qz_private.plugin_clients (
    client_id text primary key check (client_id collate "C" ~ '^qzp_[a-zA-Z0-9_-]{43}$'),
    redirect_uri text not null check (length(redirect_uri) <= 2048 and redirect_uri collate "C"
       ~ '^https://chatgpt\.com/(connector_platform_oauth_redirect|connector/oauth/[a-zA-Z0-9_-]+)$'),
    registered_at timestamptz not null default clock_timestamp(),
    used_at timestamptz
);
create index on qz_private.plugin_clients(registered_at) where used_at is null;
create table qz_private.plugin_codes (
    code_hash text primary key check (code_hash collate "C" ~ '^[0-9a-f]{64}$'),
    user_id uuid not null references auth.users(id) on delete cascade,
    client_id text not null references qz_private.plugin_clients(client_id),
    resource text not null,
    redirect_uri text not null,
    challenge text not null,
    scope text not null,
    expires_at timestamptz not null default clock_timestamp() + interval '5 minutes',
    consumed_at timestamptz
);
create index on qz_private.plugin_codes(user_id);
create index on qz_private.plugin_codes(client_id);
create index on qz_private.plugin_codes(expires_at);

create table qz_private.plugin_connections (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    client_id text not null,
    resource text not null,
    scope text not null,
    generation bigint not null default 1,
    created_at timestamptz not null default clock_timestamp(),
    expires_at timestamptz not null default clock_timestamp() + interval '720 hours',
    revoked_at timestamptz
);
create index on qz_private.plugin_connections(user_id,created_at);
create index on qz_private.plugin_connections(expires_at);

-- 同一授权只有当前一代令牌有效。旧摘要保留到该授权到期，避免轮换时重复使用。
create table qz_private.plugin_tokens (
    digest text primary key check (digest collate "C" ~ '^[0-9a-f]{64}$'),
    connection_id uuid not null references qz_private.plugin_connections(id) on delete cascade,
    generation bigint not null,
    kind text not null check (kind in ('access','refresh')),
    expires_at timestamptz not null,
    unique (connection_id,generation,kind)
);
alter table qz_private.plugin_clients enable row level security;
alter table qz_private.plugin_codes enable row level security;
alter table qz_private.plugin_connections enable row level security;
alter table qz_private.plugin_tokens enable row level security;
revoke all on qz_private.plugin_clients,qz_private.plugin_codes,qz_private.plugin_connections,qz_private.plugin_tokens
    from public,anon,authenticated,service_role;

create function qz_private.plugin_user_ok(u uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
    select exists (select from auth.users a where a.id = u
        and a.email_confirmed_at is not null and a.is_anonymous is false
        and a.deleted_at is null and (a.banned_until is null or a.banned_until <= statement_timestamp()))
$$;

create function qz_rpc.qz_plugin_consent(p_op text,p_params jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    u uuid := qz_private.owner_id();
    scopes text[];
    invalid constant jsonb := '{"ok":false}'::jsonb;
    fields text[] := array['code_hash','client_id','redirect_uri','challenge','resource','scope'];
begin
    if not qz_private.plugin_user_ok(u) then
        raise insufficient_privilege using message = '账号不可用。';
    end if;
    if p_op = 'list' then
        return jsonb_build_object('email',(select email from auth.users where id = u),'connections',coalesce((
            select jsonb_agg(jsonb_build_object('id',id,'scope',scope,'created_at',created_at,
                'expires_at',expires_at) order by created_at desc)
            from qz_private.plugin_connections
            where user_id = u and revoked_at is null and expires_at > clock_timestamp()
        ),'[]'::jsonb));
    end if;
    if jsonb_typeof(p_params) is distinct from 'object' then return invalid; end if;
    if p_op = 'revoke' then
        update qz_private.plugin_connections set revoked_at = clock_timestamp()
        where user_id = u and id::text = p_params->>'id' and revoked_at is null;
        return jsonb_build_object('ok',found);
    end if;
    if p_op is distinct from 'grant' or not (p_params ?& fields)
       or p_params - fields <> '{}'::jsonb
       or exists (select from jsonb_each(p_params) where jsonb_typeof(value) <> 'string') then
        return invalid;
    end if;
    scopes := string_to_array(p_params->>'scope',' ');
    if (p_params->>'code_hash') collate "C" !~ '^[0-9a-f]{64}$'
       or (p_params->>'challenge') collate "C" !~ '^[a-zA-Z0-9_-]{43}$'
       or (p_params->>'resource') collate "C" !~ '^https://[a-zA-Z0-9.-]+(:[0-9]+)?/mcp$'
       or length(p_params->>'resource') > 2048
       or not ('ledger.read' = any(scopes))
       or not (scopes <@ array['ledger.read','ledger.write','review.write'])
       or cardinality(scopes) <> (select count(distinct s) from unnest(scopes) s) then
        return invalid;
    end if;
    -- 注册后回调地址不可变更。网页提交的地址必须逐字符匹配 DCR 记录。
    update qz_private.plugin_clients set used_at = clock_timestamp()
    where client_id = p_params->>'client_id' and redirect_uri = p_params->>'redirect_uri';
    if not found then return invalid; end if;
    delete from qz_private.plugin_codes where expires_at <= statement_timestamp();
    delete from qz_private.plugin_connections where expires_at <= statement_timestamp();
    insert into qz_private.plugin_codes(code_hash,user_id,client_id,resource,redirect_uri,challenge,scope)
    values (p_params->>'code_hash',u,p_params->>'client_id',p_params->>'resource',
            p_params->>'redirect_uri',p_params->>'challenge',p_params->>'scope')
    on conflict do nothing;
    return jsonb_build_object('ok',found);
end
$$;

create function qz_rpc.qz_plugin_token(p_op text,p_params jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    code qz_private.plugin_codes;
    grant_row qz_private.plugin_connections;
    invalid constant jsonb := '{"ok":false}'::jsonb;
    access_digest text := p_params->>'access_hash';
    refresh_digest text;
    lifetime integer;
    issued timestamptz;
    fields text[] := array['client_id','resource','access_hash','refresh_hash'];
begin
    if jsonb_typeof(p_params) is distinct from 'object' then return invalid; end if;
    if exists (select from jsonb_each(p_params) where jsonb_typeof(value) <> 'string') then
        return invalid;
    end if;
    if p_op = 'register' then
        if not (p_params ?& array['client_id','redirect_uri'])
           or p_params - array['client_id','redirect_uri'] <> '{}'::jsonb then return invalid; end if;
        delete from qz_private.plugin_clients
        where used_at is null and registered_at < statement_timestamp() - interval '720 hours';
        if (select count(*) from qz_private.plugin_clients where used_at is null
            and registered_at > statement_timestamp() - interval '1 minute') >= 60 then
            return invalid;
        end if;
        insert into qz_private.plugin_clients(client_id,redirect_uri)
        values(p_params->>'client_id',p_params->>'redirect_uri') on conflict do nothing;
        return jsonb_build_object('ok',found);
    elsif p_op = 'revoke' then
        update qz_private.plugin_connections c set revoked_at = clock_timestamp()
        from qz_private.plugin_tokens t
        where t.digest = p_params->>'token_hash' and t.connection_id = c.id
          and t.generation = c.generation and c.client_id = p_params->>'client_id'
          and c.revoked_at is null;
        return jsonb_build_object('ok',found);
    elsif p_op = 'exchange' then
        fields := fields || array['code_hash','redirect_uri','challenge'];
        refresh_digest := p_params->>'refresh_hash';
    elsif p_op = 'refresh' then
        fields := fields || array['new_refresh_hash'];
        refresh_digest := p_params->>'new_refresh_hash';
    else
        return invalid;
    end if;
    if not (p_params ?& fields) or p_params - fields <> '{}'::jsonb
       or access_digest collate "C" !~ '^[0-9a-f]{64}$'
       or refresh_digest collate "C" !~ '^[0-9a-f]{64}$'
       or access_digest = refresh_digest then return invalid; end if;

    if p_op = 'exchange' then
        -- 在同一事务内领取授权码、建立连接并创建第一代令牌。
        update qz_private.plugin_codes x set consumed_at = clock_timestamp()
        where x.code_hash = p_params->>'code_hash' and x.consumed_at is null
          and x.client_id = p_params->>'client_id' and x.resource = p_params->>'resource'
          and x.redirect_uri = p_params->>'redirect_uri' and x.challenge = p_params->>'challenge'
          and x.expires_at > clock_timestamp() and qz_private.plugin_user_ok(x.user_id)
        returning x.* into code;
        if not found then return invalid; end if;
        insert into qz_private.plugin_connections(user_id,client_id,resource,scope)
        values (code.user_id,code.client_id,code.resource,code.scope) returning * into grant_row;
    else
        -- 并发刷新只有一次能匹配当前代。刷新不会延长原授权的 30 天期限。
        update qz_private.plugin_connections c set generation = c.generation + 1
        from qz_private.plugin_tokens t
        where t.digest = p_params->>'refresh_hash' and t.kind = 'refresh'
          and t.connection_id = c.id and t.generation = c.generation
          and c.client_id = p_params->>'client_id' and c.resource = p_params->>'resource'
          and c.revoked_at is null and c.expires_at > clock_timestamp()
          and t.expires_at > clock_timestamp() and qz_private.plugin_user_ok(c.user_id)
        returning c.* into grant_row;
        if not found then return invalid; end if;
    end if;
    issued := clock_timestamp();
    lifetime := least(3600, floor(extract(epoch from grant_row.expires_at - issued))::integer);
    if lifetime < 1 then raise check_violation; end if;
    insert into qz_private.plugin_tokens(digest,connection_id,generation,kind,expires_at) values
        (access_digest,grant_row.id,grant_row.generation,'access',issued + make_interval(secs => lifetime)),
        (refresh_digest,grant_row.id,grant_row.generation,'refresh',grant_row.expires_at);
    return jsonb_build_object('ok',true,'scope',grant_row.scope,'expires_in',lifetime);
exception when unique_violation or check_violation then
    -- 回滚整次换取或轮换，旧授权状态不变。
    return invalid;
end
$$;

create function qz_rpc.qz_plugin_read(p_digest text,p_resource text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    grant_row qz_private.plugin_connections;
begin
    select c.* into grant_row from qz_private.plugin_connections c
    join qz_private.plugin_tokens t on t.connection_id = c.id and t.generation = c.generation
    where t.digest = p_digest and t.kind = 'access' and c.resource = p_resource
      and c.revoked_at is null and t.expires_at > statement_timestamp()
      and c.expires_at > statement_timestamp() and qz_private.plugin_user_ok(c.user_id)
      and 'ledger.read' = any(string_to_array(c.scope,' '));
    if not found then raise insufficient_privilege using message = '插件授权无效。'; end if;
    return qz_private.workspace_snapshot(grant_row.user_id,grant_row.id)
        || jsonb_build_object('scope',grant_row.scope);
end
$$;

create function qz_rpc.qz_plugin_commit(
    p_digest text,p_resource text,p_owner uuid,p_session uuid,p_revision bigint,p_action text,p_changes jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    expiry timestamptz;
    required_scope text;
    target text;
    items jsonb;
    result jsonb;
begin
    if p_action = 'manual' then
        required_scope := 'ledger.write';
        target := 'ledger';
    elsif p_action = 'review' then
        required_scope := 'review.write';
        target := 'note';
    else
        raise insufficient_privilege using message = '插件不支持该操作。';
    end if;
    select least(c.expires_at,t.expires_at) into expiry from qz_private.plugin_connections c
    join qz_private.plugin_tokens t on t.connection_id = c.id and t.generation = c.generation
    where c.id = p_session and c.user_id = p_owner and t.digest = p_digest and t.kind = 'access'
      and c.resource = p_resource and c.revoked_at is null and qz_private.plugin_user_ok(c.user_id)
      and array['ledger.read',required_scope] <@ string_to_array(c.scope,' ')
    for share of c;
    if not found or expiry <= clock_timestamp() then
        raise insufficient_privilege using message = '插件授权无效。';
    end if;
    if jsonb_typeof(p_changes) is distinct from 'array' then
        raise insufficient_privilege using message = '插件变更无效。';
    end if;
    -- 服务端 plan 已校验业务规则。数据库另行限定本次只能提交单笔业务及其附带分类。
    select coalesce(jsonb_agg(c order by i),'[]'::jsonb) into items
    from jsonb_array_elements(p_changes) with ordinality as x(c,i) where c->>'kind' = target;
    if exists (select from jsonb_array_elements(p_changes) as x(c)
               where c->>'kind' not in (target,'category') or jsonb_typeof(c->'value') is distinct from 'object')
       or jsonb_array_length(items) not between 1 and (case when p_action = 'manual' then 2 else 1 end) then
        raise insufficient_privilege using message = '插件每次仅能提交一笔。';
    end if;
    -- 双行手动记账只能是退款/回款及其原单，或同笔跨账本转账的两端。
    if jsonb_array_length(items) = 2 and not coalesce((
        (items#>>'{0,value,kind}' in ('退款','报销回款')
         and items#>>'{0,value,original}' = items#>>'{1,key}' and items#>>'{1,value,kind}' = '支出')
        or (items#>>'{0,value,kind}' = '支出' and items#>>'{1,value,kind}' = '收入'
            and items#>>'{0,value,transferId}' = items#>>'{0,key}'
            and items#>>'{1,value,transferId}' = items#>>'{0,key}')
    ),false) then
        raise insufficient_privilege using message = '两项流水缺少单笔业务关联。';
    end if;
    result := qz_private.apply_workspace(p_owner,p_revision,p_action,p_changes);
    if expiry <= clock_timestamp() then
        raise insufficient_privilege using message = '插件授权已过期。';
    end if;
    return result;
end
$$;

create function public.qz_plugin_consent(p_op text,p_params jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select qz_rpc.qz_plugin_consent($1,$2) $$;
create function public.qz_plugin_token(p_op text,p_params jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select qz_rpc.qz_plugin_token($1,$2) $$;
create function public.qz_plugin_read(p_digest text,p_resource text) returns jsonb
language sql security invoker set search_path = '' as $$ select qz_rpc.qz_plugin_read($1,$2) $$;
create function public.qz_plugin_commit(
    p_digest text,p_resource text,p_owner uuid,p_session uuid,p_revision bigint,p_action text,p_changes jsonb
) returns jsonb language sql security invoker set search_path = '' as $$
    select qz_rpc.qz_plugin_commit($1,$2,$3,$4,$5,$6,$7)
$$;

revoke all on function qz_private.plugin_user_ok(uuid),
    qz_rpc.qz_plugin_consent(text,jsonb),public.qz_plugin_consent(text,jsonb),
    qz_rpc.qz_plugin_token(text,jsonb),public.qz_plugin_token(text,jsonb),
    qz_rpc.qz_plugin_read(text,text),public.qz_plugin_read(text,text),
    qz_rpc.qz_plugin_commit(text,text,uuid,uuid,bigint,text,jsonb),
    public.qz_plugin_commit(text,text,uuid,uuid,bigint,text,jsonb)
    from public,anon,authenticated,service_role;
grant execute on function qz_rpc.qz_plugin_consent(text,jsonb),public.qz_plugin_consent(text,jsonb)
    to authenticated;
grant execute on function qz_rpc.qz_plugin_token(text,jsonb),public.qz_plugin_token(text,jsonb),
    qz_rpc.qz_plugin_read(text,text),public.qz_plugin_read(text,text),
    qz_rpc.qz_plugin_commit(text,text,uuid,uuid,bigint,text,jsonb),
    public.qz_plugin_commit(text,text,uuid,uuid,bigint,text,jsonb)
    to service_role;
commit;
