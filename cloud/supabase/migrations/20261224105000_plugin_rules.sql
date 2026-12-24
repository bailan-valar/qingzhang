-- Requires 004_plugin.sql and 20261224103000_import_rules.sql. Lets the
-- ChatGPT plugin read and manage private import rules through its own
-- rule.write OAuth scope. Rule writes never post ledger entries.

begin;

create or replace function qz_rpc.qz_plugin_consent(p_op text,p_params jsonb) returns jsonb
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
       or not (scopes <@ array['ledger.read','ledger.write','review.write','rule.write'])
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

create or replace function qz_rpc.qz_plugin_commit(
    p_digest text,p_resource text,p_owner uuid,p_session uuid,p_revision bigint,p_action text,p_changes jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    expiry timestamptz;
    required_scope text;
    target text;
    allowed text[];
    max_items integer;
    items jsonb;
    result jsonb;
begin
    if p_action = 'manual' then
        required_scope := 'ledger.write';
        target := 'ledger';
        allowed := array['ledger','category'];
        max_items := 2;
    elsif p_action = 'review' then
        required_scope := 'review.write';
        target := 'note';
        allowed := array['note'];
        max_items := 1;
    elsif p_action = 'rule' then
        required_scope := 'rule.write';
        target := 'rule';
        allowed := array['rule'];
        max_items := 1;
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
               where c->>'kind' is null or not (c->>'kind' = any(allowed))
                  or (jsonb_typeof(c->'value') is distinct from 'object'
                      and not (p_action = 'rule' and jsonb_typeof(c->'value') = 'null')))
       or jsonb_array_length(items) not between 1 and max_items then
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

commit;
