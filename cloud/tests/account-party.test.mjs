import test from 'node:test';
import assert from 'node:assert/strict';
import {plan} from '../domain/logic.mjs';

const books=[{id:'personal',name:'个人支出',purpose:'个人日常支出'}];
const today='2026-01-02';
const base=()=>({
  books,ledger:[],categories:[],imports:[],review:{notes:{}},accountBases:[],
  accountPrefs:[{name:'现金',alias:'',group:'个人资产',ownerType:'本人',owner:'',book:'个人支出',base:null}]
});
const body=(extra={})=>({revision:1,name:'现金',alias:'',group:'个人资产',ownerType:'本人',owner:'',book:'个人支出',base:null,...extra});
const prefOf=data=>plan(data,'account',body(),'x',today,'12:00').changes.find(c=>c.kind==='pref').value;

test('旧账户资料缺新字段时默认未指定对象类型、状态正常', ()=>{
  const data=base();
  const pref=plan(data,'account',body(),'x',today,'12:00').changes.find(c=>c.kind==='pref').value;
  assert.equal(pref.partyKind,'');
  assert.equal(pref.status,'active');
});

test('往来对象类型和已结清隐藏状态可以保存、读回并沿用', ()=>{
  const data=base();
  const first=plan(data,'account',body({partyKind:'个人',status:'settled'}),'x',today,'12:00').changes.find(c=>c.kind==='pref').value;
  assert.equal(first.partyKind,'个人');
  assert.equal(first.status,'settled');
  data.accountPrefs=[first];
  // A partial legacy edit without the new fields keeps the values just saved.
  const second=plan(data,'account',body({alias:'备用金'}),'x',today,'12:00').changes.find(c=>c.kind==='pref').value;
  assert.equal(second.alias,'备用金');
  assert.equal(second.partyKind,'个人');
  assert.equal(second.status,'settled');
  assert.equal(second.ownerType,'本人');
});

test('往来对象类型只接受个人/组织/未指定，状态只接受正常/已结清', ()=>{
  const badKind=body({partyKind:'公司'});
  assert.throws(()=>plan(base(),'account',badKind,'x',today,'12:00'),/个人或组织/);
  const badStatus=body({status:'hidden'});
  assert.throws(()=>plan(base(),'account',badStatus,'x',today,'12:00'),/账户状态无效/);
  for(const partyKind of ['','个人','组织']){
    assert.equal(prefOf(base())===undefined,false);
    assert.equal(plan(base(),'account',body({partyKind}),'x',today,'12:00').changes.find(c=>c.kind==='pref').value.partyKind,partyKind);
  }
});
