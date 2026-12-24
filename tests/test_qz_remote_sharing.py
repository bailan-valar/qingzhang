"""Exercise the dialogue CLI and transport together using synthetic snapshots only."""
from copy import deepcopy
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from uuid import uuid4

import ledger
import qz_remote as remote
import qz_supabase as client
from tests.test_qz_supabase import Reply, binding


class SharingTest(TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(ledger, 'HOME', self.home))
        self.cfg = binding()
        self.enterContext(patch.object(client, '_read_credential', return_value='synthetic'))
        self.http = Mock()
        self.enterContext(patch.object(client.urllib.request, 'build_opener', return_value=self.http))
        (self.home / 'remote-primary.json').write_text(json.dumps(self.cfg))
        self.read = self.enterContext(patch.object(remote, 'read_request'))
        self.out = []
        self.enterContext(patch.object(remote, 'report', self.out.append))
        self.custom = dict(id=str(uuid4()), name='出游', purpose='家庭共同开支', role='owner', members=[])
        self.shared = dict(id=str(uuid4()), name='出游', purpose='个人日常支出', role='editor', ownerCode=str(uuid4()))
        self.scope = ['--share', self.shared['id']]
        self.data = dict(revision=4, ledger=[], accountBases=[], accountPrefs=[], categories=[], imports=[],
                         review={'notes': {}}, batches=[], memberCode=str(uuid4()),
                         accountEmail='example@example.invalid', sharedBooks=[self.shared],
                         books=[*remote.catalog({}), self.custom])
        self.view = dict(self.data, revision=1, shareId=self.shared['id'], books=[self.shared],
                         categories=[dict(id='in', name='其他收入', parentId='', kind='收入'),
                                     dict(id='ex', name='其他', parentId='', kind='支出')],
                         accountPrefs=[dict(name='模拟现金', book='出游')])
        self.bill = dict(id='A', date='2025-01-01', kind='支出', book='出游', purpose='家庭共同开支', amount=300,
                         account='模拟现金', memo='示例')
        self.entry = {'类型':'收入', '日期':'2025-01-01', '账本':'出游', '账户':'模拟现金',
                      '备注':'示例', '金额':'3', '分类编号':'in'}
        self.receipt = dict(self.bill, kind='收入', purpose='', categoryId='in', categoryPath=['其他收入'])
        self.preview = dict(revision=1, shareId=self.shared['id'])
        self.saved = dict(self.preview, ok=True, revision=2, id='A')
        self.after = dict(self.view, revision=2, ledger=[self.receipt])

    def call(self, *args, replies=(), body=None):
        self.out.clear()
        self.read.return_value = body
        self.http.open.reset_mock()
        self.http.open.side_effect = [Reply(self.cfg, r) if isinstance(r, dict) else r for r in replies]
        ledger.main(['remote', *args])
        return self.out.copy()

    def requests(self):
        return [json.loads(call.args[0].data) for call in self.http.open.call_args_list]

    def test_catalog_and_legacy_fallback_are_distinct_and_private(self):
        result, = self.call('books', replies=[self.data])
        self.assertEqual(result['memberCode'], self.data['memberCode'])
        self.assertNotIn(self.cfg['owner_id'], str(result))
        self.assertEqual(result['sharedBooks'], [self.shared])
        self.assertEqual(result['books'][-1], self.custom)
        self.assertTrue(result['managementAvailable'])
        self.assertNotIn('accountEmail', result)
        self.assertNotIn('ledger', result)
        self.assertEqual(self.requests(), [dict(action='data', payload={})])
        old = {k:v for k,v in self.data.items() if k not in ('books', 'memberCode', 'sharedBooks')}
        result, = self.call('books', replies=[old])
        self.assertFalse(result['managementAvailable'])
        self.assertEqual([b['name'] for b in result['books']], list(remote.BOOKS))

    def test_create_rename_delete_grant_update_revoke_and_readback(self):
        key = self.custom['id']
        member = dict(code=str(uuid4()), alias='测试成员', role='viewer')
        operations = [
            (dict(op='create', name='出游', purpose='家庭共同开支'), self.custom),
            (dict(op='rename', id=key, name='旅行'), dict(self.custom, name='旅行')),
            (dict(op='delete', id=key), None),
            (dict(op='grant', id=key, **member), dict(self.custom, members=[member])),
            (dict(op='grant', id=key, **dict(member, role='editor')),
             dict(self.custom, members=[dict(member, role='editor')])),
            (dict(op='revoke', id=key, code=member['code']), self.custom),
        ]
        for op, expected in operations:
            body = dict(op, revision=4)
            after = dict(self.data, revision=5, books=remote.catalog({}) + ([expected] if expected else []))
            result = self.call('manage', '--write', body=body, replies=[dict(ok=True, revision=5, id=key), after])
            self.assertEqual(self.requests(), [dict(action='manage', payload=body), dict(action='data', payload={})])
            backup = json.loads(Path(result[-1]['backup']).read_text('utf-8'))
            self.assertEqual(backup['books'], after['books'])
            self.assertNotIn('sharedBooks', backup)
            self.assertNotIn('accountEmail', backup)
        with self.assertRaisesRegex(ValueError, '勿重复提交'):
            self.call('manage', '--write', body=dict(operations[3][0], revision=4),
                      replies=[dict(ok=True, revision=5, id=key), dict(self.data, revision=5)])
        self.assertEqual(self.http.open.call_count, 2)
        self.assertEqual(len(list(self.home.rglob('青账-*.json'))), len(operations))

    def test_malformed_or_implicit_management_requests_never_submit(self):
        grant = dict(revision=4, op='grant', code=str(uuid4()), alias='示例', role='editor', id='family')
        create = dict(revision=4, op='create', purpose='个人日常支出', name='旅行')
        for invalid in [dict(grant, role='owner'), dict(grant, alias=''), dict(grant, code='invalid'),
                        dict(grant, shareId=self.shared['id']), dict(grant, extra='x'),
                        dict(create, purpose='公司代报销'), dict(create, name='个人支出'),
                        dict(create, name='a\u200bb'), dict(create, name='x'*25),
                        dict(revision=4, op='delete', id='personal')]:
            with self.assertRaises(ValueError):
                self.call('manage', '--write', body=invalid)
            self.http.open.assert_not_called()
        with self.assertRaisesRegex(ValueError, 'write'):
            self.call('manage', body=create)
        self.http.open.assert_not_called()

    def test_dynamic_book_filters_inherit_refunds_and_keep_explicit_income(self):
        expense = dict(self.bill, id='B')
        credit = dict(self.bill, id='C', kind='退款', original='B', date='2025-03-01', book='个人支出')
        global_income = dict(self.receipt, id='D', book='')
        other = dict(expense, id='E', book='家庭共同开支')
        data = dict(self.data, ledger=[self.receipt, expense, credit, global_income, other])
        rows = self.call('show', '--book', '出游', replies=[data])[1:-1]
        self.assertEqual([r['id'] for r in rows], ['C', 'A', 'B'])
        self.assertEqual(rows[0]['book'], '出游')
        rows = self.call('show', '--book', '出游', '--book', '家庭共同开支', replies=[data])[1:-1]
        self.assertEqual([r['id'] for r in rows], ['C', 'A', 'B', 'E'])
        with self.assertRaisesRegex(ValueError, '没有该账本'):
            self.call('show', '--book', '旧名称', replies=[data])
        self.call('book', '--write', body=dict(revision=4, book='出游', ids=['B']),
                  replies=[dict(ok=True, revision=5), dict(data, revision=5, ledger=[expense, dict(credit, book='出游')])])

    def test_dynamic_accounts_reviews_and_transfers(self):
        pref = dict(name='模拟现金', ownerType='本人', group='个人资产', book='出游')
        self.assertEqual(remote.prepare_account(self.data, dict(pref, revision=4))['book'], '出游')
        note = dict(edit=dict(status='待查', book='出游', purpose='家庭共同开支'))
        item = dict(id=1, scope='test', source='支付宝导入', date='2025-01-01', status='待审核')
        data = dict(self.data, imports=[item], review={'notes':{'1':note}})
        self.assertEqual(self.call('queue', '--scope', 'test', '--book', '出游', replies=[data])[1]['book'], '出游')
        self.call('review', '--write', body=dict(revision=4, changes=[dict(id=1, status='待查', book='出游')]),
                  replies=[dict(ok=True, revision=5), dict(data, revision=5)])
        loan = dict(self.bill, kind='转账', transferMode='借款', transferId='A', toAccount='模拟账户',
                    fromBook='出游', toBook='个人支出', fromOwner='本人', toOwner='甲')
        data = dict(data, ledger=[loan], accountPrefs=[
            dict(name='模拟现金', ownerType='本人', book='出游'),
            dict(name='模拟账户', ownerType='他人', owner='甲', book='个人支出'),
        ])
        transfer = {'类型':'转账', '日期':loan['date'], '转账性质':'借款', '金额':'3', '转出账户':'模拟现金', '转入账户':'模拟账户'}
        remote.verify_transfer(data, transfer, 'A')
        self.assertEqual(self.call('loans', '--book', '出游', replies=[data])[1]['remaining'], 300)

    def test_editor_income_binds_all_four_requests_and_separate_backup(self):
        body = dict(revision=1, entry=self.entry)
        out = self.call('manual', '--write', *self.scope, body=body,
                        replies=[self.view, self.preview, self.saved, self.after])
        payload = dict(shareId=self.shared['id'])
        self.assertEqual(self.requests(), [
            dict(action='data', payload=payload), dict(action='preview', payload={**payload, **body}),
            dict(action='manual', payload={**payload, **body}), dict(action='data', payload=payload)])
        self.assertTrue(all(req.args[0].get_header('X-qingzhang-expected-owner') == self.cfg['owner_id']
                            for req in self.http.open.call_args_list))
        path = Path(out[-1]['backup'])
        self.assertEqual(path.parent, self.home / 'Supabase主库备份' / '共享账本' / self.shared['id'])
        self.assertEqual(json.loads(path.read_text('utf-8'))['shareId'], self.shared['id'])
        header, row, _ = self.call('show', *self.scope, replies=[self.after])
        self.assertEqual((header['role'], header['shareId'], row['kind']), ('editor', self.shared['id'], '收入'))
        with self.assertRaisesRegex(ValueError, '版本'):
            self.call('show', replies=[dict(self.data, revision=1)])

    def test_shared_viewer_may_read_but_cannot_preview_or_submit(self):
        view = dict(self.view, books=[dict(self.shared, role='viewer')],
                    ledger=[dict(self.bill, account='历史账户', purpose='个人日常支出')])
        self.assertEqual(self.call('accounts', *self.scope, replies=[view])[1:-1], view['accountPrefs'])
        self.assertEqual(self.call('status', *self.scope, replies=[view])[0]['role'], 'viewer')
        cases = [(view, self.entry), (self.view, dict(self.entry, 账户='历史账户')),
                 (self.view, dict(self.entry, 分类编号='ex')), (self.view, dict(self.entry, 支出用途='公司代报销')),
                 (self.view, dict(self.entry, 账本='个人支出')), (self.view, dict(self.entry, 类型='转账')),
                 (self.view, dict(类型='退款', 原单='其他', 账户='模拟现金'))]
        for data, entry in cases:
            for args in [('preview',), ('manual', '--write')]:
                with self.assertRaises(ValueError):
                    self.call(*args, *self.scope, body=dict(revision=1, entry=entry), replies=[data])
                self.assertEqual(self.requests(), [dict(action='data', payload=dict(shareId=self.shared['id']))])

    def test_shared_expense_and_refund_cannot_fall_back_to_personal_book(self):
        expense = dict(self.bill, purpose=self.shared['purpose'], categoryId='ex', categoryPath=['其他'])
        entry = dict(self.entry, 类型='支出', 分类编号='ex')
        self.call('manual', '--write', *self.scope, body=dict(revision=1, entry=entry),
                  replies=[self.view, self.preview, self.saved, dict(self.after, ledger=[expense])])
        view = dict(self.view, ledger=[expense])
        refund = dict(expense, kind='退款', original='A', id='R')
        req = dict(revision=1, entry=dict(类型='退款', 账户='模拟现金', 原单='A', 金额='3'))
        prior = [view, self.preview, dict(self.saved, id='R')]
        self.call('manual', '--write', *self.scope, body=req,
                  replies=[*prior, dict(self.after, ledger=[expense, refund])])
        with self.assertRaisesRegex(ValueError, '勿重复提交'):
            self.call('manual', '--write', *self.scope, body=req,
                      replies=[*prior, dict(self.after, ledger=[expense, dict(refund, book='个人支出')])])

    def test_share_selector_is_explicit_and_singular(self):
        for args in [('books', '--share', 'invalid'), ('show', *self.scope, *self.scope),
                     ('manage', '--write', *self.scope), ('review', '--write', *self.scope), ('queue', *self.scope)]:
            with patch('sys.stderr'), self.assertRaises(SystemExit):
                self.call(*args)
            self.http.open.assert_not_called()
        with self.assertRaisesRegex(ValueError, '--share'):
            self.call('manual', '--write', body=dict(revision=4, entry=self.entry, shareId=self.shared['id']))
        self.http.open.assert_not_called()

    def test_scope_mismatch_or_stale_readback_never_falls_back_or_replays(self):
        for i in range(4):
            replies = deepcopy([self.view, self.preview, self.saved, self.after])
            replies[i]['shareId'] = str(uuid4())
            with self.assertRaisesRegex(ValueError, '范围|勿重复提交'):
                self.call('manual', '--write', *self.scope, body=dict(revision=1, entry=self.entry), replies=replies)
            self.assertEqual(self.http.open.call_count, i+1)
        with self.assertRaisesRegex(ValueError, '勿重复提交'):
            self.call('manual', '--write', *self.scope, body=dict(revision=1, entry=self.entry),
                      replies=[self.view, self.preview, self.saved, self.view])
        for data in [self.data, dict(self.view, books=self.data['books']), dict(self.view, accountBases=[{}])]:
            with self.assertRaisesRegex(ValueError, '范围'):
                self.call('show', *self.scope, replies=[data])
            self.assertFalse(self.out)
        with self.assertRaisesRegex(ValueError, '撤销'):
            self.call('show', *self.scope, replies=[HTTPError('example.invalid',404,'',{},BytesIO())])
        self.assertEqual(self.http.open.call_count, 1)
        self.assertFalse(list(self.home.rglob('青账-*.json')))
