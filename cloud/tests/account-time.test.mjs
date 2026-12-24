import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

// Exercise the actual browser calculation without a network or a personal ledger.
const src=readFileSync(new URL('../ui/accounts.js',import.meta.url),'utf8');
const accountBook=runInNewContext(src+'\naccountBook');
const date='2025-02-15';
const day='2025-02-16';
const assets='测试储蓄卡(1234)', debt='测试信用卡(5678)';
const spend=(time,amount,extra={})=>({date,time,kind:'支出',account:assets,amount,...extra});
function portfolio(ledger,time='09:10'){
  const data={ledger,reviewRows:[],accountBases:[
    {name:assets,date,amount:10000,...(time?{time}:{})},
    {name:debt,date,amount:-7000,time:'09:00'}
  ]};
  const book=accountBook(data,'2025-02',day);
  return {book,savings:book.list.find(x=>x.name===assets),card:book.list.find(x=>x.name===debt)};
}

test('基准分钟末已包含，下一分钟起的交易、退款和转账各算一次',()=>{
  const {book,savings,card}=portfolio([
    spend('09:09',100),spend('09:10',200),spend('09:10:59',300),
    spend('09:11',450,{account:'测试储蓄卡（1234）'}),
    spend('09:12',4000,{kind:'还款',toAccount:debt}),
    spend('09:13',50,{kind:'退款'}),
    spend('',120,{date:day,kind:'报销回款'}),
    spend('00:01',500,{date:'2025-02-17'})
  ]);
  assert.equal(savings.balance,5720);
  assert.equal(card.balance,-3000);
  assert.equal(book.net,2720);
  assert.equal(savings.missingTime,0);
});

test('同日缺少时间只影响相关时分基准，日终仍从次日累计',()=>{
  const rows=[spend('',10),spend('25:61',20),spend('14:00',30),spend('',40,{date:day})];
  const uncertain=portfolio(rows);
  assert.equal(uncertain.savings.missingTime,2);
  assert.equal(uncertain.savings.balance,null);
  assert.equal(uncertain.book.measured,1);
  assert.equal(uncertain.book.net,-7000);
  const legacy=portfolio(rows,'');
  assert.equal(legacy.savings.balance,9960);
  assert.equal(legacy.savings.missingTime,0);
  assert.equal(legacy.savings.out,100);
});

test('两端各用自己的盘点时间，同一笔还款可以只影响其中一端',()=>{
  const {savings,card}=portfolio([spend('09:05',300,{kind:'还款',toAccount:debt})]);
  assert.equal(savings.balance,10000);
  assert.equal(card.balance,-6700);
});
