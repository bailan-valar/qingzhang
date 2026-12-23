-- 首次安装到独立 Supabase 项目。qz_private 和 qz_rpc 均不加入 Data API 的 exposed schemas。
-- 每位已确认邮箱的用户独享账本。删除 Auth 用户会连同名下数据一起删除。
begin;
create schema qz_private;
revoke all on schema qz_private from public, anon, authenticated;
create schema qz_rpc;
revoke all on schema qz_rpc from public, anon, authenticated;

-- 首次预览时自动创建，仅用于并发写入控制。
create table qz_private.book_versions (
    user_id uuid primary key references auth.users(id) on delete cascade,
    revision bigint not null default 0
);

create table qz_private.entries (
    user_id uuid not null references auth.users(id) on delete cascade,
    id uuid not null,
    day date not null,
    clock text not null,
    kind text not null check (kind in ('支出','收入','转账','还款','退款','报销回款')),
    cents bigint not null check (cents > 0),
    category text not null,
    sub text not null,
    purpose text not null,
    account text not null check (account <> ''),
    to_account text not null,
    party text not null,
    memo text not null,
    project text not null,
    original uuid,
    created_at timestamptz not null,
    primary key (user_id, id),
    foreign key (user_id, original) references qz_private.entries(user_id, id),
    check ((kind in ('退款','报销回款')) = (original is not null)),
    check ((kind in ('转账','还款')) = (to_account <> '') and account <> to_account),
    check (case when kind = '支出'
           then purpose in ('个人日常支出','家庭共同开支','公司代报销','fucking money')
           else purpose = '' end)
);
create index on qz_private.entries (user_id, cents, day);
create index on qz_private.entries (user_id, original) where original is not null;

create table qz_private.previews (
    user_id uuid not null references auth.users(id) on delete cascade,
    ticket uuid not null default gen_random_uuid(),
    revision bigint not null,
    item jsonb not null,
    blocked boolean not null,
    expires_at timestamptz not null default (clock_timestamp() + interval '5 minutes'),
    primary key (user_id, ticket)
);
create index on qz_private.previews (user_id, expires_at);

-- 数据表对客户端一律拒绝访问。只有下方三个 RPC 可代表登录用户操作。
alter table qz_private.book_versions enable row level security;
alter table qz_private.entries enable row level security;
alter table qz_private.previews enable row level security;
revoke all on all tables in schema qz_private from public, anon, authenticated;

create function qz_private.owner_id() returns uuid
language plpgsql stable set search_path = '' as $$
declare
    u uuid := auth.uid();
begin
    -- An access token may be unexpired after logout. Verify that the session still exists.
    if u is null or not exists (
        select from auth.users a join auth.sessions s on s.user_id = a.id
        where a.id = u and a.email_confirmed_at is not null and a.is_anonymous is false
          and s.id = (auth.jwt()->>'session_id')::uuid
    ) then
        raise insufficient_privilege using message = '请先确认电子邮件并登录青账。';
    end if;
    return u;
end
$$;

create function qz_private.account_name(v text) returns text
language plpgsql immutable set search_path = '' as $$
begin
    if v is null or v in ('','—','-','/','?','？','未知','不详','未说明','未说明账户','待定','待确认',
            '待核实','待补充','待补充账户','待核对','微信','微信支付','支付宝','支付宝支付','银联','云闪付')
            or regexp_replace(v, '[[:space:]-]', '', 'g') ~ '[0-9０-９]{11,}' then
        raise exception '请填写实际资金账户，银行卡只填名称和尾号。';
    end if;
    return regexp_replace(v, '[（(]([0-9]{4})[）)]$', E'(\\1)');
end
$$;

-- 预览和提交均执行相同的校验，原单、金额上限和账户不能由前端决定。
create function qz_private.parse_entry(u uuid, item jsonb) returns qz_private.entries
language plpgsql set search_path = '' as $$
declare
    e qz_private.entries;
    orig qz_private.entries;
    allowed text[] := array['日期','时间','类型','金额','备注'];
    used numeric;
begin
    if jsonb_typeof(item) is distinct from 'object' then
        raise exception '请提供一条记账明细。';
    end if;
    if exists (select from jsonb_each(item) where jsonb_typeof(value) <> 'string')
       or exists (select from jsonb_each_text(item) where length(value) > 300
                  or value ~ '[[:cntrl:]|<>]|!\[') then
        raise exception '各字段须为不超过 300 字的单行纯文本。';
    end if;
    select jsonb_object_agg(key, btrim(value, ' 　')) into item from jsonb_each_text(item);
    e.user_id := u;
    e.kind := item->>'类型';
    e.memo := item->>'备注';
    if coalesce(e.memo, '') in ('','—') then
        raise exception '请填写事项说明。';
    end if;
    if coalesce(item->>'日期','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception '日期格式应为 YYYY-MM-DD。';
    end if;
    begin
        e.day := (item->>'日期')::date;
    exception when invalid_datetime_format or datetime_field_overflow then
        raise exception '日期无效。';
    end;
    if e.day > (now() at time zone 'Asia/Shanghai')::date then
        raise exception '交易日期不能晚于今天。';
    end if;
    e.clock := coalesce(item->>'时间','');
    if e.clock <> '' and e.clock !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
        raise exception '时间格式应为 HH:mm。';
    end if;
    if coalesce(item->>'金额','') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$' then
        raise exception '请填写有效的人民币金额，最多两位小数。';
    end if;
    e.cents := (item->>'金额')::numeric * 100;
    if e.cents <= 0 then
        raise exception '金额必须大于零。';
    end if;
    e.purpose := coalesce(item->>'支出用途','');
    e.category := coalesce(item->>'一级分类','');
    e.sub := coalesce(item->>'二级分类','');
    e.project := coalesce(item->>'项目','');
    e.party := coalesce(item->>'商户','');
    e.to_account := '';
    if e.kind in ('转账','还款') then
        allowed := allowed || array['转出账户','转入账户'];
        e.account := qz_private.account_name(item->>'转出账户');
        e.to_account := qz_private.account_name(item->>'转入账户');
        if e.account = e.to_account then
            raise exception '转入、转出账户不能相同。';
        end if;
    elsif e.kind in ('支出','收入') then
        allowed := allowed || array['账户','一级分类','二级分类','商户','项目'];
        e.account := qz_private.account_name(item->>'账户');
        if e.kind = '支出' then
            allowed := allowed || array['支出用途'];
            if e.purpose not in ('个人日常支出','家庭共同开支','公司代报销','fucking money') then
                raise exception '请选择支出用途。';
            end if;
            if e.category not in ('吃','出行','住','日用购物','健康','娱乐文化','人情往来','工作','金融费用','其他') then
                raise exception '请检查支出分类。';
            end if;
        elsif e.category not in ('工资','奖金','投资收益','其他收入') then
            raise exception '请检查收入分类。';
        end if;
    elsif e.kind in ('退款','报销回款') then
        allowed := allowed || array['账户','原单'];
        e.account := qz_private.account_name(item->>'账户');
        begin
            e.original := (item->>'原单')::uuid;
        exception when invalid_text_representation then
            raise exception '请从原支出登记退款或报销回款。';
        end;
        select * into orig from qz_private.entries where user_id = u and id = e.original and kind = '支出';
        if not found or e.day < orig.day then
            raise exception '请核对原支出及到账日期。';
        end if;
        if e.kind = '报销回款' and orig.purpose <> '公司代报销' then
            raise exception '报销回款只能关联公司代报销支出。';
        end if;
        select coalesce(sum(cents),0) into used from qz_private.entries where user_id = u and original = e.original;
        if used + e.cents > orig.cents then
            raise exception '退款及报销回款合计超过原支出。';
        end if;
    else
        raise exception '不支持此交易类型。';
    end if;
    if item - allowed <> '{}'::jsonb then
        raise exception '存在未知或不适用于该类型的字段。';
    end if;
    return e;
end
$$;

-- 同额、相邻日内查重。转账与还款核对两端，退款和回款核对原单。
create function qz_private.duplicate(e qz_private.entries) returns text
language sql stable set search_path = '' as $$
    select format('发现 %s 笔相近流水。请核对 %s 的 %s 元%s「%s」。',
                  count(*) over (), to_char(r.day, 'YYYY-MM-DD'), round(r.cents / 100.00,2), r.kind, left(r.memo, 40))
    from qz_private.entries r
    where r.user_id = e.user_id and r.cents = e.cents and r.day between e.day - 1 and e.day + 1
      and case
        when e.kind in ('转账','还款') then
            r.kind in ('转账','还款') and r.account = e.account and r.to_account = e.to_account
        when e.kind in ('退款','报销回款') then r.kind = e.kind and r.original = e.original
        else r.kind = e.kind and (
             strpos(r.memo,e.memo) > 0 or strpos(e.memo,r.memo) > 0
             or (e.party <> '' and r.party = e.party)
             or (r.day = e.day and (r.category = e.category or (e.clock <> '' and r.clock = e.clock))))
      end
    order by r.day desc, r.created_at desc limit 1
$$;

create function qz_rpc.qz_preview(payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    u uuid := qz_private.owner_id();
    e qz_private.entries;
    rev bigint;
    conflict text;
    token uuid;
    confirmed boolean := payload->'confirmDuplicate' = 'true'::jsonb;
begin
    if jsonb_typeof(payload) is distinct from 'object' or payload->>'action' is distinct from 'manual'
       or payload - array['action','entry','confirmDuplicate'] <> '{}'::jsonb
       or (payload ? 'confirmDuplicate' and jsonb_typeof(payload->'confirmDuplicate') <> 'boolean') then
        raise exception '仅支持单笔手动记账。';
    end if;
    insert into qz_private.book_versions(user_id) values (u) on conflict do nothing;
    select revision into strict rev from qz_private.book_versions where user_id = u for update;
    delete from qz_private.previews where user_id = u and expires_at <= clock_timestamp();
    e := qz_private.parse_entry(u, payload->'entry');
    conflict := qz_private.duplicate(e);
    if confirmed then
        delete from qz_private.previews
        where user_id = u and revision = rev and blocked and item = payload->'entry';
        if not found then
            raise exception '查重结果已失效，请重新预览。';
        end if;
        conflict := null;
    end if;
    insert into qz_private.previews(user_id, revision, item, blocked)
    values (u, rev, payload->'entry', conflict is not null) returning ticket into token;
    return jsonb_build_object('ticket', token, 'result',
        jsonb_strip_nulls(jsonb_build_object('duplicate', conflict, 'source', '手动记账')));
end
$$;

-- 同一用户串行提交，版本变更后旧预览须重新查重。票据同时用作流水 ID，
-- 网络中断重试只会得到已提交的原流水，不会再记一笔。
create function qz_rpc.qz_commit(ticket uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    u uuid := qz_private.owner_id();
    rev bigint;
    pending qz_private.previews;
    e qz_private.entries;
begin
    select revision into rev from qz_private.book_versions where user_id = u for update;
    if not exists (select from qz_private.entries where user_id = u and id = $1) then
        select * into pending from qz_private.previews p where p.user_id = u and p.ticket = $1;
        if not found or pending.revision <> rev or pending.expires_at <= clock_timestamp() then
            raise exception '账本已变化或预览已过期，请重新预览。';
        end if;
        if pending.blocked then
            raise exception '疑似重复，请先确认是否为另一笔。';
        end if;
        e := qz_private.parse_entry(u, pending.item);
        e.id := ticket;
        e.created_at := clock_timestamp();
        insert into qz_private.entries select e.*;
        update qz_private.book_versions set revision = revision + 1 where user_id = u;
        delete from qz_private.previews where user_id = u;
    end if;
    return jsonb_build_object('saved', true, 'id', ticket);
end
$$;

create function qz_rpc.qz_data() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    u uuid := qz_private.owner_id();
    rows_json jsonb;
begin
    with credits as (
        select original, sum(cents) filter (where kind = '退款') as refunded, sum(cents) as repaid
        from qz_private.entries where user_id = u and original is not null group by original
    )
    select jsonb_agg(jsonb_build_object(
        'id', r.id, 'date', to_char(r.day,'YYYY-MM-DD'), 'time', r.clock, 'kind', r.kind,
        'amount', r.cents, 'net', case when r.kind in ('收入','支出') then r.cents - coalesce(c.refunded,0) else 0 end,
        'outstanding', case when r.purpose = '公司代报销' then r.cents - coalesce(c.repaid,0) else 0 end,
        'category', r.category, 'sub', r.sub, 'purpose', coalesce(orig.purpose, r.purpose), 'account', r.account,
        'toAccount', r.to_account, 'party', r.party, 'memo', r.memo, 'project', r.project,
        'source', '手动记账', 'original', coalesce(r.original::text,'')
    ) order by r.day desc, r.clock desc, r.created_at desc)
    into rows_json
    from qz_private.entries r
    left join credits c on c.original = r.id
    left join qz_private.entries orig on orig.user_id = r.user_id and orig.id = r.original
    where r.user_id = u;
    return jsonb_build_object('accountEmail',(select email from auth.users where id = u),
        'ledger',coalesce(rows_json,'[]'::jsonb),
        'accountBases','[]'::jsonb, 'accountPrefs','[]'::jsonb, 'imports','[]'::jsonb, 'batches','[]'::jsonb,
        'review','{"version":"cloud","notes":{},"warning":""}'::jsonb, 'warnings','[]'::jsonb);
end
$$;

-- 仅暴露按调用人权限执行的入口。授权、会话和归属校验始终留在内层函数。
create function public.qz_data() returns jsonb
language sql stable security invoker set search_path = '' as $$
    select qz_rpc.qz_data()
$$;
create function public.qz_preview(payload jsonb) returns jsonb
language sql security invoker set search_path = '' as $$
    select qz_rpc.qz_preview($1)
$$;
create function public.qz_commit(ticket uuid) returns jsonb
language sql security invoker set search_path = '' as $$
    select qz_rpc.qz_commit($1)
$$;

revoke all on all functions in schema qz_private from public, anon, authenticated;
revoke all on all functions in schema qz_rpc from public, anon, authenticated;
grant usage on schema qz_rpc to authenticated;
grant execute on function qz_rpc.qz_data(), qz_rpc.qz_preview(jsonb), qz_rpc.qz_commit(uuid)
    to authenticated;
revoke all on function public.qz_data(), public.qz_preview(jsonb), public.qz_commit(uuid)
    from public, anon, authenticated;
grant execute on function public.qz_data(), public.qz_preview(jsonb), public.qz_commit(uuid)
    to authenticated;
commit;
