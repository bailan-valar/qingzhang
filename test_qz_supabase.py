"""Only synthetic profiles and mock transports. No access to live workspaces."""
from email.message import Message
from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, skipUnless
from unittest.mock import patch, Mock
from urllib.error import HTTPError
import uuid

import ledger
import qz_supabase as client


def binding():
    return dict(provider="supabase", project_id="a"*20, owner_id=str(uuid.uuid4()),
                device_id=str(uuid.uuid4()), initial_revision=4)


def msg(owner):
    h=Message()
    h['Content-Type']='application/json'
    h['X-Qingzhang-Owner']=owner
    return h


class Reply(BytesIO):
    def __init__(self, cfg, obj):
        self.status=200
        self.headers=msg(cfg['owner_id'])
        super().__init__(json.dumps(obj).encode())


class ClientTest(TestCase):
    def setUp(self):
        self.cfg=binding()
        with patch.object(client,'_read_credential',return_value='test-fixture'):
            self.c=client.Dialog(self.cfg)
        self.c._http=Mock()
        self.empty=dict(revision=4,accountEmail='test@example.invalid',ledger=[],imports=[],batches=[],
                        categories=[],accountPrefs=[],accountBases=[],review={'notes':{}})

    def test_fixed_target_and_session(self):
        self.c._http.open.return_value=Reply(self.cfg,self.empty)
        d=self.c.call('data')
        req=self.c._http.open.call_args.args[0]
        self.assertEqual(req.full_url,'https://'+'a'*20+'.supabase.co/functions/v1/qz-dialog')
        self.assertEqual(req.get_method(),'POST')
        self.assertEqual(req.get_header('X-qingzhang-expected-owner'),self.cfg['owner_id'])
        self.assertNotIn('accountEmail',d)
        self.assertEqual(json.loads(req.data),{'action':'data','payload':{}})
        self.assertRaises(RuntimeError,self.c.call,'migrate',{})
        self.assertRaises(RuntimeError,self.c.call,'manual',{'revision':1})
        self.assertEqual(self.c._http.open.call_count,1)

    def test_no_silent_fallback_or_wrong_owner(self):
        with TemporaryDirectory() as tmp,patch.object(ledger,'HOME',Path(tmp)):
            self.assertRaises(RuntimeError,client.open_primary)
            f=Path(tmp)/'remote-primary.json'
            f.write_text('{"provider":"sites"}')
            self.assertRaises(RuntimeError,client.open_primary)
            f.write_text(json.dumps({**self.cfg,'project_id':'other.example/path'}))
            self.assertRaises(RuntimeError,client.open_primary)
        self.c._http.open.return_value=Reply(binding(),self.empty)
        self.assertRaises(RuntimeError,self.c.call,'data')
        self.c._http.open.return_value=Reply(self.cfg,dict(self.empty,revision=2))
        self.assertRaises(RuntimeError,self.c.call,'data')
        self.assertRaises(RuntimeError,client._NoRedirect().redirect_request)

    def test_do_not_replay_and_hide_provider_errors(self):
        self.c._http.open.side_effect=TimeoutError('private')
        with self.assertRaisesRegex(RuntimeError,'勿重复'):
            self.c.call('manual',{'revision':4},retry=True)
        self.assertEqual(self.c._http.open.call_count,1)
        for code in (400,401,403,409,500):
            self.c._http.open.side_effect=HTTPError('example.invalid',code,'private',{},BytesIO(b'{"error":"private"}'))
            with self.assertRaises(RuntimeError) as err:
                self.c.call('review',{'revision':4})
            self.assertNotIn('private',str(err.exception))

    def test_no_replay_on_incomplete_response(self):
        from http.client import IncompleteRead
        self.c._http.open.side_effect=IncompleteRead(b'private')
        with self.assertRaisesRegex(RuntimeError, '勿重复'):
            self.c.call('review',{'revision':4},retry=True)
        self.assertEqual(self.c._http.open.call_count,1)

    def test_preview_and_readback_version(self):
        self.c._http.open.side_effect=[Reply(self.cfg,{'revision':4}),Reply(self.cfg,{'revision':5,'ok':True}),
                                      Reply(self.cfg,self.empty)]
        self.assertEqual(self.c.call('preview',{'revision':4})['revision'],4)
        self.assertTrue(self.c.call('manual',{'revision':4})['ok'])
        self.assertRaises(RuntimeError,self.c.call,'data')

    @skipUnless(os.name=='nt','Windows profile protection')
    def test_bound_windows_profile(self):
        with TemporaryDirectory() as tmp,patch.dict(os.environ,{'LOCALAPPDATA':tmp}):
            verifier=client.provision(self.cfg)
            self.assertRegex(verifier,'^[0-9a-f]{64}$')
            f=client._device_file(self.cfg)
            self.assertNotIn(client._read_credential(self.cfg).encode(),f.read_bytes())
            self.assertRaises(FileExistsError,client.provision,self.cfg)
            self.assertRaises(RuntimeError,client.Dialog,{**self.cfg,'owner_id':str(uuid.uuid4())})
            self.assertRaises(RuntimeError,client.Dialog,{**self.cfg,'project_id':'b'*20})
