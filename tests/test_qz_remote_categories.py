"""Simulated ledger.py remote commands. No site calls or real ledger files."""
from copy import deepcopy
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import call, patch

import ledger
import qz_remote as remote


def category(key, name, parent='', kind='支出'):
    return dict(id=key, kind=kind, parentId=parent, name=name)


class RemoteCategoryTest(unittest.TestCase):
    def setUp(self):
        self.service = self.enterContext(patch.object(remote, 'open_primary')).return_value
        self.backup = self.enterContext(patch.object(remote, 'backup_copy'))
        self.prompt = self.enterContext(patch.object(remote, 'read_request'))
        self.output = []
        self.enterContext(patch.object(remote, 'report', self.output.append))
        path = ['测试', '日常', '午餐', '门店']
        bill = dict(date='2025-01-01', time='', kind='支出', category='测试', sub='日常',
                    categoryId='d', categoryPath=path)
        self.data = dict(revision=5, categories=[
            category('d', '门店', 'c'), category('b', '日常', 'a'), category('a', '测试'),
            category('c', '午餐', 'b'), category('x', '门店', kind='收入')],
            ledger=[dict(bill, id='s'), dict(bill, id='s2'),
                    dict(bill, kind='退款', original='s', id='r', date='2025-02-01'),
                    dict(bill, kind='收入', id='i', category='门店', sub='',
                         categoryId='x', categoryPath=['门店'])],
            review=dict(notes={}, warning=''))
        self.service.call.return_value = self.data

    def cli(self, *args, body=None):
        self.output.clear()
        self.prompt.return_value = body
        with patch.object(sys, 'argv', ['ledger.py', 'remote', *args]):
            ledger.main()
        return [row for row in self.output if 'id' in row]

    def test_preorder_and_subtree_keep_ancestors_with_duplicate_leaf_name(self):
        nodes = self.cli('categories', '--kind', '支出', '--category-id', 'b')
        self.assertEqual([n['id'] for n in nodes], ['b', 'c', 'd'])
        self.assertEqual(nodes[-1]['categoryPath'], self.data['ledger'][0]['categoryPath'])
        self.assertEqual(nodes[-1]['depth'], 4)
        self.assertEqual(self.cli('categories', '--kind', '收入', '--search', '门店')[0]['id'], 'x')
        self.assertEqual(self.output[0], {'primary': 'Supabase', 'revision': 5})
        self.backup.assert_not_called()

    def test_no_fixed_depth_or_unbounded_cycle(self):
        nodes = [category(str(i), str(i), str(i-1) if i else '') for i in range(1200)]
        self.assertEqual(next(remote.category_rows(dict(categories=nodes), '1199'))['depth'], 1200)
        nodes[0]['parentId'] = '1199'
        with self.assertRaisesRegex(RuntimeError, '结构'):
            list(remote.category_rows(dict(categories=nodes)))

    def test_movement_filters_include_descendants_and_projected_credits(self):
        self.assertEqual([r['id'] for r in self.cli('show', '--category-id', 'a')], ['r', 's', 's2'])
        result = self.cli('show', '--category-id', 'c', '--month', '2025-02')
        self.assertEqual([r['id'] for r in result], ['r'])
        with self.assertRaisesRegex(ValueError, '分类编号'):
            self.cli('show', '--category-id', 'invalid')
        self.backup.assert_not_called()

    def test_queue_uses_only_linked_review(self):
        item = dict(id=1, source='支付宝导入', date='2025-01-02', time='', status='待审核')
        self.data['imports'] = [dict(item, scope='live'), dict(item, scope='test')]
        edit = dict(status='待查', categoryId='d', categoryPath=self.data['ledger'][0]['categoryPath'])
        self.data['review']['notes'] = {'1': dict(edit=edit)}
        rows = self.cli('queue', '--category-id', 'b')
        self.assertEqual([(r['scope'], r['categoryId']) for r in rows], [('test', 'd')])

    def test_category_writes_verify_node_not_transaction(self):
        for request in [dict(op='create', kind='支出', name=' 门店 ', parentId='c'),
                        dict(op='rename', id='d', name='门店'), dict(op='move', id='d', parentId='c'),
                        dict(op='delete', id='unused')]:
            body = dict(request, revision=4)
            result = dict(ok=True, revision=5)
            if request['op'] == 'create':
                result['id'] = 'd'
            self.service.call.side_effect = [result, self.data]
            self.cli('category', '--write', body=body)
            self.assertEqual(self.service.call.call_args_list[-2:],
                             [call('category', body), call('data', retry=True)])
            self.backup.assert_called_once_with(self.data)
            self.backup.reset_mock()

    def test_batch_and_manual_verify_original_and_credit(self):
        saved = dict(revision=5, ok=True)
        self.service.call.side_effect = [saved, self.data, dict(revision=4), dict(saved, id='s'), self.data]
        self.cli('classify', '--write', body=dict(revision=4, ids=['s', 's2'], categoryId='d'))
        self.cli('manual', '--write', body=dict(revision=4, entry={'分类编号': 'd'}))
        self.assertEqual(self.backup.call_count, 2)
        self.data['ledger'][2]['categoryId'] = 'c'
        self.service.call.side_effect = [saved, self.data]
        with self.assertRaisesRegex(ValueError, '勿重复提交'):
            self.cli('classify', '--write', body=dict(revision=4, ids=['s'], categoryId='d'))
        self.assertEqual(self.backup.call_count, 2)

    def test_missing_write_or_revision_does_not_submit(self):
        with self.assertRaisesRegex(ValueError, 'write'):
            self.cli('category', body=dict(op='delete', id='unused', revision=4))
        with self.assertRaisesRegex(ValueError, 'revision'):
            self.cli('classify', '--write', body=dict(ids=['s'], categoryId='d'))
        self.service.call.assert_not_called()

    def test_backup_contains_projection_and_migration_still_requires_original_proof(self):
        before = deepcopy(self.data)
        del before['categories']
        for r in before['ledger']:
            r.pop('categoryId')
            r.pop('categoryPath')
            if r['kind'] == '退款':
                r.update(category='', sub='')
        rows = remote.record_set(before)
        self.assertTrue(remote.matches_migration(self.data, rows, True))
        self.assertFalse(remote.matches_migration(self.data, rows, False))
        self.data['ledger'][0]['id'] = 'unexpected'
        self.assertFalse(remote.matches_migration(self.data, rows, True))


class CategoryBackupTest(unittest.TestCase):
    def test_full_tree_written_to_isolated_backup(self):
        data = dict(revision=5, categories=[category('s', '测试')], ledger=[],
                    review=dict(notes={}, warning=''))
        with TemporaryDirectory() as temp, patch.object(ledger, 'HOME', Path(temp)), patch.object(remote, 'report'):
            remote.backup_copy(data)
            saved = json.loads(next(Path(temp).rglob('*.json')).read_text('utf-8'))
            self.assertEqual(saved, {'format': 'qingzhang-1', **data})
