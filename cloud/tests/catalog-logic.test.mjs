import test from 'node:test';
import assert from 'node:assert/strict';
import {CategoryTree, oldFun, projectCategories} from '../domain/categories.mjs';
import {plan} from '../domain/logic.mjs';

const individual = '个人日常支出', household = '家庭共同开支';
const books = [
  {id:'personal', name:'个人支出', purpose:individual},
  {id:'family', name:household, purpose:household},
  {id:'b1', name:'旅行', purpose:individual},
  {id:'b2', name:'装修', purpose:household},
  {id:'b3', name:'摄影', purpose:individual},
];
const today = '2026-01-02';
const expense = {类型:'支出', 日期:today, 金额:'5.40', 备注:'示例', 账户:'现金', 一级分类:'吃', 账本:'旅行'};
const fixture = () => ({
  books, ledger:[], categories:[], accountPrefs:[], imports:[], review:{notes:{}},
});
const manual = (data, entry, id='bill') => plan(data, 'manual', {entry}, id, today).changes;
const values = (changes, kind='ledger') => changes.filter(c=>c.kind===kind).map(c=>c.value);

test('the explicit book survives category projection, classification, refund and moving the original', ()=>{
  const data = fixture();
  const [bill] = values(manual(data, expense));
  assert.equal(bill.purpose, individual);
  assert.equal(bill.book, '旅行');
  data.ledger = [bill];
  data.ledger = values(manual(data, {类型:'退款', 日期:today, 金额:'1', 备注:'示例退回', 账户:'现金', 原单:bill.id}, 'refund'));
  assert.deepEqual(data.ledger.map(r=>r.book), ['旅行','旅行']);
  const categoryId = new CategoryTree(data).sibling('支出','','出行').id;
  const [updated] = values(plan(data, 'classify', {ids:[bill.id],categoryId}).changes);
  assert.equal(updated.book, '旅行');
  // Older credit rows may have no book or still carry their pre-move name.
  data.ledger = [updated, {...data.ledger[0], book:'个人支出'}];
  for (const row of projectCategories(data).ledger) {
    assert.equal(row.book, '旅行');
    assert.equal(row.category, '出行');
  }
  data.ledger = values(plan(data, 'book', {ids:[bill.id],book:'装修'}).changes);
  assert.equal(data.ledger.length, 2);
  for (const row of projectCategories(data).ledger) {
    assert.equal(row.book, '装修');
    assert.equal(row.purpose, household);
    assert.equal(row.category, '出行');
  }
});

test('income may carry an explicit book without acquiring a spending purpose', ()=>{
  const data = fixture();
  const entry = {类型:'收入', 日期:today, 金额:'50', 备注:'示例', 账户:'现金', 一级分类:'其他收入'};
  for (const name of [undefined, '', '装修', household]) {
    const [row] = values(manual(data, name===undefined ? entry : {...entry,账本:name}));
    assert.equal(row.purpose, '');
    assert.equal(row.book, name || undefined);
    assert.equal(projectCategories({...data,ledger:[row]}).ledger[0].book, row.book);
  }
  for (const name of ['其他人的账本', '公司代报销', [], null, 0]) {
    assert.throws(()=>manual(data, {...entry,账本:name}), /账本/);
  }
  assert.throws(()=>manual(data, {...entry,账本:'装修',支出用途:household}), /字段/);
});

test('only names in the current catalog are accepted, with a consistent purpose', ()=>{
  const data = fixture();
  for (const 账本 of ['未定义','公司代报销','旅行 ',['旅行'],false,null]) {
    assert.throws(()=>manual(data, {...expense,账本}), /账本/);
    assert.throws(()=>plan(data, 'book', {ids:['bill'],book:账本}), /账本/);
  }
  for (const 支出用途 of [household,'公司代报销','无效']) {
    assert.throws(()=>manual(data, {...expense,支出用途}), /不一致/);
  }
  const limited = {...data, books:[books[2]]};
  assert.equal(values(manual(limited, {...expense,支出用途:individual}))[0].book, '旅行');
  assert.throws(()=>manual(limited, {...expense,账本:'个人支出'}), /账本/);
  assert.throws(()=>manual(limited, {...expense,账本:'',支出用途:individual}), /账本/);
  assert.throws(()=>manual({...data,books:[]}, expense), /账本/);
  delete data.books;
  assert.throws(()=>manual(data, expense), /账本/);
  data.ledger = values(manual(data, {...expense,账本:'',支出用途:household}));
  assert.equal(projectCategories(data).ledger[0].book, household);
});

test('legacy entertainment normalization keeps an explicit custom book for bills and review edits', ()=>{
  const data = fixture();
  const changes = manual(data, {...expense,支出用途:oldFun});
  data.ledger = values(changes);
  data.categories = values(changes,'category');
  const [projected] = projectCategories(data).ledger;
  assert.equal(projected.book,'旅行');
  assert.equal(projected.purpose,individual);
  assert.equal(projected.category,'娱乐');
  const link = {batch:'sim',row:2,date:today,amount:200};
  data.imports = [{...link,scope:'test',source:'支付宝导入',id:7,kind:'支出',status:'待审核'}];
  data.review.notes[7] = {...link,stage:'初判'};
  const review = fields => plan(data, 'review', {changes:[{id:7,status:'待查',...fields}]}).changes;
  assert.throws(()=>review({book:'未定义'}), /账本/);
  assert.throws(()=>review({book:'装修',purpose:individual}), /不一致/);
  for (const fields of [{book:'装修'},{book:'摄影',purpose:oldFun,category:'电影'}]) {
    const patch = review(fields);
    data.review.notes[7] = values(patch,'note')[0];
    data.categories.push(...values(patch,'category'));
    const {edit} = projectCategories(data).review.notes[7];
    assert.equal(edit.book,fields.book);
    assert.equal(edit.purpose,fields.book==='装修'?household:individual);
    assert.equal(data.ledger.length,1);
  }
});

test('transfers use both account books even when they have the same purpose', ()=>{
  const data = fixture();
  const pref = (name,book) => values(plan(data, 'account',
    {name,book,ownerType:'本人',group:'个人资产',base:null}).changes,'pref')[0];
  assert.throws(()=>pref('现金','未定义'),/账本/);
  data.accountPrefs = [pref('现金','旅行'),pref('备用金','摄影')];
  const tree = new CategoryTree(data);
  const move = {类型:'转账',转账性质:'收支',日期:today,金额:'2.03',备注:'示例',转出账户:'现金',转入账户:'备用金',
    支出分类编号:tree.sibling('支出','','出行').id,收入分类编号:tree.sibling('收入','','其他收入').id};
  data.ledger = values(manual(data, move));
  const [outgoing, incoming] = projectCategories(data).ledger;
  assert.equal(outgoing.transferId,incoming.transferId);
  assert.equal(outgoing.purpose,individual);
  assert.equal(incoming.purpose,'');
  assert.equal(outgoing.book,'旅行');
  assert.equal(incoming.book,'摄影');
  assert.equal(incoming.fromBook,'旅行');
  assert.equal(outgoing.toBook,'摄影');
  assert.throws(()=>plan(data,'book',{ids:[outgoing.id],book:'装修'}),/跨账本/);
  data.accountPrefs[1].book = '不存在';
  assert.throws(()=>manual(data, move), /账本/);
});

test('review enforces direction on every edit and keeps income books purpose-free', ()=>{
  const data = fixture();
  const tree = new CategoryTree(data);
  const food = tree.sibling('支出','','吃').id, salary = tree.sibling('收入','','工资').id;
  const link = {batch:'sim',row:2,date:today,amount:200};
  data.imports = [
    {...link,scope:'test',source:'支付宝导入',id:7,kind:'支出',status:'待审核'},
    {...link,scope:'test',source:'支付宝导入',id:8,kind:'收入',status:'待审核'},
  ];
  data.review.notes = {
    7: {...link,stage:'初判'},
    8: {...link,stage:'初判'},
  };
  const review = (id, fields) => plan(data, 'review', {changes:[{id,status:'待查',...fields}]}, '', today).changes;
  // 支出记录不能经过普通（非 assisted）编辑写入收入分类。
  assert.throws(()=>review(7, {categoryId:salary}), /收入和支出分类不能混用/);
  assert.throws(()=>review(7, {book:'装修',categoryId:salary}), /收入和支出分类不能混用/);
  // 收入可以指定所属账本，但不应被写成一个支出用途。
  const [change] = review(8, {book:'装修',categoryId:salary});
  assert.equal(change.value.edit.book, '装修');
  assert.equal(change.value.edit.purpose, '');
  assert.equal(change.value.edit.categoryId, salary);
  assert.throws(()=>review(8, {purpose:individual}), /收入不能选择支出用途/);
});
