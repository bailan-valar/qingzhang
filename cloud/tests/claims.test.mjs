import test from 'node:test';
import assert from 'node:assert/strict';
import {buildClaims} from '../domain/claims.mjs';

const today='2026-12-23';
function fixture(){
 const row=(id,extra)=>Object.assign({id,date:today,time:'09:00',net:0,outstanding:0,account:'招行卡',source:'手动记账',category:'',sub:''},extra);
 return {
  accountPrefs:[
   {name:'现金',group:'个人资产',ownerType:'本人',owner:'',book:'个人支出',partyKind:'',status:'active'},
   {name:'招行卡',group:'个人资产',ownerType:'本人',owner:'',book:'个人支出',partyKind:'',status:'active'},
   {name:'往来款·老张',group:'往来款',ownerType:'',owner:'',book:'',partyKind:'',status:'active'},
   {name:'往来款·小李',group:'往来款',ownerType:'',owner:'',book:'',partyKind:'',status:'active'},
   {name:'往来款·清零',group:'往来款',ownerType:'',owner:'',book:'',partyKind:'',status:'active'}
  ],
  ledger:[
   row('adv-open',{kind:'支出',amount:100000,net:100000,outstanding:60000,purpose:'公司代报销',company:'星河公司'}),
   row('adv-pay',{kind:'报销回款',amount:40000,original:'adv-open',time:'10:00'}),
   row('adv-settled',{kind:'支出',amount:20000,net:15000,outstanding:0,purpose:'公司代报销',company:'远山公司',time:'09:10'}),
   row('adv-refund',{kind:'退款',amount:5000,original:'adv-settled',time:'10:10'}),
   row('loan-open',{kind:'转账',amount:50000,transferMode:'借款',fromOwner:'本人',toOwner:'张三',account:'招行卡',toAccount:'现金',time:'11:00'}),
   row('loan-repay',{kind:'还款',amount:20000,transferMode:'还款',loanId:'loan-open',account:'现金',toAccount:'招行卡',time:'12:00'}),
   row('legacy-borrow',{kind:'转账',amount:30000,account:'往来款·老张',toAccount:'现金',time:'13:00'}),
   row('legacy-repay',{kind:'转账',amount:10000,account:'现金',toAccount:'往来款·老张',time:'13:10'}),
   row('legacy-receivable',{kind:'转账',amount:12345,account:'现金',toAccount:'往来款·小李',time:'13:20'}),
   row('legacy-zero-out',{kind:'转账',amount:5000,account:'往来款·清零',toAccount:'现金',time:'13:30'}),
   row('legacy-zero-back',{kind:'转账',amount:5000,account:'现金',toAccount:'往来款·清零',time:'13:40'})
  ]
 };
}

test('buildClaims derives advances, loans and legacy balances with linked events', ()=>{
 const claims=buildClaims(fixture()), by=Object.fromEntries(claims.map(c=>[c.key,c]));
 assert.equal(claims.length,6);
 const adv=by['advance:adv-open'];
 assert.equal(adv.direction,'receivable');assert.equal(adv.party,'星河公司');assert.equal(adv.partyKind,'组织');
 assert.equal(adv.principal,100000);assert.equal(adv.settled,40000);assert.equal(adv.outstanding,60000);assert.equal(adv.status,'open');
 assert.deepEqual(adv.records.map(r=>r.id),['adv-pay','adv-open']);
 assert.equal(by['advance:adv-settled'].status,'settled');assert.equal(by['advance:adv-settled'].principal,15000);
 const loan=by['loan:loan-open'];
 assert.equal(loan.direction,'receivable');assert.equal(loan.party,'张三');assert.equal(loan.principal,50000);assert.equal(loan.settled,20000);assert.equal(loan.outstanding,30000);
 assert.equal(loan.records.length,2);
 assert.equal(by['loan:loan-repay'],undefined,'还款是事件，不是另一张往来单');
 const old=by['legacy:往来款·老张'];
 assert.equal(old.direction,'payable');assert.equal(old.party,'老张');assert.equal(old.outstanding,20000);assert.equal(old.status,'open');
 assert.equal(by['legacy:往来款·小李'].direction,'receivable');assert.equal(by['legacy:往来款·小李'].outstanding,12345);
 assert.equal(by['legacy:往来款·清零'].status,'settled');assert.equal(by['legacy:往来款·清零'].outstanding,0);
});

test('legacy counterparty uses saved owner and explicit settled status, and names normalize', ()=>{
 const data=fixture();
 const pref=data.accountPrefs.find(p=>p.name==='往来款·老张');
 pref.owner='张三';pref.partyKind='个人';pref.status='settled';
 const old=buildClaims(data).find(c=>c.key==='legacy:往来款·老张');
 assert.equal(old.party,'张三');assert.equal(old.partyKind,'个人');assert.equal(old.status,'settled');assert.equal(old.outstanding,0);assert.equal(old.settled,20000);
 data.accountPrefs=[{name:'现金',group:'往来款',ownerType:'',owner:'',book:'',partyKind:'',status:'active'}];
 const claim=buildClaims({...data,ledger:[
  {id:'a',date:today,time:'09:00',kind:'转账',amount:100,account:'现金',toAccount:'某卡'},
  {id:'b',date:today,time:'10:00',kind:'转账',amount:100,account:'现金',toAccount:'某卡'}
 ]})[0];
 assert.equal(claim.direction,'payable');assert.equal(claim.outstanding,200);assert.equal(claim.party,'现金');
});
