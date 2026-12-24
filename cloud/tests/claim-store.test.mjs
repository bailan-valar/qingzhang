import test from 'node:test';
import assert from 'node:assert/strict';
import {toClaimStore} from '../domain/claim-store.mjs';

test('claim store projection is deterministic and links many events to one claim', ()=>{
 const claims=[
  {key:'advance:A1',kind:'advance',direction:'receivable',party:'模拟公司',partyKind:'组织',nature:'报销垫付',date:'2026-01-01',
   principal:10000,status:'open',srcId:'A1',records:[{id:'A1',amount:10000,kind:'支出'},{id:'R1',amount:3000,kind:'报销回款'},{id:'F1',amount:1000,kind:'退款'}]},
  {key:'loan:L1',kind:'loan',direction:'payable',party:'张三',partyKind:'个人',nature:'借款',date:'2026-01-02',
   principal:5000,status:'open',srcId:'L1',records:[{id:'L1',amount:5000,transferMode:'借款'},{id:'P1',amount:2000,transferMode:'还款'}]},
  {key:'legacy:往来款·张三',kind:'legacy',direction:'settled',party:'张三',partyKind:'个人',nature:'往来款余额',date:'',principal:0,status:'settled',srcId:'往来款·张三',records:[]}
 ];
 const a=toClaimStore(claims),b=toClaimStore(claims);
 assert.deepEqual(a,b,'repeated projection must have stable ids and order');
 assert.deepEqual(a.counterparties.map(c=>c.name).sort(),['张三','模拟公司']);
 assert.equal(a.claims.length,3);
 assert.equal(a.claims.find(c=>c.id==='legacy:往来款·张三').legacy,true);
 const links=a.links.filter(l=>l.claimId==='advance:A1');
 assert.deepEqual(links.map(l=>l.role),['originate','settle','refund']);
 assert.deepEqual(links.map(l=>l.id),['advance:A1::A1::originate','advance:A1::R1::settle','advance:A1::F1::refund']);
 assert.deepEqual(a.links.filter(l=>l.claimId==='loan:L1').map(l=>l.role),['originate','settle']);
 assert.equal(a.claims.find(c=>c.id==='advance:A1').counterpartyId,'party:组织:模拟公司');
 assert.equal(a.claims.find(c=>c.id==='legacy:往来款·张三').counterpartyId,'party:个人:张三');
});
