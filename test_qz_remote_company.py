"""Synthetic CLI tests. No credentials, site requests, local books or files."""
import sys
import unittest
from unittest.mock import call, patch

import ledger
import qz_remote


class RemoteCompanyTest(unittest.TestCase):
    def setUp(self):
        self.remote = self.enterContext(patch.object(qz_remote, 'open_primary')).return_value
        self.backup = self.enterContext(patch.object(qz_remote, 'backup_copy'))
        self.prompt = self.enterContext(patch.object(qz_remote, 'read_request'))
        self.reports = []
        self.enterContext(patch.object(qz_remote, 'report', self.reports.append))
        base = dict(date='2025-01-10', time='', kind='支出', purpose='公司代报销', project='同一项目')
        self.data = dict(revision=5, ledger=[
            dict(base, id='a', company='甲公司'),
            dict(base, id='b', company='乙公司'),
            dict(base, id='c'),
            dict(base, id='p', purpose='个人日常支出'),
            dict(base, id='r', kind='退款', original='a', date='2025-02-01', company='旧公司'),
            dict(base, id='t', kind='报销回款', original='a', date='2025-02-02', purpose=''),
            dict(base, id='u', kind='退款', original='c', date='2025-02-03'),
        ])
        self.remote.call.return_value = self.data

    def cli(self, *args, body=None):
        self.prompt.return_value = body
        with patch.object(sys, 'argv', ['ledger.py', 'remote', *args]):
            ledger.main()
        return [r for r in self.reports if 'id' in r]

    def test_show_follows_parent_across_months_without_mutating_source(self):
        rows = self.cli('show', '--company', '甲公司', '--month', '2025-02', '--purpose', '公司代报销')
        self.assertEqual([(r['id'], r['company']) for r in rows], [('t', '甲公司'), ('r', '甲公司')])
        self.assertEqual(self.data['ledger'][4]['company'], '旧公司')
        self.assertEqual(self.reports[-1]['matched'], 2)
        self.backup.assert_not_called()

    def test_unassigned_only_includes_advances_and_linked_credits(self):
        rows = self.cli('show', '--company', '待确认')
        self.assertEqual([(r['id'], r['company']) for r in rows], [('u', '待确认'), ('c', '待确认')])

    def test_queue_respects_source_and_scope(self):
        item = dict(id=7, date='2025-03-01', time='', status='待审核', source='支付宝导入')
        self.data['imports'] = [dict(item, scope='test'), dict(item, scope='live'),
                                dict(item, scope='test', source='微信导入')]
        edit = dict(purpose='公司代报销', company='乙公司', status='已标记')
        self.data['review'] = {'notes': {'7': {'edit': edit}}}
        rows = self.cli('queue', '--company', '乙公司', '--state', '已标记')
        self.assertEqual([(r['scope'], r['source']) for r in rows], [('test', '支付宝导入')])

    def test_explicit_write_checks_and_backs_up_batch_including_credits(self):
        for company in ('测试公司', ''):
            body = dict(revision=4, ids=['a', 'c'], company=company)
            for row in self.data['ledger']:
                if row.get('original') in body['ids'] or row['id'] in body['ids']:
                    row['company'] = company
            self.remote.call.side_effect = [dict(ok=True, revision=5), self.data]
            self.cli('company', '--write', body=body)
            self.assertEqual(self.remote.call.call_args_list[-2:],
                             [call('company', body), call('data', retry=True)])
            self.backup.assert_called_once_with(self.data)
            self.backup.reset_mock()

    def test_missing_company_or_write_flag_never_submits(self):
        with self.assertRaisesRegex(ValueError, 'write'):
            self.cli('company', body=dict(revision=4, ids=['a'], company='测试公司'))
        with self.assertRaisesRegex(ValueError, 'company'):
            self.cli('company', '--write', body=dict(revision=4, ids=['a']))
        self.remote.call.assert_not_called()

    def test_stale_linked_row_is_reported_without_retrying_write(self):
        self.remote.call.side_effect = [dict(ok=True, revision=5), self.data]
        with self.assertRaisesRegex(ValueError, '勿重复提交'):
            self.cli('company', '--write', body=dict(revision=4, ids=['a'], company='甲公司'))
        self.assertEqual(self.remote.call.call_count, 2)
        self.backup.assert_not_called()
