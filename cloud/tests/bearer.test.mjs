import test from 'node:test';
import assert from 'node:assert/strict';
import {plan} from '../domain/logic.mjs';

const today='2026-01-02';
const fixture=()=>({books:[{id:'personal',name:'个人支出',purpose:'个人日常支出'},{id:'family',name:'家庭共同开支',purpose:'家庭共同开支'}],
 ledger:[],categories:[],accountPrefs:[],imports:[],review:{notes:{}}});
const entry=extra=>({类型:'支出',日期:today,金额:'12.30',备注:'合成测试',账户:'现金',一级分类:'吃',支出用途:'个人日常支出',账本:'个人支出',...extra});
const row=(data,extra={})=>plan(data,'manual',{entry:entry(extra)},'bill-bearer',today).changes.find(c=>c.kind==='ledger').value;

test('new expenses persist the bearer separately from category and book', ()=>{
 const personal=row(fixture());
 assert.equal(personal.bearer,'本人');assert.equal(personal.category,'吃');assert.equal(personal.amount,1230);
 const family=row(fixture(),{支出用途:'家庭共同开支',账本:'家庭共同开支'});
 assert.equal(family.bearer,'家庭');assert.equal(family.category,'吃');
 const company=row(fixture(),{支出用途:'公司代报销',账本:'',报销公司:'模拟公司'});
 assert.equal(company.bearer,'公司');assert.equal(company.company,'模拟公司');assert.equal(company.outstanding,company.amount);
 // 娱乐 is a category, not a fourth bearer; the legacy purpose normalizes to personal.
 const fun=row(fixture(),{支出用途:'fucking money',账本:'个人支出'});
 assert.equal(fun.bearer,'本人');
});

test('bearer backfill fills each existing expense exactly once without touching other rows', ()=>{
 const old=[
  {id:'e1',kind:'支出',amount:100,net:100,outstanding:0,purpose:'个人日常支出',book:'个人支出',memo:'旧个人',account:'现金'},
  {id:'e2',kind:'支出',amount:200,net:200,outstanding:0,purpose:'家庭共同开支',book:'家庭共同开支',memo:'旧家庭',account:'现金'},
  {id:'e3',kind:'支出',amount:300,net:300,outstanding:300,purpose:'公司代报销',company:'模拟公司',memo:'旧公司',account:'现金'},
  {id:'e4',kind:'支出',amount:50,net:50,outstanding:0,purpose:'个人日常支出',book:'个人支出',memo:'已有',account:'现金',bearer:'本人'},
  {id:'e5',kind:'收入',amount:500,net:500,outstanding:0,purpose:'',book:'个人支出',memo:'旧收入',account:'现金'}
 ];
 const data={revision:1,ledger:old,accountPrefs:[],books:[],categories:[],imports:[],review:{notes:{}}};
 const first=plan(data,'bearer',{revision:1},'id','2026-12-24');
 assert.equal(first.changes.length,3);
 assert.deepEqual(first.changes.map(c=>c.key),['e1','e2','e3']);
 assert.deepEqual(first.changes.map(c=>c.value.bearer),['本人','家庭','公司']);
 assert.equal(first.changes.find(c=>c.key==='e3').value.outstanding,300);
 assert.equal(first.changes.find(c=>c.key==='e3').value.company,'模拟公司');
 for(const change of first.changes)Object.assign(data.ledger.find(r=>r.id===change.key),change.value);
 const second=plan(data,'bearer',{revision:1},'id','2026-12-24');
 assert.equal(second.changes.length,0);assert.equal(second.noop,true);assert.equal(second.result.backfilled,0);
 assert.deepEqual(data.ledger.find(r=>r.id==='e4').bearer,'本人');
 assert.ok(!('bearer' in data.ledger.find(r=>r.id==='e5')));
});
