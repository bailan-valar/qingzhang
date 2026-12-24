"""Simulated remote book commands. No credentials, network or real ledger files."""
from copy import deepcopy
import sys
import unittest
from unittest.mock import call, patch

import ledger
import qz_remote as remote


class RemoteBooksTest(unittest.TestCase):
    def setUp(self):
        self.service = self.enterContext(patch.object(remote, 'open_primary')).return_value
        self.backup = self.enterContext(patch.object(remote, 'backup_copy'))
        self.prompt = self.enterContext(patch.object(remote, 'read_request'))
        self.output = []
        self.enterContext(patch.object(remote, 'report', self.output.append))
        bill = dict(kind='支出', date='2025-01-02', time='', amount=7200, purpose='个人日常支出',
                    book='个人支出', categoryId='fun-ride', categoryPath=['娱乐', '出行'])
        self.data = dict(revision=5, categories=[
            dict(id='fun', parentId='', name='娱乐', kind='支出'),
            dict(id='fun-ride', parentId='fun', name='出行', kind='支出'),
            dict(id='ride', parentId='', name='出行', kind='支出')],
            ledger=[dict(bill, id='a'), dict(bill, id='b'),
                    dict(bill, id='r', kind='退款', date='2025-03-01', original='a'),
                    dict(bill, id='c', book='家庭共同开支', purpose='家庭共同开支'),
                    *[dict(id=str(i), kind=kind, purpose=purpose, date='2025-01-01', time='')
                      for i, (kind, purpose) in enumerate([('支出', '公司代报销'), ('收入', ''),
                                                          ('转账', ''), ('报销回款', '公司代报销')])]],
            review=dict(notes={'1': dict(edit=dict(status='待查', book='个人支出',
                                                  purpose='个人日常支出', categoryId='fun-ride'))},
                        warning=''))
        self.service.call.return_value = self.data

    def cli(self, *args, body=None):
        self.output.clear()
        self.prompt.return_value = body
        with patch.object(sys, 'argv', ['ledger.py', 'remote', *args]):
            ledger.main()
        return [row for row in self.output if 'id' in row]

    def test_filter_before_and_after_refund_follows_original(self):
        self.data['ledger'][2].update(book='家庭共同开支', purpose='家庭共同开支')
        for row in self.data['ledger'][4:]:
            row['book'] = '家庭共同开支'
        untouched = deepcopy(self.data)
        rows = self.cli('show', '--book', '个人支出', '--month', '2025-03', '--category-id', 'fun')
        self.assertEqual([(r['id'], r['book']) for r in rows], [('r', '个人支出')])
        self.assertEqual([r['id'] for r in self.cli('show', '--book', '家庭共同开支')], ['c'])
        self.assertEqual(self.data, untouched)
        self.backup.assert_not_called()

    def test_existing_purposes_and_no_guess_from_category(self):
        for row in self.data['ledger'][:4]:
            row.pop('book')
        self.data['ledger'][0]['purpose'] = remote.LEGACY_FUN
        self.data['ledger'][1]['purpose'] = ''
        self.assertEqual([r['id'] for r in self.cli('show', '--book', '个人支出')], ['r', 'a'])
        self.assertEqual([r['id'] for r in self.cli('show', '--book', '家庭共同开支')], ['c'])

    def test_multi_show_merges_once_before_limit_and_preserves_other_filters(self):
        books = ['--book', '家庭共同开支', '--book', '个人支出', '--book', '个人支出']
        self.data['ledger'][2].update(book='家庭共同开支', purpose='家庭共同开支')
        rows = self.cli('show', *books, '--limit', '3')
        self.assertEqual([r['id'] for r in rows], ['r', 'a', 'b'])
        self.assertEqual(rows[0]['book'], '个人支出')
        self.assertEqual(self.output[-1], {'matched': 4, 'displayed': 3})
        self.service.call.assert_called_once_with('data', retry=True)
        rows = self.cli('show', *books, '--month', '2025-01', '--category-id', 'fun')
        self.assertEqual([r['id'] for r in rows], ['a', 'b', 'c'])
        self.assertEqual(len(self.cli('show')), len(self.data['ledger']))
        self.backup.assert_not_called()

    def test_multi_queue_includes_only_explicitly_assigned_opinions(self):
        item = dict(scope='test', source='支付宝导入', date='2025-03-01', time='', status='待审核')
        self.data['imports'] = [dict(item, id=i) for i in (1, 2, 3, 4)]
        self.data['review']['notes'].update({
            '2': dict(edit=dict(status='待查', book='家庭共同开支')),
            '3': dict(edit=dict(status='待查', purpose='公司代报销')),
            '4': dict(edit=dict(status='待查', note='可能是个人支出')),
        })
        rows = self.cli('queue', '--book', '个人支出', '--book', '家庭共同开支',
                        '--book', '家庭共同开支', '--state', '待查')
        self.assertEqual([(r['id'], r['book']) for r in rows], [(1, '个人支出'), (2, '家庭共同开支')])
        self.assertEqual(self.output[-1], {'matched': 2, 'displayed': 2})
        self.backup.assert_not_called()

    def test_multi_book_rejected_for_writes_before_sending(self):
        books = ['个人支出', '家庭共同开支']
        for action in ('book', 'show', 'queue', 'review', 'manual'):
            with patch('sys.stderr'), self.assertRaises(SystemExit):
                self.cli(action, '--write', '--book', books[0], '--book', books[1])
        self.prompt.assert_not_called()
        for action, patch_body in [('book', dict(ids=['a'], book=books)), ('manual', dict(entry={'账本': books})),
                                   ('review', dict(changes=[dict(id=1, book=books)]))]:
            with self.assertRaisesRegex(ValueError, '账本'):
                self.cli(action, '--write', body=dict(revision=4, **patch_body))
        self.service.call.assert_not_called()
        self.backup.assert_not_called()

    def test_review_source_scope_no_guess_from_notes(self):
        item = dict(id=1, scope='test', source='支付宝导入', date='2025-03-01', time='', status='待审核',
                    book='个人支出')
        self.data['imports'] = [item, dict(item, id=2), dict(item, scope='live'), dict(item, source='微信导入')]
        self.data['review']['notes']['2'] = dict(edit=dict(status='待查', note='可能是个人支出'))
        rows = self.cli('queue', '--book', '个人支出', '--state', '待查')
        self.assertEqual([(r['scope'], r['source'], r['id']) for r in rows], [('test', '支付宝导入', 1)])
        self.backup.assert_not_called()

    def test_batch_checks_originals_credits_and_revision_then_backs_up(self):
        body = dict(revision=4, ids=['a', 'b'], book='个人支出')
        self.service.call.side_effect = [dict(ok=True, revision=5), self.data]
        self.cli('book', '--write', body=body)
        self.assertEqual(self.service.call.call_args_list, [call('book', body), call('data', retry=True)])
        self.backup.assert_called_once_with(self.data)

    def test_stale_refund_cannot_be_hidden_by_show_mapping(self):
        self.data['ledger'][2]['book'] = '家庭共同开支'
        self.service.call.side_effect = [dict(ok=True, revision=5), self.data]
        with self.assertRaisesRegex(ValueError, '勿重复提交'):
            self.cli('book', '--write', body=dict(revision=4, ids=['a'], book='个人支出'))
        self.assertEqual(self.service.call.call_count, 2)
        self.backup.assert_not_called()

    def test_reject_invalid_write_before_send(self):
        valid = dict(revision=4, ids=['a'], book='个人支出')
        for invalid in [dict(ids=[]), dict(ids=['a', 'a']), dict(ids='a'), dict(book='公司代报销'),
                        dict(book='个人娱乐')]:
            with self.assertRaisesRegex(ValueError, '目标账本'):
                self.cli('book', '--write', body={**valid, **invalid})
        with self.assertRaisesRegex(ValueError, 'write'):
            self.cli('book', body=valid)
        with self.assertRaisesRegex(ValueError, 'revision'):
            self.cli('book', '--write', body=dict(ids=['a'], book='个人支出'))
        self.service.call.assert_not_called()

    def test_review_and_manual_check_book(self):
        saved = dict(ok=True, revision=5)
        self.service.call.side_effect = [dict(revision=4), dict(saved, id='a'), self.data, saved, self.data, saved, self.data]
        self.cli('manual', '--write', body=dict(revision=4, entry={'账本': '个人支出', '分类编号': 'fun-ride'}))
        self.cli('review', '--write', body=dict(revision=4, changes=[dict(id=1, book='个人支出')]))
        with self.assertRaisesRegex(ValueError, '勿重复提交'):
            self.cli('review', '--write', body=dict(revision=4, changes=[dict(id=1, book='家庭共同开支')]))
        self.assertEqual(self.backup.call_count, 2)

    def test_legacy_manual_accepts_only_projected_entertainment_path(self):
        self.service.call.side_effect = [dict(revision=4), dict(ok=True, id='a', revision=5), self.data]
        self.cli('manual', '--write', body=dict(revision=4, entry={'支出用途': remote.LEGACY_FUN,
                                                                   '分类编号': 'ride'}))
        self.backup.assert_called_once_with(self.data)

    def test_proof_and_unrelated_data_still_required_for_migration(self):
        before = deepcopy(self.data)
        del before['categories']
        for r in before['ledger'][:4]:
            r.pop('book')
            r.pop('categoryId')
            r.pop('categoryPath')
        before['ledger'][0]['purpose'] = remote.LEGACY_FUN
        before['review']['notes']['1']['edit'] = dict(status='待查', purpose=remote.LEGACY_FUN, category='出行')
        rows = remote.record_set(before)
        self.assertTrue(remote.matches_migration(self.data, rows, True))
        self.assertFalse(remote.matches_migration(self.data, rows, False))
        for change in [dict(amount=123), dict(book='家庭共同开支'), dict(purpose='公司代报销')]:
            altered = deepcopy(self.data)
            altered['ledger'][0].update(change)
            self.assertFalse(remote.matches_migration(altered, rows, True))

    def test_review_readback_normalizes_like_server(self):
        note = {'edit': {'status': '已核对', 'purpose': '个人日常支出', 'book': '个人支出',
                         'note': '第一行\n第二行'}}
        data = {'review': {'notes': {'1': note}}}
        # purpose:'' + book is stored as the book's purpose by logic.mjs spendingPurpose.
        remote.verify_review(data, {'changes': [{'id': 1, 'status': '已核对', 'purpose': '',
                                                  'book': '个人支出'}]})
        # logic.mjs text() turns CRLF into LF before trimming.
        remote.verify_review(data, {'changes': [{'id': 1, 'status': '已核对', 'note': '第一行\r\n第二行'}]})
        with self.assertRaisesRegex(RuntimeError, '核对意见读回校验不一致'):
            remote.verify_review(data, {'changes': [{'id': 1, 'status': '已核对', 'purpose': '家庭共同开支'}]})
        with self.assertRaisesRegex(RuntimeError, '核对意见读回校验不一致'):
            remote.verify_review(data, {'changes': [{'id': 1, 'status': '已核对', 'note': '不同内容'}]})
        # An income review edit may carry a book without a spending purpose.
        data['imports'] = [{'id': 1, 'kind': '收入'}]
        data['review']['notes']['1']['edit']['purpose'] = ''
        remote.verify_books(data, 'review', {'changes': [{'id': 1, 'book': '个人支出'}]}, None)

    def test_credit_readback_follows_the_original_purpose_book_and_company(self):
        original = dict(id='o', kind='支出', purpose='公司代报销', amount=1000, net=1000,
                        outstanding=1000, company='甲', categoryId='ex', categoryPath=['其他'])
        saved = dict(id='c', kind='退款', date='2025-01-01', time='', amount=200, memo='示例退回',
                     account='现金', original='o', purpose='公司代报销', company='甲')
        data = dict(ledger=[original, saved])
        entry = dict(类型='退款', 日期='2025-01-01', 金额='2', 备注='示例退回', 账户='现金', 原单='o')
        remote.verify_manual(data, entry, 'c')
        for change in (dict(purpose='个人日常支出'), dict(company='乙'), dict(book='个人支出')):
            broken = deepcopy(data)
            broken['ledger'][1].update(change)
            with self.assertRaisesRegex(RuntimeError, '勿重复提交'):
                remote.verify_manual(broken, entry, 'c')
        original.update(purpose='个人日常支出', book='个人支出')
        saved.clear()
        saved.update(dict(id='c', kind='退款', date='2025-01-01', time='', amount=200,
                          memo='示例退回', account='现金', original='o', purpose='个人日常支出',
                          book='个人支出'))
        remote.verify_manual(data, entry, 'c')
        for change in (dict(book='家庭共同开支'), dict(purpose='家庭共同开支'), dict(company='甲')):
            broken = deepcopy(data)
            broken['ledger'][1].update(change)
            with self.assertRaisesRegex(RuntimeError, '勿重复提交'):
                remote.verify_manual(broken, entry, 'c')

    def test_legacy_text_manual_readback_checks_projected_path_and_book(self):
        saved = dict(id='m', kind='支出', date='2025-01-01', time='', amount=100, memo='示例',
                     account='现金', purpose='个人日常支出', book='个人支出',
                     categoryId='ex_food', categoryPath=['吃'], category='吃', sub='')
        data = {'ledger': [saved]}
        entry = dict(类型='支出', 日期='2025-01-01', 金额='1', 备注='示例', 账户='现金',
                     支出用途='个人日常支出', 一级分类='吃')
        remote.verify_manual(data, entry, 'm')
        for change in (dict(categoryPath=['出行']), dict(book='家庭共同开支')):
            broken = deepcopy(data)
            broken['ledger'][0].update(change)
            with self.assertRaisesRegex(RuntimeError, '勿重复提交'):
                remote.verify_manual(broken, entry, 'm')

    def test_query_filters_are_rejected_for_unrelated_actions(self):
        for args in (('show', '--state', '未结清'), ('accounts', '--month', '2025-01'),
                     ('categories', '--account', '现金'), ('status', '--limit', '0')):
            with patch('sys.stderr'), self.assertRaises(SystemExit):
                self.cli(*args)
        self.service.call.assert_not_called()
