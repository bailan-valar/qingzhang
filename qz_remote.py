"""青账 Supabase 对话入口。旧站客户端仅供显式调用的历史迁移工具使用。"""
from tools import _bootstrap  # noqa: F401
import argparse
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import hashlib
import hmac
import json
from pathlib import Path
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request

SITE = 'https://qingzhang-ledger-n6b2.tintedswan128.chatgpt.site'
PROJECT = 'appgprj_6b2b6c17dd748191a4e69209bdeda165'
BOOKS = {'个人支出': '个人日常支出', '家庭共同开支': '家庭共同开支'}
LEGACY_FUN = 'fucking money'
PURPOSE_BOOK = {purpose: book for book, purpose in BOOKS.items()}
PURPOSE_BOOK[LEGACY_FUN] = '个人支出'
PRIMARY = 'Supabase'
WRITES = ('manual', 'review', 'account', 'company', 'category', 'classify', 'book', 'manage', 'rule')
READS = ('status', 'summary', 'backup', 'show', 'queue', 'batches', 'accounts', 'loans', 'claims', 'categories', 'books', 'rules')
SHARED_ACTIONS = ('status', 'books', 'show', 'accounts', 'categories', 'backup', 'preview', 'manual')
UUID_PATTERN = re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}')
BASE_MINUTE = r'(?:[01][0-9]|2[0-3]):[0-5][0-9]'
MOVEMENT_TIME = re.compile(BASE_MINUTE + r'(?::[0-5][0-9])?')


def open_primary(share_id=None):
    try:
        from qz_supabase import open_primary as connect
    except ImportError:
        raise RuntimeError('无法加载 Supabase 主库客户端，已停止。') from None
    return connect() if share_id is None else connect(share_id=share_id)


def read_request():
    try:
        raw = getattr(sys.stdin, 'buffer', sys.stdin).read()
        text = raw.decode('utf-8-sig') if isinstance(raw, bytes) else raw.lstrip('\ufeff')
        return json.loads(text)
    except (UnicodeError, ValueError, OSError, RecursionError):
        raise RuntimeError('请通过标准输入提交 UTF-8 JSON 对象。') from None


def compact(o):
    return json.dumps(o, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise RuntimeError("站点返回重定向，请重新检查站点授权，未转发凭证。")


class Remote:
    def __init__(self, token):
        if not token or any(ch.isspace() for ch in token):
            raise RuntimeError("缺少当前站点的服务授权。")
        self._token = token
        self._proof = hmac.new(token.encode(), ('qingzhang-v1/' + PROJECT).encode(), hashlib.sha256).hexdigest()
        self.opener = urllib.request.build_opener(NoRedirect())

    def verifier(self):
        return hashlib.sha256(self._proof.encode()).hexdigest()

    def call(self, route, body=None, retry=False):
        payload = None if body is None else compact(body).encode('utf8')
        req = urllib.request.Request(SITE + '/api/' + route, data=payload, headers={
            'OAI-Sites-Authorization': 'Bearer ' + self._token,
            'X-Qingzhang-Key': self._proof, 'X-Qingzhang': '1',
            'Content-Type': 'application/json', 'Accept': 'application/json', 'Cache-Control': 'no-store'})
        for attempt in range(4):
            try:
                with self.opener.open(req, timeout=70) as r:
                    if r.headers.get_content_type() != 'application/json':
                        raise RuntimeError('非预期响应，请检查站点版本与身份。')
                    return json.load(r)
            except urllib.error.HTTPError as err:
                if err.code not in (429, 502, 503, 504) or not retry or attempt == 3:
                    msg = ''
                    if err.headers.get_content_type() == 'application/json':
                        try:
                            msg = str(json.loads(err.read()).get('error', ''))[:120]
                        except (TypeError, ValueError, AttributeError):
                            pass
                    raise RuntimeError(f'HTTP {err.code} {msg}') from None
            except (OSError, TimeoutError) as exc:
                if not retry or attempt == 3:
                    raise RuntimeError(f'网络连接异常 {type(exc).__name__}，请先核对远端状态。') from None
            time.sleep(2 ** attempt)



def sha(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def record_set(d):
    items = []
    for kind, field, key in [
            ('ledger', 'ledger', lambda row: row['id']),
            ('batch', 'batches', lambda row: row['scope'] + '-' + row['id']),
            ('import', 'imports', lambda row: row['scope'] + '-' + str(row['id'])),
            ('base', 'accountBases', lambda row: row['name']),
            ('pref', 'accountPrefs', lambda row: row['name'])]:
        for r in d.get(field, []):
            items.append([kind, str(key(r)), compact(r)])
    for key, note in d['review']['notes'].items():
        items.append(['note', str(key), compact(note)])
    items.append(['meta', 'review', compact({'warning': d['review']['warning']})])
    if len({(r[0],r[1]) for r in items}) != len(items):
        raise RuntimeError('发现重复业务编号，暂停迁移。')
    return sorted(items)


def prepare(folder):
    import qz_archive, ledger_site
    archived = sorted(['archive', key, compact(val)] for key,val in qz_archive.extra_rows(folder))
    if len({r[1] for r in archived})!=len(archived):
        raise RuntimeError('归档编号重复。')
    current = ledger_site.dashboard()
    if current['warnings'] or current['review']['warning'] or not current['ledger'] or not current['review']['notes']:
        raise RuntimeError('来源不完整或核对单状态有变，请复核。')
    if archived!=sorted(['archive', key, compact(val)] for key,val in qz_archive.extra_rows()):
        raise RuntimeError('本机账本在备份后已有更新，已中止。')
    rows = record_set(current)
    digest=sha(sha(compact(rows))+sha(compact(archived)))
    return rows, archived, digest


def parts(rows, max_bytes):
    part = []
    total = 0
    for row in rows:
        n = len(compact(row).encode('utf-8'))+1
        if part and (total+n>max_bytes or len(part)>=2100):
            yield part
            part, total = [],0
        part.append(row)
        total+=n
    if part:
        yield part


def report(o):
    print('QZ-RESULT '+compact(o),flush=True)


def matches_migration(data, rows, verified):
    # Require the exact /proof hash of the source rows before allowing view-only
    # projections. Preserve the book identity and every non-projected field.
    current = record_set(data)
    if 'categories' not in data:
        return current == rows
    if not verified:
        return False

    def normalize_book(row):
        book = PURPOSE_BOOK.get(row.get('purpose'))
        if book:
            row.setdefault('book', book)
            row['purpose'] = BOOKS[book]

    def unproject(records):
        for kind, ref, body in records:
            if kind == 'ledger':
                row = json.loads(body)
                normalize_book(row)
                for key in ('categoryId', 'categoryPath', 'category', 'sub'):
                    row.pop(key, None)
                body = compact(row)
            elif kind == 'note':
                note = json.loads(body)
                edit = note.get('edit')
                if edit:
                    if edit.get('purpose') == LEGACY_FUN or edit.get('categoryId'):
                        for key in ('categoryId', 'categoryPath', 'category'):
                            edit.pop(key, None)
                    normalize_book(edit)
                    body = compact(note)
            yield kind, ref, body
    return list(unproject(current)) == list(unproject(rows))


def transfer(remote, folder, check_only=False):
    rows, originals, seed = prepare(folder)
    initial = remote.call('status',retry=True)
    if initial['seed'] and initial['seed'] != seed:
        raise RuntimeError('远端已有其他账本，拒绝覆盖。')
    report({'expected':len(rows),'archive':len(originals),'revision':initial['revision']})
    if initial['revision'] < 1:
        if check_only:
            raise RuntimeError('远端暂未启用。')
        packets=list(parts(rows+originals,650000))
        for i,part in enumerate(packets):
            reply=remote.call('stage',{'seed':seed,'rows':part},retry=True)
            if not reply.get('ok'):
                raise RuntimeError('暂存未确认。')
            report({'staged':i+1,'of':len(packets)})
        state=remote.call('status',retry=True)
        if state['counts']!=dict(Counter(x[0] for x in rows)) or state['archived']!=len(originals):
            raise RuntimeError('远端记录数不匹配，暂未启用。')
    pr=remote.call('proof',retry=True)
    if pr['originals']!=sha(compact(originals)):
        raise RuntimeError('源记录归档未通过校验。')
    if initial['revision']<=1 and pr['records']!=sha(compact(rows)):
        raise RuntimeError('迁移的账本明细未通过校验。')
    report({'originals_verified':True,'records_verified':pr['records']==sha(compact(rows))})
    if initial['revision']<1:
        if prepare(folder)[2]!=seed:
            raise RuntimeError('迁移期间本机有更新，未开放远端。')
        remote.call('activate',{'seed':seed,'stamp':pr['stamp']})
    d=remote.call('data',retry=True)
    matched=matches_migration(d, rows, pr['records']==sha(compact(rows)))
    if d['revision']==1 and not matched:
        raise RuntimeError('远端读取结果不符。')
    report({'live':d['revision'],'ledger':len(d['ledger']),'imports':len(d['imports']),'batches':len(d['batches']),'notes':len(d['review']['notes']),'matched':matched})
    return d


def review_label(n):
    if n.get('edit'):
        return n['edit']['status']
    if n.get('held'):
        return '待查'
    if n.get('stage')=='初判':
        return '待核对' if n.get('group') else '其他初判'
    return '已核对' if n.get('stage')=='已答' else n.get('stage','')


def catalog(data):
    """Use the server's book list per snapshot. Older deployments have two fixed books."""
    shared = data.get('shareId')
    if 'books' not in data and not shared:
        return [dict(id=key, name=name, purpose=BOOKS[name], role='owner', members=[])
                for key, name in (('personal', '个人支出'), ('family', '家庭共同开支'))]
    items = data.get('books')
    roles = ('viewer', 'editor') if shared else ('owner',)
    if (not isinstance(items, list) or not items
            or any(not isinstance(b, dict) or not isinstance(b.get('name'), str) or not b['name']
                   or b.get('purpose') not in BOOKS.values() or b.get('role') not in roles for b in items)
            or len({b['name'] for b in items}) != len(items)
            or shared and (len(items) != 1 or items[0].get('id') != shared)):
        raise RuntimeError('云端返回的账本清单或权限无效，请重新核实。')
    return items


def book_purposes(data):
    return {b['name']: b['purpose'] for b in catalog(data)}


def scope_header(data):
    header = dict(primary=PRIMARY, revision=data['revision'])
    if data.get('shareId'):
        book, = catalog(data)
        header.update(shareId=data['shareId'], book=book['name'], role=book['role'])
    return header


def status(data):
    report({**scope_header(data), 'ledger':len(data['ledger']),
            'batches':len(data['batches']), 'imports':len(data['imports']),
            'notes':len(data['review']['notes']),
            'scopes':dict(Counter(r['scope'] for r in data['imports']))})


def summarize(data):
    states=Counter(review_label(n) for n in data['review']['notes'].values())
    status(data)
    for label, count in states.items():
        report({'review':label, 'n':count})
    for key,count in Counter((x['scope'],x['source'],x['status']) for x in data['imports']).items():
        report({'type':' '.join(key),'n':count})


def backup_copy(d):
    import ledger
    if type(d.get('revision')) is not int or d['revision']<1:
        raise RuntimeError('主库版本无效，未生成备份。')
    fields=('revision','touched','ledger','imports','batches','review','accountBases','accountPrefs',
            'categories','warnings','books','shareId','importRules')
    snapshot={'format':'qingzhang-1',**{k:d[k] for k in fields if k in d}}
    folder=ledger.HOME/'Supabase主库备份'
    if d.get('shareId'):
        if not UUID_PATTERN.fullmatch(d['shareId']):
            raise RuntimeError('共享账本编号无效，未生成备份。')
        folder=folder/'共享账本'/d['shareId']
    folder.mkdir(parents=True,exist_ok=True)
    name=folder/('青账-Supabase-v'+str(d['revision'])+'-'+datetime.now().strftime('%Y%m%d-%H%M%S-%f')+'.json')
    with name.open('x',encoding='utf-8') as f:
        f.write(compact(snapshot))
    if json.loads(name.read_text('utf-8')) != snapshot:
        raise RuntimeError('本机备份读回失败。')
    report({'backup':str(name)})


def book_of(row):
    if row.get('purpose') != '公司代报销':
        return row.get('book') or PURPOSE_BOOK.get(row.get('purpose'))


def in_books(row, books):
    if not books:
        return True
    # One cash movement is visible from both ends. A linked expense/receipt
    # instead belongs only to the book of that particular posting.
    if row.get('transferMode') in ('借款', '还款', '内部转账'):
        return bool(books.intersection((row.get('fromBook'), row.get('toBook'))))
    return row.get('book') in books


def query_rows(d, action):
    """Resolve book or company from the original before any date filters."""
    purposes = book_purposes(d)
    if action == 'show':
        expenses = {r['id']: r for r in d['ledger'] if r['kind'] == '支出'}
        for row in d['ledger']:
            original = row.get('original') if row['kind'] in ('退款', '报销回款') else row['id']
            parent = expenses.get(original, {})
            # Before book management, only paired transfers assigned income.
            receipt = row['kind'] == '收入' and (row.get('transferMode') == '收支' or
                                              ('books' in d and row.get('book') in purposes))
            if row.get('book') and row['kind'] != '支出' and not receipt:
                row = row.copy()
                row.pop('book')
            if parent.get('purpose') == '公司代报销':
                row = {**row, 'purpose': '公司代报销', 'company': parent.get('company') or '待确认'}
                row.pop('book', None)
            elif row['kind'] in ('支出', '退款') and (book := book_of(parent)) in purposes:
                row = {**row, 'book': book, 'purpose': purposes[book]}
            yield row
        return
    for row in d['imports']:
        if row.get('book'):
            row = row.copy()
            row.pop('book')
        if row['scope'] == 'test' and row['source'] == '支付宝导入':
            note = d['review']['notes'].get(str(row['id']))
            if note:
                row = {**row, 'review': note, 'reviewStatus': review_label(note)}
                edit = note.get('edit') or {}
                if edit.get('purpose') == '公司代报销':
                    row.update(purpose=edit['purpose'], company=edit.get('company') or '待确认')
                elif (book := book_of(edit)) in purposes:
                    row.update(book=book, purpose=purposes[book])
                if edit.get('categoryId'):
                    row.update(categoryId=edit['categoryId'], categoryPath=edit.get('categoryPath', []))
        yield row


def canonical_account(name):
    if not isinstance(name, str) or not name.strip():
        raise RuntimeError('请填写账户名称。')
    return re.sub(r'[（(](\d{4})[）)]$', r'(\1)', name.strip())


def confirmed_loan_cards(data):
    """Mirror the site's holder lock only for a matching, answered import note."""
    notes = data.get('review', {}).get('notes', {})
    for item in data.get('imports', []):
        if (item.get('source') != '支付宝导入' or item.get('scope') != 'test'
                or item.get('status') != '待审核' or not re.search('银行.+卡', item.get('account') or '')):
            continue
        note = notes.get(str(item['id']), {})
        fields = ('batch', 'row', 'date', 'amount')
        if note.get('stage') != '已答' or not all(k in item and item[k] == note.get(k) for k in fields):
            continue
        match = re.match('^向(.{1,16}?)借入', note.get('summary') or '')
        if match:
            yield canonical_account(item['account']), match[1]


def account_base(row):
    """Day-end snapshots omit time. Intraday snapshots use Beijing local HH:mm."""
    base = dict(date=row['date'], amount=row['amount'])
    if row.get('time', '') != '':
        base['time'] = row['time']
    return base


def account_rows(data):
    """Combine explicit preferences and confirmed loan sources without inferring from expenses."""
    prefs = {canonical_account(p['name']): p for p in data.get('accountPrefs', [])}
    bases = {canonical_account(b['name']): account_base(b) for b in data.get('accountBases', [])}
    locked = dict(confirmed_loan_cards(data))
    names = set(prefs) | set(bases) | set(locked)
    for row in data['ledger']:
        names.update(canonical_account(x) for x in (row.get('account'), row.get('toAccount')) if x)
    for name in sorted(names):
        pref = prefs.get(name, {})
        row = {key: pref.get(key, '') for key in ('group', 'alias', 'ownerType', 'owner', 'book', 'partyKind')}
        row['status'] = pref.get('status') or 'active'
        if name in locked:
            row.update(group='借款来源', ownerType='他人', owner=locked[name])
        yield dict(name=name, base=bases.get(name), **row)


def prepare_account(data, body):
    """The remote endpoint replaces account preferences and balance snapshot together."""
    if body['revision'] != data['revision']:
        raise RuntimeError('账本版本已变化，请重新读取账户。')
    name = canonical_account(body.get('name'))
    current = next((r for r in account_rows(data) if r['name'] == name), {})
    payload = {**current, **body, 'name': name}
    base = payload.setdefault('base', None)
    if base is not None:
        if not isinstance(base, dict):
            raise RuntimeError('基准余额 base 须为对象，取消盘点请传 null。')
        clock = base.get('time', '')
        if clock != '' and (not isinstance(clock, str) or not re.fullmatch(BASE_MINUTE, clock)):
            raise RuntimeError('基准时间 base.time 须为北京时间 HH:mm，空字符串表示日终。')
        # An older client may resend an unchanged balance without its time.
        # Keep an explicit empty string on the wire to request a switch to day-end.
        old = current.get('base')
        if ('time' not in base and old and 'time' in old
                and base.get('date') == old['date'] and base.get('amount') == old['amount']):
            payload['base'] = dict(base, time=old['time'])
    if not payload.get('group'):
        raise RuntimeError('请填写账户分组 group。')
    holder = payload.get('ownerType', '')
    book = payload.get('book', '')
    if (holder not in ('本人', '他人', '') or book not in (*book_purposes(data), '')
            or (current.get('ownerType') and not holder) or (current.get('book') and not book)):
        raise RuntimeError('账户持有人类型或所属账本无效。')
    if not current and not (holder and book):
        raise RuntimeError('新增账户须填写 ownerType 和 book。')
    if holder != '他人' and 'owner' not in body:
        payload['owner'] = ''
    owner = payload.get('owner', '')
    if not isinstance(owner, str) or bool(owner.strip()) != (holder == '他人'):
        raise RuntimeError('他人账户须填写持有人姓名 owner，本人账户留空。')
    return payload


def verify_account(data, body):
    saved = next((p.copy() for p in data.get('accountPrefs', []) if p['name'] == body['name']), None)
    if saved:
        saved['base'] = next((account_base(b) for b in data.get('accountBases', [])
                              if b['name'] == body['name']), None)
    if body.get('base') is not None:
        body = dict(body, base=account_base(body['base']))
    if not saved or any(saved.get(k) != (v.strip() if isinstance(v, str) else v)
                        for k, v in body.items() if k != 'revision'):
        raise RuntimeError('已提交，但读回的账户信息或余额不一致，请刷新核实，勿重复提交。')


def loan_rows(data):
    """Apply all repayments before filtering, including those outside the origination month."""
    paid = Counter()
    for row in data['ledger']:
        if row.get('transferMode') == '还款':
            paid[row['loanId']] += row['amount']
    for row in data['ledger']:
        if row.get('transferMode') != '借款':
            continue
        repaid = paid[row['id']]
        remaining = row['amount'] - repaid
        if remaining < 0:
            raise RuntimeError('累计还款超过借款金额，请核对关联原单。')
        yield {**row, 'repaid': repaid, 'remaining': remaining,
               'state': '未结清' if remaining else '已结清'}


def account_balance_rows(rows, ledger, today):
    """Project read-only balances without putting derived fields in account edits."""
    bases = {r['name']: r['base'] for r in rows if r['base'] and r['base']['date'] <= today}
    change, missing = Counter(), Counter()

    def post(entry, account, value):
        if not account or not value:
            return
        name = canonical_account(account)
        base = bases.get(name)
        if not base or entry['date'] < base['date']:
            return
        if entry['date'] == base['date']:
            if not base.get('time'):  # A day-end snapshot includes all entries on its date.
                return
            clock = entry.get('time')
            if not isinstance(clock, str) or not MOVEMENT_TIME.fullmatch(clock):
                missing[name] += 1
                return
            if clock[:5] <= base['time']:  # The selected minute is included, even with seconds.
                return
        change[name] += value

    for entry in ledger:
        amount = entry.get('amount')
        if not amount or entry['date'] > today:
            continue
        kind = entry['kind']
        # Cross-book income and expense each post once. Only single-row moves have two legs.
        if kind in ('转账', '还款'):
            post(entry, entry.get('account'), -amount)
            post(entry, entry.get('toAccount'), amount)
        elif kind == '支出':
            post(entry, entry.get('account'), -amount)
        elif kind in ('报销回款', '收入', '退款'):
            post(entry, entry.get('account'), amount)

    for row in rows:
        name = row['name']
        balance = bases[name]['amount'] + change[name] if name in bases and not missing[name] else None
        yield dict(row, balance=balance, missingTime=missing[name])


def list_accounts(data, args, books):
    shared = data.get('shareId')
    if shared:
        # Historical transaction account names need not be valid for new shared entries.
        book, = catalog(data)
        rows = [dict(name=p['name'], book=p['book']) for p in data['accountPrefs']
                if p.get('book') == book['name']
                and (not args.account or canonical_account(args.account) == canonical_account(p['name']))
                and (not args.search or args.search in p['name'])]
    else:
        rows = [r for r in account_rows(data) if in_books(r, books)
                and (not args.owner or args.owner in (r['ownerType'], r['owner']))
                and (not args.account or canonical_account(args.account) == r['name'])
                and (not args.search or args.search in compact(r))]
    limit = len(rows) if args.limit is None else max(0, args.limit)
    visible = rows[:limit]
    if not shared:
        today = datetime.now(timezone(timedelta(hours=8))).date().isoformat()
        visible = account_balance_rows(visible, data['ledger'], today)
    for row in visible:
        report(row)
    report({'matched': len(rows), 'displayed': min(limit, len(rows))})


def list_claims(data, args):
    """Read the server-built unified 往来单 without exposing raw linked rows."""
    claims = data.get('claims')
    if not isinstance(claims, list):
        raise RuntimeError('主库尚未返回往来单数据，请稍后重试。')
    states = {'待结清': 'open', '已结清': 'settled'}
    rows = claims
    if args.state:
        rows = [c for c in rows if c.get('status') == states[args.state]]
    if args.id:
        rows = [c for c in rows if args.id in (c.get('key'), c.get('srcId'))
                or any(r.get('id') == args.id for r in c.get('records', []))]
    if args.search:
        word = args.search.lower()
        def hay(c):
            return ' '.join(str(c.get(k) or '') for k in ('party', 'partyKind', 'direction', 'nature', 'srcId')).lower()
        rows = [c for c in rows if word in hay(c)]
    limit = len(rows) if args.limit is None else max(0, args.limit)
    for c in rows[:limit]:
        report({k: c.get(k) for k in ('key', 'kind', 'direction', 'party', 'partyKind', 'nature', 'date',
                                      'principal', 'settled', 'outstanding', 'status', 'legacy', 'srcId')}
               | {'linked': len(c.get('records', []))})
    report({'matched': len(rows), 'displayed': min(limit, len(rows))})


def verify_transfer(data, entry, key):
    mode = entry.get('转账性质')
    if not mode:
        return
    rows = [r for r in data['ledger'] if r.get('transferId') == key]
    by_id = {r['id']: r for r in rows}
    first = by_id.get(key, {})
    src, dst = (canonical_account(entry[k]) for k in ('转出账户', '转入账户'))
    amount = Decimal(entry['金额'].replace(',', '')) * 100
    error = '已提交，但转账两端或关联信息未通过读回校验，请刷新核实，勿重复提交。'
    purposes = book_purposes(data)
    prefs = {p.get('name'): p for p in data.get('accountPrefs', [])}
    def holder(pref):
        if pref.get('ownerType') == '本人':
            return '本人'
        return pref.get('owner', '') if pref.get('ownerType') == '他人' else ''
    source, target = prefs.get(src, {}), prefs.get(dst, {})
    if (not first or len(rows) != (2 if mode == '收支' else 1) or first.get('account') != src
            or first.get('fromBook') not in purposes or first.get('toBook') not in purposes
            or not first.get('fromOwner') or not first.get('toOwner')
            or source.get('book') != first.get('fromBook') or target.get('book') != first.get('toBook')
            or holder(source) != first.get('fromOwner') or holder(target) != first.get('toOwner')
            or any(r.get('transferMode') != mode or r.get('amount') != amount
                   or r.get('date') != entry['日期'] for r in rows)):
        raise RuntimeError(error)
    if mode == '收支':
        second = by_id.get(key + '-in', {})
        if (first.get('kind') != '支出' or second.get('kind') != '收入'
                or first.get('peerAccount') != dst or second.get('account') != dst
                or second.get('peerAccount') != src or first.get('book') != first['fromBook']
                or second.get('book') != first['toBook'] or first['book'] == second['book']
                or first.get('categoryId') != entry['支出分类编号']
                or second.get('categoryId') != entry['收入分类编号']
                or any(first[k] != second.get(k) for k in ('fromBook','toBook','fromOwner','toOwner'))):
            raise RuntimeError(error)
    elif (first.get('kind') != entry['类型'] or first.get('toAccount') != dst
          or (mode == '还款' and first.get('loanId') != entry['借款原单'])):
        raise RuntimeError(error)


def category_rows(data, root=None):
    """Iterative preorder, with the full path even when listing only a subtree."""
    if not isinstance(data.get('categories'), list):
        raise RuntimeError('当前站点没有返回分类树，请刷新后重试。')
    nodes = {node['id']: node for node in data['categories']}
    if root and root not in nodes:
        raise RuntimeError('没有找到该分类编号，请重新查询分类树。')
    invalid = '分类结构异常，请刷新核实。'
    if len(nodes) != len(data['categories']) or '' in nodes:
        raise RuntimeError(invalid)
    children = defaultdict(list)
    for node in nodes.values():
        parent = node['parentId']
        if parent and (parent not in nodes or nodes[parent]['kind'] != node['kind']):
            raise RuntimeError(invalid)
        children[parent].append(node)
    stack = [(node, 0, not root) for node in reversed(children[''])]
    seen, path = 0, []
    while stack:
        node, depth, include = stack.pop()
        seen += 1
        del path[depth:]
        path.append(node['name'])
        include = include or node['id'] == root
        if include:
            yield dict(node, categoryPath=path.copy(), depth=len(path))
        stack.extend((child, depth + 1, include) for child in reversed(children[node['id']]))
    if seen != len(nodes):
        raise RuntimeError(invalid)


def list_categories(data, args):
    count = shown = 0
    for node in category_rows(data, args.category_id):
        if args.kind and args.kind != node['kind']:
            continue
        if args.id and args.id != node['id']:
            continue
        if args.search and args.search.casefold() not in ' / '.join(node['categoryPath']).casefold():
            continue
        count += 1
        if args.limit is None or shown < args.limit:
            report(node)
            shown += 1
    report({'matched': count, 'displayed': shown})


def list_rules(data, args):
    rows = list(data.get('importRules') or [])
    if args.id:
        rows = [row for row in rows if row.get('id') == args.id]
    if args.search:
        needle = args.search.casefold()
        rows = [row for row in rows if needle in json.dumps(row, ensure_ascii=False).casefold()]
    shown = 0
    for row in rows:
        if args.limit is not None and shown >= args.limit:
            break
        report(row)
        shown += 1
    report({'matched': len(rows), 'displayed': shown})


def verify_rule(data, body, result):
    error = '已提交，但读回的导入规则与请求不一致，请刷新核实，勿重复提交。'
    rules = {row.get('id'): row for row in data.get('importRules') or []}
    op = body.get('op')
    key = body.get('id') or result.get('id')
    if op == 'delete':
        if key in rules:
            raise RuntimeError(error)
        return
    rule = rules.get(key)
    if not rule:
        raise RuntimeError(error)
    if op == 'toggle':
        return
    wanted = body.get('rule') or {}
    for name, value in wanted.items():
        if name == 'result':
            for field, expected in value.items():
                if rule.get('result', {}).get(field) != expected:
                    raise RuntimeError(error)
        elif rule.get(name) != value:
            raise RuntimeError(error)


def verify_categories(data, action, body, result):
    error = '已提交，但读回的分类与请求不一致，请刷新核实，勿重复提交。'
    legacy_nodes = None
    # For older clients selecting the previous entertainment purpose, the
    # exact requested path is now under the entertainment branch.
    def category_key(key, purpose):
        nonlocal legacy_nodes
        if purpose != LEGACY_FUN:
            return key
        if legacy_nodes is None:
            legacy_nodes = {n['id']: n for n in category_rows(data)}
        node = legacy_nodes.get(key)
        if not node or node['kind'] != '支出':
            raise RuntimeError(error)
        path = node['categoryPath']
        if path[0] == '娱乐':
            return key
        expected = ['娱乐', *(path[1:] if path[0] == '娱乐文化' else path)]
        for n in legacy_nodes.values():
            if n['kind'] == '支出' and n['categoryPath'] == expected:
                return n['id']
        raise RuntimeError(error)

    if action == 'review':
        for change in body['changes']:
            key = change.get('categoryId')
            if not key or change.get('status') == '清除':
                continue
            edit = data['review']['notes'].get(str(change['id']), {}).get('edit')
            if not edit or edit.get('categoryId') != category_key(key, change.get('purpose')):
                raise RuntimeError(error)
        return
    if action == 'category':
        op = body['op']
        key = result.get('id') if op == 'create' else body['id']
        node = next((n for n in category_rows(data) if n['id'] == key), None)
        if op == 'delete':
            if node:
                raise RuntimeError(error)
            return
        if (not node or (op == 'create' and node['kind'] != body['kind'])
                or (op in ('create','rename') and node['name'] != body['name'].strip())
                or (op in ('create','move') and node['parentId'] != body.get('parentId', ''))):
            raise RuntimeError(error)
        return
    if action == 'manual':
        key = body['entry'].get('分类编号')
        if not key:
            return
        key = category_key(key, body['entry'].get('支出用途'))
        ids = {result['id']}
    else:
        key = body['categoryId']
        ids = set(body['ids'])
    node = next((n for n in category_rows(data) if n['id'] == key), None)
    if not node:
        raise RuntimeError(error)
    found = set()
    for row in data['ledger']:
        if row['id'] in ids:
            if row['kind'] != node['kind']:
                raise RuntimeError(error)
            found.add(row['id'])
        elif row['kind'] not in ('退款', '报销回款') or row.get('original') not in ids:
            continue
        if row.get('categoryId') != key or row.get('categoryPath') != node['categoryPath']:
            raise RuntimeError(error)
    if found != ids:
        raise RuntimeError(error)


def verify_company(d, body):
    ids = set(body['ids'])
    company = body['company'].strip()
    found = set()
    for row in d['ledger']:
        if row['id'] in ids and row['kind'] == '支出' and row.get('purpose') == '公司代报销':
            found.add(row['id'])
        elif row['kind'] not in ('退款', '报销回款') or row.get('original') not in ids:
            continue
        if row.get('company', '') != company:
            raise RuntimeError('已提交，但读回的报销公司与请求不一致，请刷新核实，勿重复提交。')
    if found != ids:
        raise RuntimeError('已提交，但未读回全部垫付原单，请刷新核实，勿重复提交。')


def label_key(value):
    return ''.join(unicodedata.normalize('NFKC', value).lower().split())


def valid_label(value, limit):
    return (isinstance(value, str) and value and value == value.strip()
            and not any(c in '<>|' or unicodedata.category(c)[0] == 'C'
                        or unicodedata.category(c) in ('Zl', 'Zp') for c in value)
            and len(value.encode('utf-16-le')) <= limit * 2
            and not re.search(r'[0-9]{11}', label_key(value).replace('-', '')))


def valid_book_name(name):
    if not valid_label(name, 24):
        return False
    key = label_key(name)
    reserved = ('公司代报销', '个人娱乐', '个人日常支出', LEGACY_FUN, '全部账本',
                '账本未设', '合并支出', '未指定', '待确认', 'unset')
    return ':' not in key and all(key != label_key(v) for v in reserved)


def check_manage(body):
    fields = {'create': {'name', 'purpose'}, 'rename': {'id', 'name'}, 'delete': {'id'},
              'grant': {'id', 'code', 'alias', 'role'}, 'revoke': {'id', 'code'}}
    op = body.get('op')
    if not isinstance(op, str) or op not in fields or set(body) != fields[op] | {'revision', 'op'}:
        raise RuntimeError('请检查账本管理操作 create、rename、delete、grant 或 revoke 的字段。')
    if 'id' in body:
        built_in = body['id'] in ('personal', 'family')
        if built_in and op in ('rename', 'delete'):
            raise RuntimeError('内置账本不能改名或删除。')
        if not built_in and not (isinstance(body['id'], str) and UUID_PATTERN.fullmatch(body['id'])):
            raise RuntimeError('请用 remote books 查询账本编号 id。')
    if 'name' in body and (not valid_book_name(body['name']) or label_key(body['name']) in BOOKS):
        raise RuntimeError('请填写非保留的账本名称，最多 24 个字符。')
    if op == 'create' and body['purpose'] not in BOOKS.values():
        raise RuntimeError('新建账本须指定 purpose 为个人日常支出或家庭共同开支。')
    if 'code' in body and not (isinstance(body['code'], str) and UUID_PATTERN.fullmatch(body['code'])):
        raise RuntimeError('请填写对方在 remote books 中提供的成员码 code。')
    if op == 'grant':
        if not valid_label(body['alias'], 32) or body['role'] not in ('viewer', 'editor'):
            raise RuntimeError('请填写成员称呼 alias（最多 32 个字符）与权限 role（viewer 或 editor）。')


def verify_manage(data, body, result):
    error = '已提交，但读回的账本或成员权限与请求不符，请刷新核实，勿重复提交。'
    key, op = result.get('id'), body['op']
    if ('books' not in data or data.get('shareId') or key != body.get('id', key)
            or op == 'create' and not (isinstance(key, str) and UUID_PATTERN.fullmatch(key))):
        raise RuntimeError(error)
    matches = [b for b in catalog(data) if b.get('id') == key]
    if op == 'delete':
        if matches:
            raise RuntimeError(error)
        return
    if len(matches) != 1:
        raise RuntimeError(error)
    book = matches[0]
    if any(book.get(field) != body[field] for field in ('name', 'purpose') if field in body):
        raise RuntimeError(error)
    if op in ('grant', 'revoke'):
        members = [m for m in book['members'] if m.get('code') == body['code']]
        if op == 'revoke':
            if members:
                raise RuntimeError(error)
        elif len(members) != 1 or any(members[0].get(k) != body[k] for k in ('role', 'alias')):
            raise RuntimeError(error)


def check_shared_entry(data, body):
    book, = catalog(data)
    if book['role'] != 'editor':
        raise RuntimeError('你对该共享账本只有查看权限。')
    if body['revision'] != data['revision']:
        raise RuntimeError('共享账本版本已更新，请重新核实并预览。')
    entry = body['entry']
    if entry.get('类型') in ('收入', '支出'):
        if entry.get('账本') != book['name'] or entry.get('支出用途'):
            raise RuntimeError('请填写当前共享账本名称，无需另填支出用途。')
        if not any(c['id'] == entry.get('分类编号') and c['kind'] == entry['类型'] for c in data['categories']):
            raise RuntimeError('请选择本共享账本的收支分类编号。')
    elif entry.get('类型') == '退款':
        if '账本' in entry or not any(r['kind'] == '支出' and r['id'] == entry.get('原单')
                                    and not r.get('transferId') and r.get('book') == book['name']
                                    for r in data['ledger']):
            raise RuntimeError('请关联本账本的支出原单，退款自动沿用原账本。')
    else:
        raise RuntimeError('共享账本仅可登记普通收支及退款。')
    if not any(p.get('book') == book['name'] and p['name'] == entry.get('账户')
               for p in data['accountPrefs']):
        raise RuntimeError('请选择持有人已设置到本共享账本的账户。')


def verify_books(data, action, body, result):
    error = '已提交，但读回的账本归属与请求不一致，请刷新核实，勿重复提交。'
    purposes = book_purposes(data)
    income = action == 'manual' and body['entry'].get('类型') == '收入'
    import_kinds = {str(row['id']): row.get('kind') for row in data.get('imports', [])}

    def check(row, book, is_income=income):
        if (not row or book not in purposes or row.get('book') != book
                or not is_income and row.get('purpose') != purposes[book]
                or is_income and (row.get('purpose') or '')):
            raise RuntimeError(error)

    if action == 'review':
        for change in body['changes']:
            if change.get('book') and change.get('status') != '清除':
                note = data['review']['notes'].get(str(change['id']), {})
                check(note.get('edit'), change['book'], import_kinds.get(str(change['id'])) == '收入')
        return
    if action == 'manual':
        book = body['entry'].get('账本')
        if body['entry'].get('类型') == '退款' and 'books' in data:
            parent = next((r for r in data['ledger'] if r['id'] == body['entry']['原单']), None)
            if not parent or parent['kind'] != '支出':
                raise RuntimeError(error)
            if parent.get('purpose') != '公司代报销':
                check(next((r for r in data['ledger'] if r['id'] == result['id']), None), book_of(parent))
            return
        if not book:
            return
        ids = {result['id']}
    else:
        book, ids = body['book'], set(body['ids'])
    found = set()
    for row in data['ledger']:
        if row['id'] in ids:
            if row['kind'] != ('收入' if income else '支出'):
                raise RuntimeError(error)
            found.add(row['id'])
        elif row['kind'] != '退款' or row.get('original') not in ids:
            continue
        check(row, book)
    if found != ids:
        raise RuntimeError(error)


def verify_manual(data, entry, key):
    error = '已提交，但流水读回校验不一致，请刷新核实，勿重复提交。'
    saved = next((r for r in data['ledger'] if r['id'] == key), None)
    if not saved:
        raise RuntimeError(error)
    verify_transfer(data, entry, key)
    if entry.get('转账性质'):
        return
    expected = {}
    for field, attr in [('类型','kind'),('日期','date'),('时间','time'),('备注','memo'),
                        ('商户','party'),('项目','project'),('原单','original'),('报销公司','company')]:
        if field in entry:
            expected[attr] = entry[field].strip()
    if '金额' in entry:
        expected['amount'] = Decimal(entry['金额'].replace(',', '')) * 100
    if '支出用途' in entry:
        purpose = entry['支出用途']
        expected['purpose'] = BOOKS.get(PURPOSE_BOOK.get(purpose), purpose)
    for field, attr in [('账户','account'),('转出账户','account'),('转入账户','toAccount')]:
        if field in entry:
            expected[attr] = canonical_account(entry[field])
    if any(saved.get(attr) != value for attr,value in expected.items()):
        raise RuntimeError(error)
    if (saved.get('kind') in ('支出', '收入') and '分类编号' not in entry
            and ('一级分类' in entry or '二级分类' in entry)):
        expected_path = [entry.get('一级分类', '').strip()]
        if entry.get('二级分类', '').strip():
            expected_path.append(entry['二级分类'].strip())
        actual_path = saved.get('categoryPath') or []
        if (not saved.get('categoryId')
                or [label_key(x) for x in actual_path] != [label_key(x) for x in expected_path]):
            raise RuntimeError(error)
    if (saved.get('kind') == '支出' and not entry.get('账本') and '支出用途' in entry
            and saved.get('purpose') in PURPOSE_BOOK
            and saved.get('book') != PURPOSE_BOOK[saved['purpose']]):
        raise RuntimeError(error)
    if entry.get('类型') in ('退款', '报销回款'):
        original = next((r for r in data['ledger'] if r.get('id') == entry.get('原单')), None)
        if not original or original.get('kind') != '支出' or saved.get('original') != original.get('id'):
            raise RuntimeError(error)
        if original.get('purpose') == '公司代报销':
            if (saved.get('purpose') != '公司代报销' or saved.get('book')
                    or (saved.get('company') or '') != (original.get('company') or '')):
                raise RuntimeError(error)
        else:
            book = original.get('book') or book_of(original)
            if (saved.get('book') != book
                    or saved.get('purpose') != book_purposes(data).get(book, '')
                    or (saved.get('company') or '')):
                raise RuntimeError(error)


def verify_review(data, body):
    error = '已提交，但核对意见读回校验不一致，请刷新核实，勿重复提交。'
    purposes = book_purposes(data)
    for change in body['changes']:
        note = data['review']['notes'].get(str(change['id']))
        if not note:
            raise RuntimeError(error)
        edit = note.get('edit')
        if change.get('status') == '清除':
            if edit is not None:
                raise RuntimeError(error)
            continue
        if not edit:
            raise RuntimeError(error)
        for field in ('status','note','company','purpose'):
            if field in change:
                expected = change[field].strip()
                if field == 'note':
                    # logic.mjs text() normalizes CRLF before trimming.
                    expected = change[field].replace('\r\n', '\n').strip()
                if field == 'purpose':
                    if expected == '' and change.get('book'):
                        expected = purposes.get(change['book'], '')
                    if expected == LEGACY_FUN:
                        expected = BOOKS['个人支出']
                if edit.get(field,'') != expected:
                    raise RuntimeError(error)


IMPORT_MAX = 2000


def _import_file(path):
    """Read a bill locally and return its source, fingerprint and candidate rows."""
    file = Path(path)
    if not file.is_file():
        raise RuntimeError('找不到要导入的账单文件。')
    suffix = file.suffix.lower()
    if suffix in ('.xlsx', '.xlsm'):
        from wechat_reader import read_wechat as reader
        source = '微信导入'
        fingerprint, items = reader(file, IMPORT_MAX + 1)
    elif suffix == '.csv':
        from alipay_reader import read_alipay as reader
        source = '支付宝导入'
        fingerprint, items = reader(file, IMPORT_MAX + 1)
    elif suffix == '.pdf':
        from bank_pdf_reader import read_bank_pdf
        source, fingerprint, items = read_bank_pdf(file, IMPORT_MAX + 1)
    else:
        raise RuntimeError('导入支持微信 .xlsx、支付宝 .csv，以及农行活期明细、农行信用卡对账单、招行交易流水、招行信用卡对账单的 .pdf 账单。')
    if len(items) > IMPORT_MAX:
        raise RuntimeError(f'单批最多导入 {IMPORT_MAX} 笔，请拆分账单文件后重试。')
    return source, fingerprint, items


def _import_rows(source, items):
    """Convert reader candidates into the cloud pending-review row shape."""
    from ledger_site_data import _text as clean
    fields = ('类型', '账户', '一级分类', '二级分类', '支出用途', '项目',
              '转出账户', '转入账户', '备注')
    rows = []
    for item in items:
        raw, trade = item['raw'], item['trade_no'].strip()
        text = lambda value: clean(value, trade)
        if source == '微信导入':
            from wechat_reader import _account
            party, product = raw.get('交易对方', ''), raw.get('商品', '')
            state, payment = raw.get('当前状态', ''), raw.get('支付方式', '')
            account = _account(payment) or ''
        elif source == '支付宝导入':
            from alipay_reader import ACCOUNTS
            from sources import card_from_export
            party, product = raw.get('交易对方', ''), raw.get('商品说明', '')
            state, payment = raw.get('交易状态', ''), raw.get('收/付款方式', '') or ''
            account = ACCOUNTS.get(payment) or card_from_export(payment) or payment
        else:
            # Bank PDF readers return already-normalized fields. Their raw
            # statement text is never forwarded to the cloud.
            party, product = raw.get('交易对方', ''), raw.get('商品说明', '')
            state, payment = raw.get('交易状态', ''), raw.get('收/付款方式', '') or ''
            account = payment
        date, _, time = item['at'].partition(' ')
        suggestion = ' / '.join(' · '.join(str(line[k]) for k in fields if line.get(k))
                                for line in item.get('proposal') or [])
        rows.append({
            'row': item['row_no'], 'date': date, 'time': time, 'kind': item['direction'],
            'amount': item['amount_cents'], 'party': text(party), 'product': text(product),
            'state': text(state), 'account': text(account), 'suggestion': text(suggestion or item['summary']),
            'issues': [text(value) for value in item['issues'] if value],
            'tradeHash': hashlib.sha256((source + '\n' + trade).encode('utf-8')).hexdigest(),
        })
    return rows


def verify_import(data, body, result, before):
    """Confirm the batch and every newly created pending row were read back."""
    error = '已提交，但读回的导入记录与请求不一致，请刷新核实，勿重复提交。'
    scope, source, batch_id = body['scope'], body['source'], result.get('batch')
    batch = next((b for b in data.get('batches', [])
                  if b.get('scope') == scope and b.get('id') == batch_id), None)
    ids = result.get('ids')
    if (not batch or batch.get('source') != source or batch.get('total') != len(body['rows'])
            or batch.get('added') != result.get('added') or batch.get('ids') != ids
            or not isinstance(ids, list) or len(ids) != len(body['rows'])):
        raise RuntimeError(error)
    records = {(r.get('scope'), r.get('id')): r for r in data.get('imports', [])}
    fresh = {key for key in ids if (scope, key) not in before}
    if (len(fresh) != result.get('added')
            or len(body['rows']) - len(fresh) != result.get('duplicates')
            or not all((scope, key) in records for key in ids)):
        raise RuntimeError(error)
    for key in fresh:
        row = records[(scope, key)]
        if (row.get('batch') != batch_id or row.get('status') != '待审核'
                or row.get('source') != source or row.get('scope') != scope):
            raise RuntimeError(error)


def run_import(args):
    """Read the bill read-only, then optionally create a pending live batch."""
    source, fingerprint, items = _import_file(args.file)
    rows = _import_rows(source, items)
    scope = args.scope or 'live'
    remote = open_primary()
    data = remote.call('data', retry=True)
    body = {'revision': data['revision'], 'source': source, 'scope': scope, 'rows': rows}
    amounts = {}
    for row in rows:
        amounts[row['kind']] = amounts.get(row['kind'], 0) + row['amount']
    report({**scope_header(data), 'source': source, 'scope': scope, 'total': len(rows),
            'kinds': dict(Counter(r['kind'] for r in rows)), 'amounts': amounts,
            'withIssues': sum(bool(r['issues']) for r in rows), 'saved': False})
    if not args.write:
        return
    before = {(r['scope'], r['id']) for r in data.get('imports', []) if r.get('scope') == scope}
    result = remote.call('import', body)
    if result.get('ok') is not True or result.get('revision') != body['revision'] + 1:
        raise RuntimeError('主库回执未确认，请刷新核对，勿重复提交。')
    report({k: result[k] for k in ('ok', 'revision', 'batch', 'total', 'added', 'duplicates') if k in result})
    try:
        saved = remote.call('data', retry=True)
        if saved['revision'] < result['revision']:
            raise RuntimeError('回执版本较低')
        verify_import(saved, body, result, before)
    except Exception as exc:
        if isinstance(exc, RuntimeError) and '勿重复提交' in str(exc):
            raise
        raise RuntimeError('Supabase 已保存，读回验证未完成，请刷新核实，勿重复提交。') from None
    try:
        backup_copy(saved)
    except Exception:
        raise RuntimeError('Supabase 已保存，备份失败。请运行 ledger.py remote backup，勿重复提交。') from None


def main(argv=None):
    parser=argparse.ArgumentParser(
        prog='ledger.py remote', allow_abbrev=False,
        description='青账 Supabase 主库。预览和写入从标准输入读取带 revision 的 UTF-8 JSON。',
        epilog='books 查看本人账本、成员码及别人分享的账本。manage --write 管理账本和权限，'
               'op 支持 create、rename、delete、grant、revoke。book --write 仅调整支出归属。')
    parser.add_argument('action',choices=[*READS,'preview',*WRITES,'import'])
    parser.add_argument('--month')
    parser.add_argument('--scope',choices=['live','test'],help='queue 或 batches 的正式导入库 live 或测试导入库 test')
    parser.add_argument('--issues',action='store_true',help='仅查询待审核且有疑点的导入记录')
    parser.add_argument('--details',action='store_true',help='列出全部匹配流水或显示批次中的审核编号')
    parser.add_argument('--incomplete',action='store_true',help='仅列出缺少支出用途或账户的流水')
    parser.add_argument('--account')
    parser.add_argument('--owner', type=str.strip, help='按本人或持有人姓名查询账户、借还明细；账户还可筛选他人')
    parser.add_argument('--transfer-id', type=str.strip, help='按同一转账编号查正式流水，包括收支两端')
    parser.add_argument('--source')
    parser.add_argument('--purpose')
    parser.add_argument('--book', action='append', type=str.strip,
                        help='按账本查询流水、核对意见、账户或借还明细，可重复指定以合并多个账本')
    parser.add_argument('--share', action='append', type=str.lower, metavar='UUID',
                        help='只操作 remote books 列出的某一个共享账本，省略时仅操作本人账本')
    parser.add_argument('--company', type=str.strip, help='按报销公司全名查询，未分配时用“待确认”')
    parser.add_argument('--category-id', type=str.strip, help='按分类编号查询，包含所有下级分类')
    parser.add_argument('--kind', choices=['收入', '支出'], help='仅列出该方向的分类树')
    parser.add_argument('--state')
    parser.add_argument('--id')
    parser.add_argument('--limit',type=int,help='流水默认 30 笔，分类默认全部')
    parser.add_argument('--search')
    parser.add_argument('--write',action='store_true')
    parser.add_argument('--file', type=str.strip,
                        help='import 要读取的微信 .xlsx、支付宝 .csv 或支持的银行账单 .pdf')
    args=parser.parse_args(argv)
    action=args.action
    if args.share and (len(args.share) != 1 or not UUID_PATTERN.fullmatch(args.share[0])):
        parser.error('--share 须提供一个共享编号 UUID，可在 remote books 的 sharedBooks 中查询。')
    share_id = args.share[0] if args.share else None
    if share_id and (action not in SHARED_ACTIONS or args.owner is not None):
        parser.error('共享账本不支持该操作或按账户持有人筛选。')
    if args.write and action not in (*WRITES, 'import'):
        parser.error('--write 仅用于明确写入主库，不可用于查询或预览。')
    if action in WRITES and not args.write:
        raise RuntimeError('未保存，写操作须加 --write。')
    if action == 'import':
        if not args.file:
            parser.error('import 须用 --file 指定账单文件。')
        if any(value is not None for value in (
                args.month,args.account,args.source,args.purpose,args.state,args.id,args.limit,args.search)):
            parser.error('导入不接受查询筛选条件，请在标准输入或 --file 中提供账单文件。')
    elif args.file is not None:
        parser.error('--file 仅用于 import。')
    elif action not in READS and any(value is not None for value in (
            args.month,args.account,args.source,args.purpose,args.state,args.id,args.limit,args.search)):
        parser.error('查询筛选条件不能用于预览或写入。请在标准输入 JSON 中明确指定本次操作。')
    if args.account is not None and not args.account.strip():
        parser.error('--account 须填写账户名。')
    if args.scope and action not in ('queue','batches','import'):
        parser.error('--scope 仅用于 queue、batches 查询或 import 导入。')
    if args.issues and action!='queue':
        parser.error('--issues 仅用于 queue 查询。')
    if args.details and action not in ('show','queue','batches'):
        parser.error('--details 仅用于 show、queue 或 batches 查询。')
    if args.incomplete and action!='show':
        parser.error('--incomplete 仅用于 show 查询。')
    if args.month is not None and not re.fullmatch(r'[0-9]{4}-(?:0[1-9]|1[0-2])',args.month):
        parser.error('月份需为 YYYY-MM。')
    books = set(args.book or ())
    if books and (args.action not in ('show', 'queue', 'accounts', 'loans') or args.write):
        parser.error('--book 仅用于 show、queue、accounts 或 loans 查询，不能用于写入。')
    if not all(valid_book_name(name) for name in books):
        parser.error('请使用有效的账本名称。')
    if args.owner is not None and (args.action not in ('accounts', 'loans') or not args.owner):
        parser.error('--owner 仅用于 accounts 或 loans，须填持有人。')
    if args.transfer_id is not None and (args.action != 'show' or not args.transfer_id):
        parser.error('--transfer-id 仅用于 show，须填转账编号。')
    if args.action == 'loans' and args.state and args.state not in ('未结清', '已结清'):
        parser.error('loans 的 --state 仅支持未结清、已结清。')
    if args.action == 'claims' and args.state and args.state not in ('待结清', '已结清'):
        parser.error('claims 的 --state 仅支持待结清、已结清。')
    if args.company is not None and (args.action not in ('show', 'queue') or not args.company):
        parser.error('--company 仅用于 show 或 queue，须填公司名或“待确认”。')
    if args.category_id is not None and (args.action not in ('show', 'queue', 'categories') or not args.category_id):
        parser.error('--category-id 仅用于 show、queue 和 categories，须填分类编号。')
    if args.kind and args.action != 'categories':
        parser.error('--kind 仅用于 categories。')
    filter_actions = {
        'month': ('show', 'queue', 'batches', 'loans'),
        'account': ('show', 'queue', 'batches', 'loans', 'accounts'),
        'source': ('show', 'queue', 'batches', 'loans'),
        'purpose': ('show', 'queue', 'batches', 'loans'),
        'state': ('queue', 'loans', 'claims'),
        'id': ('show', 'queue', 'batches', 'loans', 'claims', 'categories', 'rules'),
        'limit': ('show', 'queue', 'batches', 'loans', 'accounts', 'claims', 'categories', 'rules'),
        'search': ('show', 'queue', 'batches', 'loans', 'accounts', 'claims', 'categories', 'rules'),
    }
    for name, allowed in filter_actions.items():
        if getattr(args, name) is not None and action not in allowed:
            parser.error('--' + name + ' 仅用于 ' + '、'.join(allowed) + ' 查询。')
    if action == 'import':
        run_import(args)
    elif action in READS:
        remote=open_primary(share_id)
        d=remote.call('data',retry=True)
        if books and books.difference(book_purposes(d)):
            raise RuntimeError('当前范围没有该账本，请用 remote books 核对。')
        if action=='status':
            status(d)
        elif action=='books':
            report({**scope_header(d), 'memberCode':d.get('memberCode'), 'books':catalog(d),
                    'sharedBooks':d.get('sharedBooks', []), 'managementAvailable':'books' in d and not share_id})
        elif action=='summary':
            summarize(d)
        elif action=='backup':
            backup_copy(d)
        else:
            header=scope_header(d)
            if action in ('queue','batches'):
                header['scope']=args.scope or 'all'
            report(header)
            if action == 'categories':
                return list_categories(d, args)
            if action == 'rules':
                return list_rules(d, args)
            if action == 'accounts':
                return list_accounts(d, args, books)
            if action == 'claims':
                return list_claims(d, args)
            category_ids = {n['id'] for n in category_rows(d, args.category_id)} if args.category_id else None
            limit = (None if args.details or action=='batches' else 30) if args.limit is None else max(0,args.limit)
            if action=='batches':
                items=d['batches']
            else:
                items=loan_rows(d) if action == 'loans' else query_rows(d, action)
            count=0
            remaining=0
            for r in sorted(items,key=lambda r:(r['date'],r.get('time','')),reverse=True):
                if args.scope and args.scope!=r.get('scope'):continue
                if args.id and args.id!=str(r['id']):continue
                if args.transfer_id and args.transfer_id!=r.get('transferId'):continue
                if args.month and not r['date'].startswith(args.month):continue
                if args.account and canonical_account(args.account) not in (
                        canonical_account(name) for name in (r.get('account'),r.get('toAccount')) if name):continue
                if args.source and args.source!=r['source']:continue
                if args.purpose and args.purpose!=r.get('purpose'):continue
                if not in_books(r, books):continue
                if args.company and args.company!=r.get('company'):continue
                if category_ids is not None and r.get('categoryId') not in category_ids:continue
                if action=='queue' and args.state and args.state not in (r['status'],r.get('reviewStatus')):continue
                if args.issues and (r.get('status')!='待审核' or not r.get('issues')):continue
                if args.incomplete:
                    from accounting import missing_details
                    missing = missing_details({'类型':r['kind'],'支出用途':r.get('purpose'),'账户':r.get('account'),
                                               '转出账户':r.get('account'),'转入账户':r.get('toAccount')})
                    if not missing:continue
                    r={**r,'missing':missing}
                if action=='batches' and not args.details:
                    r={k:v for k,v in r.items() if k!='ids'}
                if action=='loans':
                    if args.state and args.state!=r['state']:continue
                    if args.owner and args.owner not in (r['fromOwner'],r['toOwner']):continue
                if args.search and args.search not in compact(r):continue
                count+=1
                if action=='loans':
                    remaining+=r['remaining']
                if limit is None or count<=limit:report(r)
            totals={'matched':count,'displayed':count if limit is None else min(count,limit)}
            if action=='loans':
                totals['remaining']=remaining
            report(totals)
    else:
        body=read_request()
        if not isinstance(body,dict) or type(body.get('revision')) is not int or body['revision']<1:
            raise RuntimeError('请先查询远端版本，缺少 revision。')
        if 'shareId' in body:
            raise RuntimeError('请仅用 --share 选择共享账本，不要在 JSON 里传 shareId。')
        if action == 'manage':
            check_manage(body)
        if action in ('preview', 'manual', 'review'):
            items = body.get('changes') if action == 'review' else [body.get('entry')]
            key = 'book' if action == 'review' else '账本'
            if not isinstance(items,list) or not items or not all(isinstance(item,dict) for item in items):
                raise RuntimeError('请检查 entry 或 changes 的格式。')
            if any(isinstance(item.get(key), list) for item in items):
                raise RuntimeError('每笔账单只能指定一个账本。')
            if action == 'review' and (body.get('scope','test')!='test' or
                                       any(item.get('scope','test')!='test' for item in items)):
                raise RuntimeError('review 仅用于测试库内的支付宝核对意见，不可处理正式导入。')
        if action == 'book':
            ids = body.get('ids')
            if (not valid_book_name(body.get('book')) or
                    not isinstance(ids, list) or not ids or
                    not all(isinstance(key, str) and key.strip() for key in ids) or len(set(ids)) != len(ids)):
                raise RuntimeError('请填写不重复的支出原单编号列表 ids 和目标账本名称 book。')
        if action == 'company' and (not isinstance(body.get('company'), str)
                                    or not isinstance(body.get('ids'), list) or not body['ids']):
            raise RuntimeError('请填写垫付原单编号列表 ids 和报销公司 company。仅在明确清除归属时传空字符串。')
        if action == 'classify' and (not isinstance(body.get('categoryId'), str) or not body['categoryId']
                                     or not isinstance(body.get('ids'), list) or not body['ids']
                                     or not all(isinstance(key, str) and key for key in body['ids'])):
            raise RuntimeError('请填写收支原单编号列表 ids 和目标分类编号 categoryId。')
        if action == 'category' and body.get('op') not in ('create','rename','move','delete'):
            raise RuntimeError('请选择分类操作 create、rename、move 或 delete。')
        remote=open_primary(share_id)
        if share_id:
            check_shared_entry(remote.call('data', retry=True), body)
        if action == 'account':
            body = prepare_account(remote.call('data', retry=True), body)
        if action in ('preview','manual'):
            preview = remote.call('preview', {'revision':body['revision'],'entry':body['entry']})
            if preview.get('revision') != body['revision']:
                raise RuntimeError('预览版本不一致，请刷新主库后重新核实。')
            if action == 'preview':
                return report(preview)
            if preview.get('duplicate') and body.get('confirmDuplicate') is not True:
                report(preview)
                raise RuntimeError('疑似重复，未保存。请核对原单，确认是另一笔后再传 confirmDuplicate 为 true。')
        result=remote.call(action,body)
        if result.get('ok') is not True or result.get('revision')!=body['revision']+1:
            raise RuntimeError('主库回执未确认，请刷新核对，勿重复提交。')
        report({k:result[k] for k in ('ok','revision','id','shareId') if k in result})
        try:
            d=remote.call('data',retry=True)
            if d['revision']<result['revision']:
                raise RuntimeError('远端已提交，请核对读回状态，勿重复提交。')
            if action == 'company':
                verify_company(d, body)
            if action == 'manage':
                verify_manage(d, body, result)
            if action == 'account':
                verify_account(d, body)
            if action == 'manual':
                verify_manual(d, body['entry'], result['id'])
            if action == 'review':
                verify_review(d, body)
            if action in ('book', 'manual', 'review'):
                verify_books(d, action, body, result)
            if action in ('category', 'classify', 'manual', 'review'):
                verify_categories(d, action, body, result)
            if action == 'rule':
                verify_rule(d, body, result)
        except Exception as exc:
            if isinstance(exc, RuntimeError) and '勿重复提交' in str(exc):
                raise
            raise RuntimeError('Supabase 已保存，读回验证未完成，请刷新核实，勿重复提交。') from None
        try:
            backup_copy(d)
        except Exception:
            selector = ' --share ' + share_id if share_id else ''
            raise RuntimeError(f'Supabase 已保存，备份失败。请运行 ledger.py remote backup{selector}，勿重复提交。') from None


if __name__=='__main__':
    try:
        main()
    except Exception as err:
        report({'failed':str(err)[:140] if isinstance(err,RuntimeError) else type(err).__name__})
        sys.exit(1)
