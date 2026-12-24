"""Dialogue entry points with a fake Supabase connection and synthetic records only."""
from io import BytesIO, TextIOWrapper
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

import ledger
import qz_remote as remote


class DialogRoutingTest(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(ledger, 'HOME', self.home))
        self.enterContext(patch.object(ledger, 'Ledger', side_effect=AssertionError('unexpected SQLite')))
        self.enterContext(patch.object(remote, 'Remote', side_effect=AssertionError('unexpected legacy client')))
        self.connect = Mock()
        self.enterContext(patch.dict(sys.modules, {'qz_supabase': SimpleNamespace(open_primary=self.connect)}))
        self.api = self.connect.return_value
        self.output = []
        self.enterContext(patch.object(remote, 'report', self.output.append))
        bill = dict(id='QZ-a', date='2025-01-01', time='', kind='支出', amount=1200,
                    account='模拟现金', memo='模拟午餐', source='手动记账', purpose='个人日常支出',
                    book='个人支出')
        item = dict(id=1, source='支付宝导入', status='待审核', date='2025-02-02', issues=['待核实'])
        batch = dict(id='ALI-0001', source='支付宝导入', date='2025-02-03', ids=[1])
        self.data = dict(revision=9, accountEmail='synthetic@example.invalid', ledger=[bill],
                         batches=[dict(batch, scope=s) for s in ('live','test')],
                         imports=[dict(item, scope=s) for s in ('live','test')],
                         review={'notes':{'1':{'edit':{'status':'待查'}}}})
        self.api.call.return_value = self.data
        self.body = {'revision':8, 'entry':{'日期':bill['date'], '账户':bill['account'], '类型':'支出',
                     '金额':'12.00', '账本':'个人支出', '备注':bill['memo']}}
        self.saved = {'ok':True, 'id':bill['id'], 'revision':9}

    def cli(self, *args, body=None, raw=None):
        self.output.clear()
        if raw is None:
            raw = json.dumps(body, ensure_ascii=False).encode('utf-8-sig')
        with TextIOWrapper(BytesIO(raw), encoding='ascii') as stream, patch.object(sys,'stdin',stream):
            ledger.main(list(args))
        return self.output.copy()

    def test_primary_status_and_aliases_read_data_without_legacy_status_or_account_identity(self):
        self.assertEqual(self.cli('remote','status'),[
            dict(primary='Supabase',revision=9,ledger=1,batches=2,imports=2,notes=1,scopes={'test':1,'live':1})])
        rows = self.cli('show','--details','--month','2025-01','--source','手动记账','--account','模拟现金')
        self.assertEqual(rows[1]['id'],'QZ-a')
        self.assertEqual(rows[0],dict(primary='Supabase',revision=9))
        self.assertNotIn(self.data['accountEmail'],str(rows))
        self.assertEqual(self.cli('remote','show','--limit','0')[-1],{'matched':1,'displayed':0})
        self.assertEqual(self.cli('show','--incomplete')[-1]['matched'],0)
        self.data['ledger'][0]['account']='微信'
        self.assertEqual(self.cli('show','--incomplete')[1]['missing'],['账户'])
        self.assertEqual(self.api.call.call_args_list,[call('data',retry=True)]*5)

    def test_inbox_and_library_separate_scopes_even_when_ids_are_identical(self):
        for command,action in [('inbox','queue'),('library','batches')]:
            live = self.cli(command,'--source','支付宝导入')
            self.assertEqual([r['scope'] for r in live[1:-1]],['live'])
            self.assertNotIn('review',live[1])
            test = self.cli(command,'--scope','test','--details')
            self.assertEqual([r['scope'] for r in test[1:-1]],['test'])
            self.assertEqual(self.cli('remote',action,'--scope','live')[-1]['matched'],1)
            self.assertEqual(self.cli('remote',action)[-1]['matched'],2)
        self.assertEqual(test[1]['ids'],[1])
        self.assertEqual(self.cli('inbox','--scope=test','--issues')[1]['reviewStatus'],'待查')
        self.data['imports'][0]['status']='已排除'
        self.assertEqual(self.cli('inbox','--issues')[-1]['matched'],0)
        self.assertEqual(self.cli('inbox','--source','微信导入')[-1]['matched'],0)

    def test_no_legacy_fallback_on_configuration_or_network_errors(self):
        self.connect.side_effect=RuntimeError('Supabase 尚未配置')
        for cmd in [('show',),('inbox',),('library',),('remote','status')]:
            with self.assertRaisesRegex(ValueError,'尚未配置'):
                self.cli(*cmd)
        self.connect.side_effect=None
        self.api.call.side_effect=OSError('sensitive diagnostic')
        with self.assertRaisesRegex(ValueError,'云端请求未完成') as failure:
            self.cli('show')
        self.assertNotIn('sensitive',str(failure.exception))
        self.assertFalse(self.output)

    def test_legacy_writes_and_migration_actions_are_unavailable(self):
        for cmd in [('batch','--write'),('review','--write'),('sync',),('check',),('init',),
                    ('library','--write'),('library','--publish-test'),('wechat',),('alipay',),('link-refunds',)]:
            with self.assertRaisesRegex(ValueError,'Supabase'):
                self.cli(*cmd)
        for cmd in [('migrate','--write'),('verify',),('preview','--write'),('queue','--write')]:
            with patch.object(sys,'stderr'), self.assertRaises(SystemExit):
                self.cli('remote',*cmd)
        self.connect.assert_not_called()

    def test_explicit_home_is_the_only_local_cli_route(self):
        local = self.home/'isolated'
        with patch.object(ledger,'run',return_value={}) as run, patch.object(sys,'stdout'):
            for action in ('show','batch','review','library','sync','inbox'):
                self.cli('--home',str(local),action)
                args = run.call_args.args[0]
                self.assertEqual((args.home,args.command),(local,action))
        self.connect.assert_not_called()

    def test_invalid_json_revision_and_missing_write_do_not_contact_server(self):
        for raw in (b'invalid token',b'\xff',b'[]',b'{}',b'{"revision":true}',b'{"revision":0}'):
            with self.assertRaises(ValueError) as exc:
                self.cli('remote','manual','--write',raw=raw)
            self.assertNotIn('invalid token',str(exc.exception))
        with self.assertRaisesRegex(ValueError,'write'):
            self.cli('remote','manual',body=self.body)
        with self.assertRaisesRegex(ValueError,'正式导入'):
            self.cli('remote','review','--write',body={'scope':'live','revision':8,'changes':[{'id':1}]})
        self.connect.assert_not_called()

    def test_utf8_manual_always_previews_then_reads_back_and_backs_up_only_book_data(self):
        self.api.call.side_effect=[{'revision':8},self.saved,self.data]
        self.cli('remote','manual','--write',body=self.body)
        self.assertEqual(self.api.call.call_args_list,[
            call('preview',self.body),call('manual',self.body),call('data',retry=True)])
        backup, = (self.home/'Supabase主库备份').glob('*.json')
        copy = json.loads(backup.read_text('utf8'))
        self.assertEqual(copy['ledger'],self.data['ledger'])
        self.assertNotIn('accountEmail',copy)
        self.assertNotIn(self.data['accountEmail'],str(self.output))

    def test_no_write_on_stale_or_duplicate_preview_without_confirmed_override(self):
        duplicate = {'revision':8,'duplicate':{'id':'QZ-prior'}}
        self.api.call.side_effect=[duplicate,{'revision':10},duplicate,duplicate,self.saved,self.data]
        self.assertEqual(self.cli('remote','preview',body=self.body),[duplicate])
        for message in ('版本','重复'):
            with self.assertRaisesRegex(ValueError,message):
                self.cli('remote','manual','--write',body=self.body)
        self.assertEqual(self.api.call.call_args_list,[call('preview',self.body)]*3)
        override = dict(self.body,confirmDuplicate=True)
        self.cli('remote','manual','--write',body=override)
        self.assertEqual(self.api.call.call_args_list[-3:],[
            call('preview',self.body),call('manual',override),call('data',retry=True)])

    def test_readback_failure_cannot_trigger_a_second_write_or_backup(self):
        self.data['ledger'][0]['amount']=1300
        for after in [self.data,RuntimeError('service offline')]:
            self.api.call.reset_mock()
            self.api.call.side_effect=[{'revision':8},self.saved,after]
            with self.assertRaisesRegex(ValueError,'勿重复提交'):
                self.cli('remote','manual','--write',body=self.body)
            self.assertEqual(self.api.call.call_args_list,[
                call('preview',self.body),call('manual',self.body),call('data',retry=True)])
            self.assertEqual(list(self.home.rglob('*.json')),[])

    def test_rules_can_be_read_and_created_through_the_device_client(self):
        rule={'name':'停车费','enabled':True,'source':'支付宝导入','priority':100,'direction':'支出',
              'partyMode':'','party':'','keywords':['停车'],'exclude':[],'apply':'fill',
              'result':{'type':'支出','memo':'停车费'}}
        existing={'id':'QZ-rule','createdAt':'2025-01-01 00:00','updatedAt':'2025-01-01 00:00',**rule}
        self.data['importRules']=[existing]
        self.api.call.return_value=self.data
        listing=self.cli('remote','rules','--search','停车')
        self.assertEqual(listing[-1],{'matched':1,'displayed':1})
        self.assertEqual(listing[1]['id'],'QZ-rule')
        self.assertEqual(listing[1]['keywords'],['停车'])
        self.assertEqual(self.cli('remote','rules','--id','missing')[-1],{'matched':0,'displayed':0})
        self.api.call.reset_mock()
        body={'revision':9,'op':'create','rule':rule}
        self.api.call.side_effect=[{'ok':True,'revision':10,'id':'QZ-new'},
                                   dict(self.data,revision=10,importRules=[existing,{'id':'QZ-new',**rule}])]
        saved=self.cli('remote','rule','--write',body=body)
        self.assertEqual(saved[0],{'ok':True,'revision':10,'id':'QZ-new'})
        self.assertEqual(self.api.call.call_args_list,[call('rule',body),call('data',retry=True)])
        with self.assertRaisesRegex(ValueError,'write'):
            self.cli('remote','rule',body=body)
