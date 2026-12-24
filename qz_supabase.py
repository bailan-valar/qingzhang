"""Device-bound client of the independent Qingzhang app. No database administrator key."""
from __future__ import annotations

import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import time
import urllib.error
import urllib.request
from uuid import UUID

_ACTIONS = frozenset(('data', 'preview', 'manual', 'review', 'account', 'company', 'category', 'classify', 'book', 'manage', 'import', 'rule', 'claim', 'bearer'))
_BINDING = ('provider', 'project_id', 'owner_id', 'device_id')
_BAD_PROFILE = '青账 Supabase 主库配置或设备凭据不可用。请核对绑定，不会回退到旧库。'
_UNCERTAIN = '未确认保存结果。请先查 Supabase 主库核实，勿重复提交。'
_NO_ACCESS = 'Supabase 未授权此设备访问该账本，请核对账号或设备授权。'


def _binding(config):
    try:
        fields = {k:config[k] for k in _BINDING}
        if fields['provider'] != 'supabase' or not re.fullmatch(r'[a-z0-9]{20}', fields['project_id']):
            raise ValueError()
        for key in ('owner_id', 'device_id'):
            if str(UUID(fields[key])) != fields[key]:
                raise ValueError()
        return fields
    except (AttributeError, KeyError, ValueError, TypeError):
        raise RuntimeError(_BAD_PROFILE) from None


def _device_file(config):
    # Only the validated UUID selects a file. No URL or path is read from a user request.
    base = Path(os.environ['LOCALAPPDATA'])/'Qingzhang'
    return base/('dialog-device-'+_binding(config)['device_id']+'.dpapi')


def _read_credential(config):
    try:
        import win32crypt
        sealed = _device_file(config).read_bytes()
        _, data = win32crypt.CryptUnprotectData(sealed, None, None, None, 1)
        item = json.loads(data)
        if (_binding(item) != _binding(config) or
                not re.fullmatch(r'qzd_[a-zA-Z0-9_-]{43}', item['token'])):
            raise ValueError()
        return item['token']
    except Exception:
        raise RuntimeError(_BAD_PROFILE) from None


def provision(config):
    """For provisioning only. Return the verifier, never the actual credential."""
    import win32crypt
    binding = _binding(config)
    token = 'qzd_' + secrets.token_urlsafe(32)
    record = json.dumps({**binding, 'token':token}).encode('ascii')
    sealed = win32crypt.CryptProtectData(record, 'Qingzhang device', None, None, None, 1)
    dest = _device_file(binding)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with dest.open('xb') as f:
        f.write(sealed)
        f.flush()
        os.fsync(f.fileno())
    if not secrets.compare_digest(_read_credential(binding), token):
        raise RuntimeError(_BAD_PROFILE)
    return hashlib.sha256(token.encode('ascii')).hexdigest()


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise RuntimeError('拒绝将青账请求重定向到其他地址。')


def _check_shared_snapshot(data, share_id):
    """Reject a mixed projection before it can be displayed or backed up."""
    books = data.get('books')
    error = '共享账本范围与请求不符，已停止。'
    if (not isinstance(books, list) or len(books) != 1 or not isinstance(books[0], dict)
            or books[0].get('id') != share_id or books[0].get('role') not in ('editor', 'viewer')
            or data['imports'] or data['batches'] or data['accountBases'] or data['review']['notes']):
        raise RuntimeError(error)
    name = books[0].get('name')
    if (not isinstance(name, str) or not name
            or any(not isinstance(p, dict) or set(p) != {'name', 'book'} or p['book'] != name
                   for p in data['accountPrefs'])
            or any(not isinstance(r, dict) or r.get('book') != name or r.get('purpose') == '公司代报销'
                   or r.get('kind') not in ('收入', '支出', '退款') for r in data['ledger'])):
        raise RuntimeError(error)


class Dialog:
    def __init__(self, config, *, share_id=None):
        cfg = _binding(config)
        # Bind one client to one view. A shared view still authenticates the
        # device owner and has its own revision sequence, unrelated to theirs.
        if share_id is not None and (not isinstance(share_id, str) or
                not re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', share_id)):
            raise RuntimeError('共享编号无效，请用 remote books 核对。')
        self._share_id = share_id
        self._token = _read_credential(cfg)
        self._owner = cfg['owner_id']
        self._url = 'https://' + cfg['project_id'] + '.supabase.co/functions/v1/qz-dialog'
        self._http = urllib.request.build_opener(_NoRedirect())
        self._floor = config.get('initial_revision', 1) if share_id is None else 1
        if type(self._floor) is not int or self._floor < 1:
            raise RuntimeError(_BAD_PROFILE)

    def call(self, route, body=None, retry=False):
        if route not in _ACTIONS or (route == 'data' and body is not None):
            raise RuntimeError('不支持该青账操作。')
        if isinstance(body, dict) and 'shareId' in body:
            raise RuntimeError('请仅用 --share 选择共享账本。')
        if self._share_id and route not in ('data', 'preview', 'manual'):
            raise RuntimeError('共享账本不支持该操作。')
        writing = route not in ('data', 'preview')
        if route != 'data' and (not isinstance(body,dict) or type(body.get('revision')) is not int
                                or body['revision'] < self._floor):
            raise RuntimeError('请先查询最新 Supabase 版本。')
        fields = dict(body or {})
        if self._share_id:
            fields['shareId'] = self._share_id
        payload = json.dumps({'action':route, 'payload':fields},
                             ensure_ascii=False, allow_nan=False, separators=(',',':')).encode('utf-8')
        if len(payload)>2_500_000:
            raise RuntimeError('青账请求过大，请分批核对。')
        req = urllib.request.Request(self._url, data=payload, headers={
            'Authorization':'Bearer '+self._token, 'X-Qingzhang-Expected-Owner':self._owner,
            'Accept':'application/json', 'Content-Type':'application/json', 'Cache-Control':'no-store'})
        # A timed-out mutation may already have committed. Never replay a write.
        tries = 3 if retry and not writing else 1
        for attempt in range(tries):
            try:
                with self._http.open(req, timeout=55) as r:
                    if r.headers.get('X-Qingzhang-Owner') != self._owner:
                        raise RuntimeError(_UNCERTAIN if writing else _NO_ACCESS)
                    if r.status != 200 or r.headers.get_content_type() != 'application/json':
                        raise RuntimeError(_UNCERTAIN if writing else '账本响应异常。')
                    obj = json.load(r)
                if not isinstance(obj, dict) or type(obj.get('revision')) is not int or obj['revision'] < self._floor:
                    raise RuntimeError(_UNCERTAIN if writing else '主库版本或返回内容不符。')
                if obj.get('shareId') != self._share_id:
                    raise RuntimeError(_UNCERTAIN if writing else '账本范围与请求不符，已停止。')
                if writing and (obj.get('ok') is not True or obj['revision'] != body['revision'] + 1):
                    raise RuntimeError(_UNCERTAIN)
                if route=='data':
                    if (not all(isinstance(obj.get(key),list) for key in
                                ('ledger','imports','batches','accountBases','accountPrefs','categories'))
                         or not isinstance(obj.get('review'),dict) or not isinstance(obj['review'].get('notes'),dict)):
                        raise RuntimeError('主库返回内容不完整。')
                    if self._share_id:
                        _check_shared_snapshot(obj, self._share_id)
                    obj.pop('accountEmail', None)
                if route=='preview' and obj['revision'] != body['revision']:
                    raise RuntimeError('预览版本不符，请刷新后重新核实。')
                self._floor = obj['revision']
                return obj
            except urllib.error.HTTPError as err:
                with err:
                    if err.code in (401,403):
                        raise RuntimeError(_NO_ACCESS) from None
                    if err.code == 404 and self._share_id:
                        raise RuntimeError('共享账本不存在或授权已撤销，请重新查询 remote books。') from None
                    if err.code==409:
                        raise RuntimeError('账本已更新，请重新读取版本、核实并预览。') from None
                    if err.code==400:
                        msg='请检查账本操作参数。'
                        try:
                            data=json.loads(err.read(4096))
                            if isinstance(data,dict) and data.get('code')=='validation' and isinstance(data.get('error'),str):
                                msg=data['error'][:180]
                        except (ValueError, OSError, http.client.HTTPException):
                            pass
                        raise RuntimeError(msg) from None
                    if err.code not in (429,502,503,504) or attempt+1 == tries:
                        raise RuntimeError(_UNCERTAIN if writing else f'Supabase 请求失败（HTTP {err.code}）。') from None
            except (ValueError, OSError, http.client.HTTPException):
                if attempt+1 == tries:
                    raise RuntimeError(_UNCERTAIN if writing else '无法读取 Supabase 主库，请检查连接。') from None
            time.sleep(2**attempt)


def open_primary(*, share_id=None):
    import ledger
    try:
        config = json.loads((ledger.HOME/'remote-primary.json').read_text(encoding='utf-8-sig'))
    except (OSError,ValueError):
        raise RuntimeError(_BAD_PROFILE) from None
    return Dialog(config, share_id=share_id)
