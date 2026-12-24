"""Local reader -> cloud import request tests with synthetic rows only."""
import hashlib
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import call, patch

from openpyxl import Workbook

import ledger
import qz_remote as remote
from wechat_reader import HEADERS


def make_book(folder):
    path = Path(folder) / 'synthetic-wechat.xlsx'
    book = Workbook()
    sheet = book.active
    sheet.title = 'Sheet1'
    sheet.append(HEADERS)
    sheet.append(['2026-12-01 10:00:00', '商户消费', '测试商店', '测试商品', '支出', '12.50',
                  '零钱', '支付成功', 'TXN-ONE', 'M-1', '/'])
    sheet.append(['2026-12-02 11:20:30', '微信红包', '张三', '/', '收入', '8.00',
                  '/', '已存入零钱', 'TXN-TWO', 'M-2', '/'])
    book.save(path)
    return path


class RemoteImportTest(unittest.TestCase):
    def setUp(self):
        self.temp = self.enterContext(TemporaryDirectory())
        self.file = make_book(self.temp)
        self.service = self.enterContext(patch.object(remote, 'open_primary')).return_value
        self.backup = self.enterContext(patch.object(remote, 'backup_copy'))
        self.output = []
        self.enterContext(patch.object(remote, 'report', self.output.append))
        self.before = dict(revision=5, imports=[], batches=[])
        self.after = None
        self.body = None

        def call(route, body=None, retry=False):
            if route == 'data':
                return self.before if self.after is None else self.after
            if route == 'import':
                self.body = body
                ids = list(range(587, 587 + len(body['rows'])))
                records = [{**row, 'id': key, 'batch': 'WX-0002', 'scope': 'live', 'source': body['source'],
                            'status': '待审核', 'links': [], 'posted': []}
                           for key, row in zip(ids, body['rows'])]
                batch = dict(id='WX-0002', date='2026-12-23 23:10', added=len(ids), scope='live',
                             total=len(ids), source=body['source'], ids=ids)
                self.after = dict(revision=6, imports=records, batches=[batch])
                return dict(ok=True, revision=6, batch='WX-0002', ids=ids,
                            added=len(ids), total=len(ids), duplicates=0)
            raise AssertionError(route)

        self.service.call.side_effect = call

    def run_cli(self, *args):
        self.output.clear()
        with patch.object(sys, 'argv', ['ledger.py', 'remote', *args]):
            ledger.main()
        return self.output.copy()

    def test_dry_run_only_reads_and_reports_counts_in_cents(self):
        out = self.run_cli('import', '--file', str(self.file))
        self.assertEqual(self.service.call.call_args_list, [call('data', retry=True)])
        self.assertEqual(out[-1]['total'], 2)
        self.assertEqual(out[-1]['kinds'], {'支出': 1, '收入': 1})
        self.assertEqual(out[-1]['amounts'], {'支出': 1250, '收入': 800})
        self.assertFalse(out[-1]['saved'])
        self.backup.assert_not_called()

    def test_write_sends_normalized_pending_rows_and_verifies_readback(self):
        out = self.run_cli('import', '--file', str(self.file), '--write')
        self.assertEqual(self.body['revision'], 5)
        self.assertEqual((self.body['source'], self.body['scope']), ('微信导入', 'live'))
        first, second = self.body['rows']
        self.assertEqual((first['row'], first['date'], first['time'], first['kind'], first['amount']),
                         (2, '2026-12-01', '10:00:00', '支出', 1250))
        self.assertEqual((first['party'], first['product'], first['state'], first['account']),
                         ('测试商店', '测试商品', '支付成功', '微信零钱'))
        self.assertEqual(first['tradeHash'], hashlib.sha256(b'\xe5\xbe\xae\xe4\xbf\xa1\xe5\xaf\xbc\xe5\x85\xa5\nTXN-ONE').hexdigest())
        self.assertEqual(second['account'], '')
        self.assertIn('红包收入', second['suggestion'])
        self.assertEqual(out[-1]['batch'], 'WX-0002')
        self.assertTrue(out[-1]['ok'])
        self.assertEqual(self.service.call.call_args_list[0], call('data', retry=True))
        self.assertEqual(self.service.call.call_args_list[1], call('import', self.body))
        self.backup.assert_called_once_with(self.after)

    def test_write_readback_mismatch_is_not_reported_as_success(self):
        self.before = dict(revision=5, imports=[], batches=[])
        # Fake a saved row whose status was not pending.
        original = self.service.call.side_effect
        def call(route, body=None, retry=False):
            result = original(route, body, retry)
            if route == 'import':
                self.after['imports'][0]['status'] = '已入账'
            return result
        self.service.call.side_effect = call
        with self.assertRaisesRegex(ValueError, '勿重复提交'):
            self.run_cli('import', '--file', str(self.file), '--write')
        self.assertEqual(self.backup.call_count, 0)

    def test_missing_or_unsupported_file_does_not_contact_server(self):
        with self.assertRaisesRegex(ValueError, '找不到'):
            self.run_cli('import', '--file', str(Path(self.temp) / 'missing.xlsx'))
        with self.assertRaisesRegex(ValueError, '支持'):
            self.run_cli('import', '--file', __file__)
        self.service.call.assert_not_called()


if __name__ == '__main__':
    unittest.main()
