"""Synthetic cross-book transactions only. No network, database or backup writes."""
from copy import deepcopy
from datetime import datetime, timezone
import sys
import unittest
from unittest.mock import call, patch

import ledger
import qz_remote as remote


class RemoteTransferTest(unittest.TestCase):
    def setUp(self):
        self.api = self.enterContext(patch.object(remote, 'open_primary')).return_value
        self.prompt = self.enterContext(patch.object(remote, 'read_request'))
        self.backup = self.enterContext(patch.object(remote, 'backup_copy'))
        self.out = []
        self.enterContext(patch.object(remote, 'report', self.out.append))
        date = '2025-01-01'
        details = dict(date=date, time='', amount=5000, fromBook='个人支出', toBook='家庭共同开支',
                       fromOwner='本人', toOwner='甲', account='现金', source='手动记账')
        pair = dict(details, transferMode='收支', transferId='P')
        loan = dict(details, transferMode='借款', kind='转账', id='L', transferId='L', toAccount='甲账户')
        payment = dict(details, transferMode='还款', kind='还款', id='R', transferId='R', loanId='L',
                       date='2025-02-03', amount=3000, fromBook='家庭共同开支', toBook='个人支出',
                       fromOwner='甲', toOwner='本人', account='甲账户', toAccount='现金')
        self.data = dict(revision=7, ledger=[
            dict(pair, kind='支出', id='P', purpose='个人日常支出', book='个人支出',
                 peerAccount='甲账户', categoryId='ex'),
            dict(pair, kind='收入', id='P-in', account='甲账户', book='家庭共同开支',
                 peerAccount='现金', categoryId='in'),
            loan, payment,
            dict(id='old', kind='转账', date=date, time='', account='现金', toAccount='甲账户'),
        ], accountPrefs=[
            dict(name='现金', group='个人资产', ownerType='本人', owner='', book='个人支出', alias='钱包', partyKind='', status='active'),
            dict(name='甲账户', group='家庭共同', ownerType='他人', owner='甲', book='家庭共同开支', alias='', partyKind='', status='active'),
        ], accountBases=[dict(name='现金', date=date, amount=0)])
        self.api.call.return_value = self.data
        self.entry = {'类型': '转账', '日期': date, '转出账户': '现金', '转入账户': '甲账户',
                      '金额': '50.00', '备注': '测试', '转账性质': '收支',
                      '支出分类编号': 'ex', '收入分类编号': 'in'}

    def cli(self, *args, body=None):
        self.out.clear()
        self.prompt.return_value = body
        with patch.object(sys, 'argv', ['ledger.py', 'remote', *args]):
            ledger.main()
        return self.out[1:-1]

    def test_linked_pair_and_neutral_movements_in_each_book(self):
        before = deepcopy(self.data)
        for args, expected in [
            (['--book', '个人支出'], ['R', 'P', 'L']),
            (['--book', '家庭共同开支'], ['R', 'P-in', 'L']),
            (['--book', '个人支出', '--book', '家庭共同开支'], ['R', 'P', 'P-in', 'L']),
            (['--transfer-id', 'P'], ['P', 'P-in']),
            (['--transfer-id', 'P', '--account', '甲账户'], ['P-in']),
            ([], ['R', 'P', 'P-in', 'L', 'old']),
        ]:
            self.assertEqual([r['id'] for r in self.cli('show', *args)], expected)
        self.assertEqual(self.data, before)
        self.backup.assert_not_called()

    def test_loan_balance_includes_later_repayments_and_never_counts_both_books_twice(self):
        args = ['--book', '个人支出', '--book', '家庭共同开支', '--month', '2025-01', '--owner', '甲']
        row, = self.cli('loans', *args, '--state', '未结清')
        self.assertEqual((row['id'], row['repaid'], row['remaining']), ('L', 3000, 2000))
        self.assertEqual(self.out[-1], dict(matched=1, displayed=1, remaining=2000))
        self.data['ledger'].append(dict(self.data['ledger'][3], id='R2', transferId='R2', amount=2000))
        self.assertEqual(self.cli('loans', *args, '--state', '未结清'), [])
        self.assertEqual(self.cli('loans', '--account', '现金', '--state', '已结清')[0]['remaining'], 0)
        self.data['ledger'][-1]['amount'] += 1
        with self.assertRaisesRegex(ValueError, '超过'):
            self.cli('loans')

    def test_accounts_filters_owner_and_book_without_deducing_unassigned_holders(self):
        self.data['accountBases'].append(dict(name='未设置账户', date='2025-01-01', amount=1))
        self.assertEqual(len(self.cli('accounts')), 3)
        self.assertEqual(self.cli('accounts', '--owner', '本人')[0]['base']['amount'], 0)
        for owner in ('他人', '甲'):
            row, = self.cli('accounts', '--owner', owner, '--book', '家庭共同开支')
            self.assertEqual(row['name'], '甲账户')
        self.assertEqual(self.cli('accounts', '--owner', '本人', '--book', '家庭共同开支'), [])

    def test_balance_includes_only_movements_after_snapshot_through_beijing_today(self):
        bank = '测试银行储蓄卡（1234）'
        name = '测试银行储蓄卡(1234)'
        self.data['accountPrefs'][0]['name'] = bank
        self.data['accountBases'] = [dict(name=bank, date='2025-01-01', time='12:34', amount=10000)]
        row = dict(account=name, kind='支出', date='2025-01-01', amount=999)
        self.data['ledger'] = [
            dict(row, date='2024-12-31'), dict(row, time='01:00'), dict(row, time='12:34'),
            dict(row, time='12:34:59'), dict(row, time='12:35', amount=300),
            dict(row, account=bank, kind='收入', time='12:36:01', amount=30),
            dict(row, date='2025-01-02', kind='退款', amount=50),
            dict(row, date='2025-01-02', kind='报销回款', amount=200),
            dict(row, date='2025-01-02', time='23:59', purpose='公司代报销', amount=500),
            dict(row, date='2025-01-03'),
        ]
        self.data['imports'] = [dict(row, time='12:37', status='待审核')]
        before = deepcopy(self.data)
        with patch.object(remote, 'datetime') as clock:
            instant = datetime(2025, 1, 1, 16, 1, tzinfo=timezone.utc)
            clock.now.side_effect = lambda tz: instant.astimezone(tz)
            account, = self.cli('accounts', '--account', bank)
        self.assertEqual((account['name'], account['balance'], account['missingTime']), (name, 9480, 0))
        self.assertEqual(self.data, before)
        payload = remote.prepare_account(self.data, dict(name=name, revision=7, alias='别名'))
        self.assertNotIn('balance', payload)
        self.assertNotIn('missingTime', payload)
        self.assertEqual(payload['base'], dict(date='2025-01-01', time='12:34', amount=10000))

    def test_time_gaps_are_local_to_each_affected_account_and_snapshot_date(self):
        base = dict(date='2025-01-01', amount=100)
        self.data['accountBases'] = [
            dict(base, name='现金', time='00:00'), dict(base, name='甲账户'),
            dict(base, name='乙账户', time='16:00'), dict(base, name='未来账户', date='9999-12-31'),
        ]
        row = dict(account='现金', date='2025-01-01', kind='支出', amount=1)
        self.data['ledger'] = [
            dict(row, kind='转账', toAccount='甲账户'), dict(row, kind='还款', toAccount='乙账户', time=''),
            dict(row, time='12:15:60'), dict(row, time='24:00'), dict(row, time=None),
            dict(row, time='3:09'), dict(row, amount=0), dict(row, time='23:59:59'),
            dict(row, account='甲账户', date='2025-01-02', amount=100),
            dict(row, account='未盘点'), dict(row, account='未来账户', date='9999-12-31'),
        ]
        result = {r['name']: (r['balance'], r['missingTime']) for r in self.cli('accounts')}
        self.assertEqual(result, {'现金': (None, 6), '甲账户': (0, 0), '乙账户': (None, 1),
                                  '未盘点': (None, 0), '未来账户': (None, 0)})

    def test_balances_post_each_transfer_leg_once_even_when_filtered_to_one_book(self):
        self.data['accountBases'] = [dict(name='现金', date='2024-12-31', amount=10000),
                                     dict(name='甲账户', date='2024-12-31', amount=2000)]
        self.data['ledger'][0]['toAccount'] = '甲账户'
        self.data['ledger'].append(dict(account='甲账户', toAccount='现金', amount=1200, date='2025-02-04',
                                        kind='转账', transferMode='内部转账'))
        self.assertEqual({r['name']: r['balance'] for r in self.cli('accounts')}, {'现金': 4200, '甲账户': 7800})
        cash, = self.cli('accounts', '--book', '个人支出')
        self.assertEqual((cash['name'], cash['balance'], cash['missingTime']), ('现金', 4200, 0))

    def test_account_patch_preserves_metadata_and_day_end_zero_and_checks_readback(self):
        after = deepcopy(self.data)
        pref = after['accountPrefs'][0]
        pref['alias'] = '备用钱包'
        self.api.call.side_effect = [self.data, dict(ok=True, revision=8), dict(after, revision=8)]
        self.cli('account', '--write', body=dict(name='现金', revision=7, alias='备用钱包'))
        expected = dict(pref, revision=7, base=dict(date='2025-01-01', amount=0))
        self.assertEqual(self.api.call.call_args_list, [call('data', retry=True), call('account', expected),
                                                       call('data', retry=True)])
        self.assertEqual(self.backup.call_count, 1)
        self.api.call.side_effect = [self.data, dict(ok=True, revision=8), dict(self.data, revision=8)]
        with self.assertRaisesRegex(ValueError, '勿重复提交'):
            self.cli('account', '--write', body=dict(name='甲账户', revision=7, owner='乙'))
        self.assertEqual(self.backup.call_count, 1)

    def test_intraday_balance_save_query_and_readback(self):
        base = dict(date='2025-01-01', time='09:07', amount=-1234)
        after = dict(self.data, revision=8, accountBases=[dict(base, name='现金')])
        self.api.call.side_effect = [self.data, dict(ok=True, revision=8), after, after]
        self.cli('account', '--write', body=dict(name='现金', revision=7, base=base))
        self.assertEqual(self.api.call.call_args_list[1], call('account', dict(
            self.data['accountPrefs'][0], revision=7, base=base)))
        self.backup.assert_called_once_with(after)
        row, = self.cli('accounts', '--account', '现金')
        self.assertEqual(row['base'], base)

    def test_alias_edit_and_legacy_unchanged_snapshot_preserve_intraday_time(self):
        self.data['accountBases'][0]['time'] = '00:00'
        base = dict(date='2025-01-01', amount=0)
        before = deepcopy(self.data)
        for change in ({}, dict(base=base)):
            with self.subTest(change=change):
                request = dict(name='现金', revision=7, alias='零钱', **change)
                payload = remote.prepare_account(self.data, request)
                self.assertEqual(payload['base'], dict(date='2025-01-01', amount=0, time='00:00'))
        self.assertNotIn('time', base)
        self.assertEqual(self.data, before)
        for new in (dict(base, amount=1), dict(base, date='2025-01-02'), dict(base, time='23:59'), None):
            with self.subTest(new=new):
                request = dict(name='现金', revision=7, base=new)
                self.assertEqual(remote.prepare_account(self.data, request)['base'], new)

    def test_explicit_empty_time_changes_to_day_end_on_unchanged_balance(self):
        after = deepcopy(self.data)
        after['revision'] = 8
        self.data['accountBases'][0]['time'] = '12:34'
        self.api.call.side_effect = [self.data, dict(ok=True, revision=8), after, after]
        base = dict(date='2025-01-01', amount=0, time='')
        self.cli('account', '--write', body=dict(name='现金', revision=7, base=base))
        self.assertEqual(self.api.call.call_args_list[1].args[1]['base']['time'], '')
        self.backup.assert_called_once_with(after)
        row, = self.cli('accounts', '--account', '现金')
        self.assertEqual(row['base'], dict(date='2025-01-01', amount=0))

    def test_invalid_account_time_stops_before_commit(self):
        invalid = ('9:07', '24:00', '23:60', '11:26:00', '０１:00', ' 03:04', None, 0, False)
        for clock in invalid:
            with self.subTest(clock=clock), self.assertRaisesRegex(ValueError, 'HH:mm'):
                base = dict(date='2025-01-01', amount=0, time=clock)
                self.cli('account', '--write', body=dict(name='现金', revision=7, base=base))
        self.assertEqual(self.api.call.call_args_list, [call('data', retry=True)] * len(invalid))
        self.backup.assert_not_called()

    def test_readback_rejects_missing_changed_or_unexpected_snapshot_time(self):
        for sent, stored in [('09:07', None), ('09:07', '09:08'), ('', '09:07')]:
            with self.subTest(sent=sent, stored=stored), self.assertRaisesRegex(ValueError, '勿重复提交'):
                after = deepcopy(self.data)
                after['revision'] = 8
                if stored is not None:
                    after['accountBases'][0]['time'] = stored
                self.api.call.side_effect = [self.data, dict(ok=True, revision=8), after]
                base = dict(date='2025-01-01', amount=0, time=sent)
                self.cli('account', '--write', body=dict(name='现金', revision=7, base=base))
        self.backup.assert_not_called()

    def test_confirmed_card_requires_exact_review_evidence(self):
        source = dict(id=5, account='示例银行借记卡（1234）', scope='test', source='支付宝导入',
                      status='待审核', batch='A', row=8, date='2025-01-01', amount=3000)
        self.data['imports'] = [source]
        self.data['review'] = {'notes': {'5': dict(source, stage='已答', summary='向乙借入资金')}}
        card, = self.cli('accounts', '--owner', '乙')
        self.assertEqual((card['name'], card['group'], card['book']), ('示例银行借记卡(1234)', '借款来源', ''))
        source['amount'] += 1
        self.assertEqual(self.cli('accounts', '--owner', '乙'), [])

    def test_internal_transfer_appears_once_for_both_books_and_does_not_open_a_loan(self):
        internal = dict(self.data['ledger'][2], id='T', transferId='T', transferMode='内部转账')
        self.data['ledger'] = [internal]
        self.assertEqual(self.cli('show', '--book', '个人支出', '--book', '家庭共同开支'), [internal])
        self.assertEqual(self.cli('loans'), [])
        remote.verify_transfer(self.data, dict(self.entry, 转账性质='内部转账'), 'T')

    def test_missing_name_wrong_book_or_stale_version_stops_account_write(self):
        body = dict(revision=7, name='新账户', group='往来款', ownerType='他人', book='个人支出')
        for change in ({}, dict(owner='乙', revision=6), dict(owner='乙', book='其他')):
            with self.assertRaises(ValueError):
                self.cli('account', '--write', body={**body, **change})
        self.assertEqual(self.api.call.call_args_list, [call('data', retry=True)] * 3)
        self.backup.assert_not_called()

    def test_transfer_preview_and_readback_check_both_sides(self):
        body = dict(revision=6, entry=self.entry)
        self.api.call.side_effect = [dict(revision=6), dict(revision=6), dict(ok=True, revision=7, id='P'), self.data]
        self.cli('preview', body=body)
        self.backup.assert_not_called()
        self.cli('manual', '--write', body=body)
        self.backup.assert_called_once_with(self.data)
        for change in (dict(account='现金'), dict(categoryId='x'), dict(amount=5001), dict(transferId='bad')):
            broken = deepcopy(self.data)
            broken['ledger'][1].update(change)
            self.api.call.side_effect = [dict(revision=6), dict(ok=True, revision=7, id='P'), broken]
            with self.assertRaisesRegex(ValueError, '勿重复提交'):
                self.cli('manual', '--write', body=body)
        self.assertEqual(self.backup.call_count, 1)

    def test_transfer_readback_checks_account_pref_snapshots(self):
        remote.verify_transfer(self.data, self.entry, 'P')
        for change in (dict(fromBook='家庭共同开支'), dict(toOwner='本人')):
            broken = deepcopy(self.data)
            broken['ledger'][0].update(change)
            with self.assertRaisesRegex(RuntimeError, '勿重复提交'):
                remote.verify_transfer(broken, self.entry, 'P')

    def test_readback_checks_repayment_reference(self):
        entry = {'类型': '还款', '日期': '2025-02-03', '金额': '30', '转出账户': '甲账户',
                 '转入账户': '现金', '备注': '分期', '转账性质': '还款', '借款原单': 'L'}
        remote.verify_transfer(self.data, entry, 'R')
        self.data['ledger'][3]['loanId'] = 'X'
        with self.assertRaisesRegex(RuntimeError, '勿重复提交'):
            remote.verify_transfer(self.data, entry, 'R')
