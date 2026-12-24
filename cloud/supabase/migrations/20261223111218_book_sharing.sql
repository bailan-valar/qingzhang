-- Requires 003. 004 (OAuth) is independent. No rewrite of legacy books or grants.
begin;
create table qz_private.books (
    user_id uuid not null references qz_private.workspace_heads(user_id) on delete cascade,
    id uuid not null default gen_random_uuid(),
    name text not null check (length(name) between 1 and 24),
    purpose text not null check (purpose in ('个人日常支出','家庭共同开支')),
    created_at timestamptz not null default clock_timestamp(),
    primary key (user_id,id), unique(user_id,name)
);
-- A grant has its own unpredictable ID. Revoking and re-granting never revives an old URL or draft.
create table qz_private.book_members (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references qz_private.workspace_heads(user_id) on delete cascade,
    book_id text not null,
    member_id uuid not null references auth.users(id) on delete cascade,
    alias text not null check (length(alias) between 1 and 32),
    access text not null check (access in ('viewer','editor')),
    check (user_id <> member_id),
    unique (user_id,book_id,member_id)
);
create index on qz_private.book_members(member_id);
alter table qz_private.books enable row level security;
alter table qz_private.book_members enable row level security;
revoke all on qz_private.books, qz_private.book_members from public,anon,authenticated,service_role;
alter table qz_private.workspace_history add column actor_id uuid;

-- Account codes identify a recipient, never authenticate them. Do not publish auth.users.id.
create function qz_private.member_code(u uuid) returns uuid
language sql immutable strict security invoker set search_path = '' as $$
    select left(encode(sha256(convert_to('qingzhang:member:' || u::text,'UTF8')),'hex'),32)::uuid
$$;
create function qz_private.book_list(u uuid)
returns table (id text,name text,purpose text,created_at timestamptz)
language sql stable security invoker set search_path = '' as $$
    select 'personal','个人支出','个人日常支出','-infinity'::timestamptz
    union all select 'family','家庭共同开支','家庭共同开支','epoch'::timestamptz
    union all select b.id::text,b.name,b.purpose,b.created_at from qz_private.books b where b.user_id=u
$$;
alter function qz_private.workspace_snapshot(uuid,uuid) rename to workspace_records_snapshot;
create function qz_private.workspace_snapshot(p_owner uuid,p_identity uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
    select qz_private.workspace_records_snapshot(p_owner,p_identity) || jsonb_build_object(
        'memberCode', qz_private.member_code(p_owner),
        'books', (select jsonb_agg(jsonb_build_object(
            'id',b.id,'name',b.name,'purpose',b.purpose,'role','owner',
            'members',coalesce((select jsonb_agg(jsonb_build_object(
                'code',qz_private.member_code(m.member_id),'alias',m.alias,'role',m.access) order by m.alias,m.id)
                from qz_private.book_members m where m.user_id=p_owner and m.book_id=b.id),'[]'::jsonb)
        ) order by b.created_at,b.id) from qz_private.book_list(p_owner) b),
        'sharedBooks',coalesce((select jsonb_agg(jsonb_build_object(
            'id',m.id,'name',b.name,'purpose',b.purpose,'role',m.access,
            'ownerCode',qz_private.member_code(m.user_id)) order by b.name,m.id)
            from qz_private.book_members m join lateral qz_private.book_list(m.user_id) b on b.id=m.book_id
            join auth.users a on a.id=m.user_id and a.deleted_at is null
            where m.member_id=p_owner),'[]'::jsonb))
$$;

-- Only rewrite live references during an explicit rename. Archives and prior versions retain old names.
create function qz_private.book_references(u uuid,old_name text,new_name text) returns jsonb
language sql stable security invoker set search_path = '' as $$
    select coalesce(jsonb_agg(jsonb_build_object('kind',kind,'key',ref,'value',
        case when kind='note' then jsonb_set(body,'{edit,book}',to_jsonb(new_name))
        else body || (select jsonb_object_agg(k,new_name) from unnest(array['book','fromBook','toBook']) k
                       where body->>k=old_name) end)),'[]'::jsonb)
    from qz_private.workspace_records where user_id=u and (
        (kind in ('ledger','pref') and old_name in (body->>'book',body->>'fromBook',body->>'toBook'))
        or (kind='note' and body#>>'{edit,book}'=old_name))
$$;

create function qz_private.manage_book(u uuid,rev bigint,req jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
    op text:=req->>'op';
    bid text:=req->>'id';
    label text:=req->>'name';
    b record;
    member uuid;
    before_value jsonb;
    after_value jsonb;
    changes jsonb:='[]';
    event_key text;
    stamp timestamptz;
    result jsonb;
begin
    if rev=1 then insert into qz_private.workspace_heads(user_id) values(u) on conflict do nothing; end if;
    perform from qz_private.workspace_heads where user_id=u and revision=rev for update;
    if not found then return '{"conflict":true}'; end if;
    if op='create' then
        insert into qz_private.books(user_id,name,purpose) values(u,label,req->>'purpose')
          returning id::text into bid;
        after_value:=jsonb_build_object('name',label,'purpose',req->>'purpose');
    else
        select * into b from qz_private.book_list(u) where id=bid;
        if not found then return '{"invalid":"账本不存在，请刷新。"}'; end if;
        if op in ('rename','delete') then
            if bid in ('personal','family') then return '{"invalid":"内置账本不能改名或删除。"}'; end if;
            before_value:=jsonb_build_object('name',b.name,'purpose',b.purpose);
            changes:=qz_private.book_references(u,b.name,coalesce(label,b.name));
            if op='delete' then
                if changes<>'[]'::jsonb or exists(select from qz_private.book_members where user_id=u and book_id=bid) then
                    return '{"invalid":"账本仍有关联流水、账户、核对意见或成员，不能删除。"}';
                end if;
                delete from qz_private.books where user_id=u and id=bid::uuid;
            else
                update qz_private.books set name=label where user_id=u and id=bid::uuid;
                after_value:=jsonb_build_object('name',label,'purpose',b.purpose);
            end if;
        elsif op in ('grant','revoke') then
            if op='grant' then
                select a.id into member from auth.users a
                where qz_private.member_code(a.id)=(req->>'code')::uuid and a.id<>u
                  and a.email_confirmed_at is not null and a.is_anonymous is false
                  and a.deleted_at is null and (a.banned_until is null or a.banned_until<=clock_timestamp());
                if not found then return '{"invalid":"未找到可授权的其他青账账号，请核对成员码。"}'; end if;
            else
                select member_id into member from qz_private.book_members
                where user_id=u and book_id=bid and qz_private.member_code(member_id)=(req->>'code')::uuid;
                if not found then return '{"invalid":"该成员已移除，请刷新。"}'; end if;
            end if;
            select to_jsonb(m) into before_value from qz_private.book_members m
            where user_id=u and book_id=bid and member_id=member;
            if op='grant' then
                insert into qz_private.book_members as m(user_id,book_id,member_id,alias,access)
                values(u,bid,member,req->>'alias',req->>'role')
                on conflict(user_id,book_id,member_id) do update set alias=excluded.alias,access=excluded.access
                returning to_jsonb(m) into after_value;
            else
                delete from qz_private.book_members where user_id=u and book_id=bid and member_id=member;
            end if;
        else
            return '{"invalid":"未知账本管理操作。"}';
        end if;
    end if;
    if changes='[]'::jsonb then
        update qz_private.workspace_heads set revision=revision+1,touched=clock_timestamp()
        where user_id=u returning touched into stamp;
    else
        result:=qz_private.apply_workspace(u,rev,'book',changes);
        if result->>'ok' is distinct from 'true' then raise exception 'QZ_RENAME_CONFLICT'; end if;
        select touched into stamp from qz_private.workspace_heads where user_id=u;
    end if;
    event_key:=case when member is null then bid else bid||'/'||member::text end;
    insert into qz_private.workspace_history(user_id,revision,kind,ref,prior,next,event,updated,actor_id)
    values(u,rev+1,case when member is null then 'book' else 'member' end,event_key,before_value,after_value,op,stamp,u);
    return jsonb_build_object('ok',true,'revision',rev+1,'id',bid);
end
$$;

-- The only implicit postings are historical expenses. Refunds use the original's book.
create function qz_private.posted_book(r jsonb) returns text
language sql immutable strict security invoker set search_path = '' as $$
    select case
        when r->>'kind'='收入' then nullif(r->>'book','')
        when r->>'kind'='支出' and r->>'purpose' in ('个人日常支出','家庭共同开支','fucking money')
        then coalesce(nullif(r->>'book',''),case when r->>'purpose'='家庭共同开支' then '家庭共同开支' else '个人支出' end)
    end
$$;
-- Internal Edge input only. Seed fields reconstruct legacy category IDs without including
-- other transactions, balances, attribution, account metadata, import rows or review notes.
create function qz_private.shared_records(u uuid,label text) returns jsonb
language sql stable security invoker set search_path = '' as $$
    select jsonb_build_object('revision',h.revision,'touched',h.touched,'records',coalesce((
        select jsonb_agg(jsonb_build_array(r.kind,r.ref,
            case when r.kind='pref' then jsonb_build_object('name',r.body->>'name','book',label)
                 else r.body end) order by r.kind,r.ref)
        from qz_private.workspace_records r
        left join qz_private.workspace_records src on r.kind='ledger' and r.body->>'kind'='退款'
          and src.user_id=u and src.kind='ledger' and src.ref=r.body->>'original'
        where r.user_id=u and (r.kind='category' or (r.kind='pref' and r.body->>'book'=label)
          or (r.kind='ledger' and qz_private.posted_book(coalesce(src.body,r.body))=label))
    ),'[]'::jsonb),'categorySeeds',coalesce((
        select jsonb_agg(jsonb_build_object('kind',body->>'kind','category',body->>'category',
            'sub',body->>'sub','purpose',body->>'purpose','categoryId',body->>'categoryId'))
        from qz_private.workspace_records where user_id=u and kind='ledger' and body->>'kind' in ('收入','支出')
          and qz_private.posted_book(body) is distinct from label
    ),'[]'::jsonb)) from qz_private.workspace_heads h where h.user_id=u
$$;

-- Members may add a single posting. A refund also changes precisely its original's net amount.
create function qz_private.member_post(u uuid,actor uuid,label text,rev bigint,changes jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
    r jsonb:=changes->0->'value';
    source_row jsonb;
    result jsonb;
begin
    if jsonb_typeof(changes) is distinct from 'array' or jsonb_array_length(changes) not in (1,2)
        or exists(select from jsonb_array_elements(changes) c where c->>'kind' is distinct from 'ledger'
            or c->>'key' is distinct from c#>>'{value,id}')
        or exists(select from qz_private.workspace_records where user_id=u and kind='ledger' and ref=r->>'id')
        or r->>'source' is distinct from '手动记账' or r->>'book' is distinct from label
        or r ? 'transferMode' or coalesce(r->>'toAccount','')<>''
        or not exists(select from qz_private.workspace_records where user_id=u and kind='pref'
            and body->>'name'=r->>'account' and body->>'book'=label)
    then return '{"denied":true}'; end if;
    if r->>'kind'='退款' then
        select body into source_row from qz_private.workspace_records
        where user_id=u and kind='ledger' and ref=r->>'original';
        if not found or source_row->>'kind'<>'支出' or source_row ? 'transferId'
            or qz_private.posted_book(source_row) is distinct from label
            or (r->>'amount')::bigint not between 1 and (source_row->>'net')::bigint
            or changes->1->'value' is distinct from jsonb_set(source_row,'{net}',
                to_jsonb((source_row->>'net')::bigint-(r->>'amount')::bigint))
        then return '{"denied":true}'; end if;
    elsif jsonb_array_length(changes)<>1 or qz_private.posted_book(r) is distinct from label then
        return '{"denied":true}';
    end if;
    result:=qz_private.apply_workspace(u,rev,'manual',changes);
    if result->>'ok'='true' then
        update qz_private.workspace_history set actor_id=actor where user_id=u and revision=rev+1;
    end if;
    return result;
end
$$;

-- Service-only RPC. p_owner is always the authenticated actor. The target workspace is resolved
-- from their live membership. A client cannot supply another user's ID as a write destination.
create function qz_rpc.qz_book_access(p_owner uuid,p_session uuid,p_digest text,p_share uuid,
    p_revision bigint,p_op text,p_body jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    target uuid;
    grant_row record;
    result jsonb;
    expiry timestamptz;
begin
    if not exists(select from auth.users where id=p_owner and email_confirmed_at is not null
        and is_anonymous is false and deleted_at is null and (banned_until is null or banned_until<=clock_timestamp()))
    then raise insufficient_privilege; end if;
    if p_digest is null then
        perform from auth.sessions where id=p_session and user_id=p_owner for share;
        if not found then raise insufficient_privilege; end if;
    else
        select expires_at into expiry from qz_private.dialog_devices
        where id=p_session and user_id=p_owner and digest=p_digest and revoked_at is null for share;
        if not found or expiry<=clock_timestamp() then raise insufficient_privilege; end if;
    end if;
    if p_op='manage' and p_share is null then
        result:=qz_private.manage_book(p_owner,p_revision,p_body);
    elsif p_share is not null and p_op in ('read','post') then
        select user_id into target from qz_private.book_members where id=p_share and member_id=p_owner;
        if not found then return '{"denied":true}'; end if;
        -- Serialize grants, revocations, renames and posts on the same head, in the same lock order.
        if p_op='post' then
            perform from qz_private.workspace_heads where user_id=target for update;
        else
            perform from qz_private.workspace_heads where user_id=target for share;
        end if;
        select b.name,b.purpose,m.access into grant_row from qz_private.book_members m
            join lateral qz_private.book_list(m.user_id) b on b.id=m.book_id
            join auth.users a on a.id=m.user_id and a.deleted_at is null
            where m.id=p_share and m.member_id=p_owner and m.user_id=target;
        if not found then return '{"denied":true}'; end if;
        if p_op='read' then
            result:=qz_private.shared_records(target,grant_row.name) || jsonb_build_object('shareId',p_share,
                'book',jsonb_build_object('id',p_share,'name',grant_row.name,'purpose',grant_row.purpose,
                    'role',grant_row.access,'ownerCode',qz_private.member_code(target)));
        elsif grant_row.access<>'editor' then
            return '{"denied":true}';
        elsif p_revision is distinct from (select revision from qz_private.workspace_heads where user_id=target) then
            return '{"conflict":true}';
        else
            result:=qz_private.member_post(target,p_owner,grant_row.name,p_revision,p_body);
        end if;
    else
        return '{"denied":true}';
    end if;
    if expiry<=clock_timestamp() then raise insufficient_privilege; end if;
    return result;
end
$$;
create function public.qz_book_access(p_owner uuid,p_session uuid,p_digest text,p_share uuid,
    p_revision bigint,p_op text,p_body jsonb) returns jsonb
language sql security invoker set search_path = '' as $$
    select qz_rpc.qz_book_access($1,$2,$3,$4,$5,$6,$7)
$$;
revoke all on function qz_private.member_code(uuid), qz_private.book_list(uuid),
    qz_private.workspace_snapshot(uuid,uuid), qz_private.book_references(uuid,text,text),
    qz_private.manage_book(uuid,bigint,jsonb), qz_private.posted_book(jsonb),
    qz_private.shared_records(uuid,text), qz_private.member_post(uuid,uuid,text,bigint,jsonb),
    qz_rpc.qz_book_access(uuid,uuid,text,uuid,bigint,text,jsonb),
    public.qz_book_access(uuid,uuid,text,uuid,bigint,text,jsonb)
    from public,anon,authenticated,service_role;
grant execute on function qz_rpc.qz_book_access(uuid,uuid,text,uuid,bigint,text,jsonb),
    public.qz_book_access(uuid,uuid,text,uuid,bigint,text,jsonb) to service_role;
commit;
