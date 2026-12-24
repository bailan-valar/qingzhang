import test from 'node:test';
import assert from 'node:assert/strict';
import {TagTree, projectTags} from '../domain/tags.mjs';
import {projectCategories} from '../domain/categories.mjs';
import {plan} from '../domain/logic.mjs';
import {sharedView} from '../domain/sharing.mjs';
import {handler} from '../domain/workspace.mjs';

const today = '2026-01-02';
const fixture = () => ({
  revision: 5,
  books: [
    {id:'personal', name:'个人支出', purpose:'个人日常支出'},
    {id:'family', name:'家庭共同开支', purpose:'家庭共同开支'},
  ],
  categories: [], tags: [], accountPrefs: [], accountBases: [], imports: [], batches: [],
  review: {notes:{}, warning:'', version:'5'},
  ledger: [
    {id:'a', date:today, time:'09:00', kind:'支出', amount:2500, net:2500, memo:'午餐', account:'现金',
      purpose:'个人日常支出', book:'个人支出', category:'吃', source:'手动记账', outstanding:0},
    {id:'b', date:today, time:'10:00', kind:'支出', amount:1500, net:1500, memo:'出行', account:'现金',
      purpose:'个人日常支出', book:'个人支出', category:'出行', source:'手动记账', outstanding:0},
  ],
});

function apply(data, action, body, id = 'QZ-new') {
  const result = plan(data, action, {revision:data.revision, ...body}, id, today);
  const tags = new Map((data.tags || []).map(t => [t.id, t]));
  for (const c of result.changes) {
    if (c.kind === 'tag') {
      if (c.value === null) tags.delete(c.key);
      else tags.set(c.key, c.value);
    }
    if (c.kind === 'ledger') {
      const i = data.ledger.findIndex(r => r.id === c.key);
      if (i < 0) data.ledger.push(c.value); else data.ledger[i] = c.value;
    }
  }
  data.tags = [...tags.values()];
  data.revision++;
  return result;
}

test('tag hierarchy has no fixed depth and rejects cycles', () => {
  const data = fixture();
  const depth = 1200;
  data.tags = Array.from({length:depth}, (_, i) => ({
    id:'n' + i, name:'第' + (i + 1) + '级', parentId:i ? 'n' + (i - 1) : '',
  }));
  const tree = new TagTree(data);
  const path = tree.path('n' + (depth - 1));
  assert.equal(path.length, depth);
  assert.equal(path[0], '第1级');
  assert.equal(path.at(-1), '第' + depth + '级');
  assert.throws(() => plan(data, 'tag', {revision:5, op:'move', id:'n0', parentId:'n' + (depth - 1)}, 'ignored', today),
    /不能移到自己或下级标签/);
  const moved = plan(data, 'tag', {revision:5, op:'move', id:'n' + (depth - 1), parentId:''}, 'ignored', today);
  assert.equal(moved.changes[0].kind, 'tag');
  assert.equal(moved.changes[0].value.parentId, '');
});

test('tag operations validate siblings, parents, delete usage and stable IDs', () => {
  const data = fixture();
  const created = apply(data, 'tag', {op:'create', parentId:'', name:' 出行 '}, 't1');
  assert.deepEqual(created.result, {id:'t1'});
  assert.deepEqual(data.tags, [{id:'t1', name:'出行', parentId:''}]);
  apply(data, 'tag', {op:'create', parentId:'t1', name:'交通'}, 't2');
  apply(data, 'tag', {op:'create', parentId:'t1', name:'差旅'}, 't3');
  apply(data, 'tag', {op:'create', parentId:'', name:'餐飲'}, 't4');
  apply(data, 'tag', {op:'create', parentId:'', name:'Work'}, 't5');

  assert.throws(() => plan(data, 'tag', {revision:5, op:'create', parentId:'t1', name:' 交通 '}, 'x', today),
    /同名/);
  assert.throws(() => plan(data, 'tag', {revision:5, op:'create', parentId:'', name:'work'}, 'x', today),
    /同名/);
  assert.throws(() => plan(data, 'tag', {revision:5, op:'create', parentId:'missing', name:'孤儿'}, 'x', today),
    /标签不存在/);
  assert.throws(() => plan(data, 'tag', {revision:5, op:'create', parentId:'', name:'线\n索'}, 'x', today),
    /纯文本|有效的标签/);
  apply(data, 'tag', {op:'rename', id:'t1', name:'交通费'}, 'unused');
  assert.deepEqual(new TagTree(data).path('t2'), ['交通费', '交通']);
  apply(data, 'tag', {op:'move', id:'t2', parentId:'t3'}, 'unused');
  assert.deepEqual(new TagTree(data).path('t2'), ['交通费', '差旅', '交通']);
  assert.throws(() => plan(data, 'tag', {revision:5, op:'move', id:'t1', parentId:'t2'}, 'x', today),
    /不能移到自己或下级标签/);

  apply(data, 'tagging', {ids:['a'], tagIds:['t2']}, 'unused');
  assert.throws(() => plan(data, 'tag', {revision:5, op:'delete', id:'t1'}, 'x', today), /下级标签/);
  assert.throws(() => plan(data, 'tag', {revision:5, op:'delete', id:'t2'}, 'x', today), /已用于正式流水/);
  const gone = apply(data, 'tag', {op:'delete', id:'t4'}, 'unused');
  assert.deepEqual(gone.changes, [{kind:'tag', key:'t4', value:null}]);
  assert.ok(!data.tags.some(t => t.id === 't4'));
});

test('tagging changes only the chosen bills and preserves all other fields', () => {
  const data = fixture();
  apply(data, 'tag', {op:'create', parentId:'', name:'出行'}, 't1');
  apply(data, 'tag', {op:'create', parentId:'t1', name:'出差'}, 't2');
  const before = structuredClone(data.ledger[0]);
  const tagged = plan(data, 'tagging', {revision:5, ids:['a'], tagIds:['t2']}, 'unused', today);
  assert.equal(tagged.changes.length, 1);
  assert.equal(tagged.changes[0].kind, 'ledger');
  assert.equal(tagged.changes[0].key, 'a');
  assert.deepEqual(tagged.changes[0].value, {...before, tagIds:['t2']});
  assert.equal(tagged.changes[0].value.account, before.account);
  assert.equal(tagged.changes[0].value.amount, before.amount);
  assert.deepEqual(data.ledger[0], before);
  data.ledger[0] = tagged.changes[0].value;

  const cleared = plan(data, 'tagging', {revision:5, ids:['a'], tagIds:[]}, 'unused', today).changes[0];
  assert.equal('tagIds' in cleared.value, false);
  assert.deepEqual({...cleared.value}, before);

  assert.throws(() => plan(data, 'tagging', {revision:5, ids:['a'], tagIds:['missing']}, 'x', today), /标签不存在/);
  assert.throws(() => plan(data, 'tagging', {revision:5, ids:['a'], tagIds:['t1','t1']}, 'x', today), /重复/);
  assert.throws(() => plan(data, 'tagging', {revision:5, ids:['a','a'], tagIds:['t1']}, 'x', today), /重复选择账单/);
  assert.throws(() => plan(data, 'tagging', {revision:5, ids:['missing'], tagIds:['t1']}, 'x', today), /账单不存在/);
  assert.throws(() => plan(data, 'tagging', {revision:5, ids:['a'], tagIds:'t1'}, 'x', today), /最多/);
  assert.throws(() => plan(data, 'tagging', {revision:5, ids:['a'], tagIds:Array.from({length:101}, (_, i) => 't' + i)}, 'x', today), /最多/);
});

test('projection resolves live paths and ignores dangling or duplicate tag references', () => {
  const data = fixture();
  data.tags = [
    {id:'t1', name:'出行', parentId:''},
    {id:'t2', name:'出差', parentId:'t1'},
  ];
  data.ledger[0].tagIds = ['t2', 'missing', 't2'];
  data.ledger[1].tagIds = [];
  const projected = projectCategories(data);
  assert.deepEqual(projected.tags, data.tags);
  assert.deepEqual(projected.ledger[0].tagIds, ['t2']);
  assert.equal('tagIds' in projected.ledger[1], false);
  assert.equal(data.ledger[0].tagIds.length, 3);
  data.tags[1].name = '差旅';
  const renamed = projectCategories(data);
  assert.equal(new TagTree(renamed).path('t2').join(' › '), '出行 › 差旅');
  const clean = projectTags({ledger:[{id:'x', tagIds:['t1','t1']}], tags:data.tags});
  assert.deepEqual(clean.ledger[0].tagIds, ['t1']);
});

test('shared views include only tags on visible bills and their ancestors', () => {
  const data = fixture();
  data.tags = [
    {id:'t1', name:'公开父级', parentId:''},
    {id:'t2', name:'公开子级', parentId:'t1'},
    {id:'t3', name:'私密标签', parentId:''},
    {id:'t4', name:'私密子级', parentId:'t3'},
    {id:'t5', name:'未使用标签', parentId:''},
  ];
  data.accountPrefs = [{name:'旅费', book:'旅行'}, {name:'现金', book:'个人支出'}];
  const visibleRow = {...data.ledger[0], id:'shared-row', account:'旅费', memo:'机票', book:'旅行', tagIds:['t2']};
  data.ledger = [
    visibleRow,
    {...data.ledger[1], id:'private-row', account:'现金', memo:'私人记录', book:'个人支出', tagIds:['t4']},
  ];
  const book = {id:'share-id', name:'旅行', purpose:'个人日常支出', role:'viewer', ownerCode:'owner-code'};
  const identity = {accountEmail:'viewer@example.invalid', memberCode:'viewer-code', sharedBooks:[book]};
  const view = sharedView({...data, ledger:[visibleRow]}, {book}, identity);
  assert.deepEqual(view.ledger.map(r => r.id), ['shared-row']);
  assert.deepEqual(view.ledger[0].tagIds, ['t2']);
  assert.deepEqual(view.tags.map(t => t.id).sort(), ['t1','t2']);
  assert.equal(JSON.stringify(view).includes('私密'), false);
  assert.equal(JSON.stringify(view).includes('未使用'), false);
});

test('workspace handler reads tag records and commits tag and tagging actions', async () => {
  let revision = 2;
  let records = [
    ['tag', 't1', {id:'t1', name:'根标签', parentId:''}],
    ['ledger', 'a', {...fixture().ledger[0], tagIds:['t1']}],
  ];
  const commits = [];
  const rpc = async (name, args) => {
    if (name === 'qz_workspace_read') {
      return Response.json({owner:'owner-tag', sessionId:'session-tag', accountEmail:'tag@example.invalid',
        revision, records});
    }
    if (name !== 'qz_workspace_commit') throw Error('unexpected RPC ' + name);
    commits.push(args);
    const next = new Map(records.map(([kind, key, value]) => [kind + '\u001f' + key, {kind, key, value}]));
    for (const {kind, key, value} of args.p_changes) {
      const id = kind + '\u001f' + key;
      if (value === null) next.delete(id); else next.set(id, {kind, key, value});
    }
    records = [...next.values()].map(({kind, key, value}) => [kind, key, value]);
    revision++;
    return Response.json({ok:true, revision});
  };
  const serve = handler(rpc);
  const send = async (action, payload) => {
    const response = await serve(new Request('https://ledger.example/functions/v1/qz-ledger', {
      method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer test-session-token'},
      body:JSON.stringify({action, payload}),
    }));
    return {status:response.status, data:await response.json()};
  };

  const loaded = await send('data', {});
  assert.equal(loaded.status, 200);
  assert.deepEqual(loaded.data.tags, [{id:'t1', name:'根标签', parentId:''}]);
  assert.deepEqual(loaded.data.ledger[0].tagIds, ['t1']);

  const created = await send('tag', {revision:2, op:'create', parentId:'t1', name:'子标签'});
  assert.equal(created.status, 200);
  assert.match(created.data.id, /^QZ-[a-f0-9-]{36}$/);
  assert.equal(commits[0].p_action, 'tag');
  assert.deepEqual(commits[0].p_changes, [{kind:'tag', key:created.data.id, value:{
    id:created.data.id, name:'子标签', parentId:'t1',
  }}]);

  const tagged = await send('tagging', {revision:3, ids:['a'], tagIds:[created.data.id, 't1']});
  assert.equal(tagged.status, 200);
  assert.equal(commits[1].p_action, 'tagging');
  assert.deepEqual(commits[1].p_changes[0].value.tagIds, [created.data.id, 't1']);
  const readback = await send('data', {});
  assert.deepEqual(readback.data.tags, [{id:'t1', name:'根标签', parentId:''},
    {id:created.data.id, name:'子标签', parentId:'t1'}]);
  assert.deepEqual(readback.data.ledger[0].tagIds, [created.data.id, 't1']);
  assert.equal((await send('tagging', {revision:4, ids:['a'], tagIds:['missing']})).status, 400);
  assert.equal(commits.length, 2);
});
