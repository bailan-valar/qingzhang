import test from 'node:test';
import assert from 'node:assert/strict';
import {plan} from '../domain/logic.mjs';
import {buildClaims, storedClaims} from '../domain/claims.mjs';

function fixture(){
 return {revision:7,ledger:[
  {id:'adv1',date:'2026-01-02',time:'09:00',kind:'支出',amount:10000,net:10000,outstanding:10000,purpose:'公司代报销',company:'模拟公司',account:'现金',category:'差旅',memo:'模拟垫付',source:'手动记账'}
 ],accountPrefs:[],books:[],categories:[],imports:[],review:{notes:{}},counterparties:[],claimRecords:[],claimLinks:[]};
}
function apply(data,changes){
 for(const c of changes){
  const key={counterparty:'counterparties',claim:'claimRecords',claimLink:'claimLinks'}[c.kind];
  if(c.value===null)data[key]=data[key].filter(x=>x.id!==c.key);
  else{const i=data[key].findIndex(x=>x.id===c.key);if(i<0)data[key].push(c.value);else data[key][i]=c.value;}
 }
 return data;
}

test('claim action syncs claimStore exactly once and then becomes a noop', ()=>{
 const data=fixture();
 const first=plan(data,'claim',{revision:7},'id','2026-12-24');
 assert.equal(first.changes.length,3);
 assert.deepEqual(first.changes.map(c=>c.kind).sort(),['claim','claimLink','counterparty']);
 assert.ok(first.changes.every(c=>c.kind!=='claimLink'||/::.*::(originate|settle|refund|link)$/.test(c.key)));
 apply(data,first.changes);
 const derived=buildClaims(data), persisted=storedClaims(data);
 assert.equal(persisted.length,derived.length);
 for(const want of derived){
  const got=persisted.find(c=>c.key===want.key);
  assert.ok(got,'stored claim missing '+want.key);
  for(const field of ['kind','direction','party','partyKind','nature','date','principal','settled','outstanding','status','legacy','srcId'])
   assert.deepEqual(got[field],want[field],field+' differs for '+want.key);
  assert.deepEqual(got.records.map(r=>r.id),want.records.map(r=>r.id));
 }
 const second=plan(data,'claim',{revision:7},'id','2026-12-24');
 assert.equal(second.changes.length,0);
 assert.equal(second.noop,true);
 assert.equal(second.result.synced,true);
 assert.deepEqual(second.result.counts,{counterparties:1,claims:1,links:1});
});

test('claim action updates changed links and removes stale records without touching the ledger', ()=>{
 const data=fixture();
 apply(data,plan(data,'claim',{revision:7},'id','2026-12-24').changes);
 // A new reimbursement arrives, as the ledger would change in a later transaction.
 data.ledger.push({id:'pay1',date:'2026-01-03',time:'10:00',kind:'报销回款',amount:4000,original:'adv1',account:'现金',category:'差旅',memo:'模拟回款',source:'手动记账',net:0,outstanding:0,purpose:'公司代报销',company:'模拟公司'});
 data.ledger[0]={...data.ledger[0],net:10000,outstanding:6000};
 const ledgerBefore=JSON.stringify(data.ledger);
 const next=plan(data,'claim',{revision:7},'id','2026-12-24');
 assert.ok(next.changes.some(c=>c.kind==='claimLink'&&c.key==='advance:adv1::pay1::settle'));
 assert.equal(JSON.stringify(data.ledger),ledgerBefore);
 assert.equal(data.ledger.length,2);
 // Remove a stale stored link: the sync must delete it explicitly.
 data.claimLinks.push({id:'stale-link',claimId:'x',entryId:'y',role:'link',amount:1});
 const cleanup=plan(data,'claim',{revision:7},'id','2026-12-24');
 assert.ok(cleanup.changes.some(c=>c.kind==='claimLink'&&c.key==='stale-link'&&c.value===null));
});
