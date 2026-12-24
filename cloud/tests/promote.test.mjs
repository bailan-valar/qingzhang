import test from 'node:test';
import assert from 'node:assert/strict';
import {plan} from '../domain/logic.mjs';

const today = '2026-12-24';
const row = (id, scope, source, batch, patch = {}) => ({
  id, scope, source, batch, row: id, date: '2026-11-10', time: '12:00:00', kind: '支出',
  amount: 1000, party: `商户${id}`, product: `商品${id}`, state: '成功', account: '微信零钱',
  suggestion: '', issues: ['原提示'], posted: [], links: [], status: '待审核', ...patch,
});

function fixture() {
  return {
    revision: 5,
    ledger: [],
    imports: [
      row(1, 'live', '微信导入', 'WX-0001', {status: '已入账', posted: ['b1']}),
      row(5, 'live', '支付宝导入', 'ALI-0001', {status: '待审核', issues: ['现有提示']}),
      row(1, 'test', '微信导入', 'WX-0001', {party: '商户1'}),
      row(2, 'test', '支付宝导入', 'ALI-0001', {amount: 2000}),
      row(20, 'test', '支付宝导入', 'ALI-0002', {amount: 3000}),
      row(30, 'test', '支付宝导入', 'ALI-0001', {amount: 4000, status: '已排除'}),
    ],
    batches: [
      {id: 'WX-0001', source: '微信导入', scope: 'live', date: '2026-12-01 10:00', total: 1, added: 1, ids: [1]},
      {id: 'ALI-0001', source: '支付宝导入', scope: 'live', date: '2026-12-01 10:00', total: 1, added: 1, ids: [5]},
      {id: 'WX-0001', source: '微信导入', scope: 'test', date: '2026-12-01 10:00', total: 1, added: 1, ids: [1]},
      {id: 'ALI-0001', source: '支付宝导入', scope: 'test', date: '2026-12-01 10:00', total: 2, added: 2, ids: [2, 30]},
      {id: 'ALI-0002', source: '支付宝导入', scope: 'test', date: '2026-12-01 10:00', total: 1, added: 1, ids: [20]},
    ],
    review: {
      notes: {
        '1': {batch: 'WX-0001', row: 1, date: '2026-11-10', amount: 1000, stage: '初判', summary: '旧摘要1', advice: '旧建议1'},
        '2': {batch: 'ALI-0001', row: 2, date: '2026-11-10', amount: 2000, stage: '已有草稿', summary: '旧摘要2'},
        '30': {batch: 'ALI-0001', row: 30, date: '2026-11-10', amount: 4000, stage: '已排除', summary: '排除摘要'},
      },
    },
  };
}

test('promote_test moves unique rows to live, merges duplicates, preserves notes and clears test scope', () => {
  const data = fixture();
  const out = plan(data, 'review', {revision: 5, op: 'promote_test'}, 'QZ-migrate', today, '10:10');
  assert.equal(out.result.migrated, 3);
  assert.equal(out.result.merged, 1);
  assert.equal(out.result.notes, 3);
  assert.equal(out.result.remainingTest, 0);
  assert.equal(new Set(out.changes.map(c => c.kind + '|' + c.key)).size, out.changes.length, 'no duplicate change keys');

  const imports = out.changes.filter(c => c.kind === 'import');
  assert.equal(imports.filter(c => c.value === null).length, 4, 'all old test rows deleted');
  assert.ok(!imports.some(c => c.value && c.value.scope === 'test'));
  const newRows = imports.filter(c => c.value && c.value.id >= 10001);
  assert.equal(newRows.length, 3);
  const migrated = newRows.find(c => c.value.migratedFrom.id === 2).value;
  assert.equal(migrated.id, 10002);
  assert.equal(migrated.scope, 'live');
  assert.equal(migrated.status, '待审核');
  assert.equal(migrated.legacyReviews[0].summary, '旧摘要2');
  assert.equal(migrated.batch, 'ALI-0002');
  const excluded = newRows.find(c => c.value.migratedFrom.id === 30).value;
  assert.equal(excluded.status, '已排除');
  assert.equal(excluded.resolution.reason, '测试区已排除（迁移保留）');

  const merged = imports.find(c => c.value && c.value.id === 1 && c.value.migratedFromTests).value;
  assert.equal(merged.status, '已入账');
  assert.deepEqual(merged.posted, ['b1']);
  assert.equal(merged.legacyReviews[0].summary, '旧摘要1');
  assert.deepEqual(merged.migratedFromTests, [{id: 1, batch: 'WX-0001', row: 1}]);
  const notMerged = imports.find(c => c.value && c.value.id === 5);
  assert.equal(notMerged, undefined, 'the live pending row was not changed by a non-matching test row');

  const batches = out.changes.filter(c => c.kind === 'batch');
  assert.equal(batches.filter(c => c.value === null).length, 3);
  const created = batches.filter(c => c.value && c.value.scope === 'live');
  assert.equal(created.length, 2);
  assert.deepEqual(created.map(c => c.value.id).sort(), ['ALI-0002', 'ALI-0003']);
  const first = created.find(c => c.value.id === 'ALI-0002').value;
  assert.deepEqual(first.ids, [10002, 10030]);
  assert.equal(first.total, 2);
  assert.equal(first.migratedFrom, 'test');
  assert.equal(created.find(c => c.value.id === 'ALI-0003').value.ids[0], 10020);
  assert.equal(out.changes.filter(c => c.kind === 'note' && c.value === null).length, 3);
});

test('promote_test refuses ambiguity and an empty test scope', () => {
  const data = fixture();
  data.imports.push(row(1, 'test', '微信导入', 'WX-0001', {amount: 9999}));
  data.imports.push(row(1, 'live', '微信导入', 'WX-0001', {amount: 9999, status: '已入账'}));
  assert.throws(() => plan(data, 'review', {revision: 5, op: 'promote_test'}, 'QZ', today, '10:10'), /无法安全合并/);
  const empty = fixture();
  empty.imports = empty.imports.filter(r => r.scope !== 'test');
  assert.throws(() => plan(empty, 'review', {revision: 5, op: 'promote_test'}, 'QZ', today, '10:10'), /没有测试导入库/);
});
