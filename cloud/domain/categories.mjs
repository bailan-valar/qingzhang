import { projectTags } from './tags.mjs';

// The old two-column categories are a read-only seed. User changes live in
// qz_records as individual nodes. A renamed node retains its original ID.
const defaults = {
  支出: ['吃', '出行', '住', '日用购物', '健康', '娱乐文化', '人情往来', '工作', '金融费用', '其他'],
  收入: ['工资', '奖金', '投资收益', '其他收入'],
};
export const oldFun = 'fucking money';
export const personal = '个人支出', family = '家庭共同开支';
const defaultBooks = [
  { name: personal, purpose: '个人日常支出' },
  { name: family, purpose: family },
];
// A purpose alone identifies a book only on older rows without an explicit name.
export function bookFor(purpose) {
  if (purpose === '个人日常支出' || purpose === oldFun) return personal;
  if (purpose === family) return family;
  return '';
}
export function bookFields(book, books = defaultBooks) {
  const match = typeof book === 'string' && book && books.find(b => b.name === book);
  ensure(match && ['个人日常支出', family].includes(match.purpose), '账本不存在或无权使用，请刷新后重新选择。');
  return { book, purpose: match.purpose };
}

// Older clients may read an owner's rows without a catalog. Never turn a
// custom book into a built-in one simply because the two share a purpose.
function storedBookFields(row) {
  const fallback = bookFor(row.purpose);
  if (!fallback) return {};
  return { book: row.book || fallback, purpose: row.purpose === oldFun ? '个人日常支出' : row.purpose };
}

const classified = kind => kind === '收入' || kind === '支出';
const key = s => s.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const change = (id, value) => ({ kind: 'category', key: id, value });

function ensure(ok, message) {
  if (!ok) throw new Error(message);
}

const encoder = new TextEncoder();
function seedId(kind, category, sub = '') {
  if (kind === '支出' && category === '娱乐' && !sub) return 'ex_fun';
  const bytes = encoder.encode(JSON.stringify([category, sub]));
  const encoded = btoa(String.fromCharCode(...bytes)).replaceAll('/', '_').replaceAll('+', '-').replace(/=+$/, '');
  return (kind === '支出' ? 'ex_' : 'in_') + encoded;
}

export class CategoryTree {
  constructor(data) {
    this.nodes = new Map();
    this.stored = new Set();
    // Cache only inside this request. Most rows share the same few legacy labels.
    this.seeds = new Map();
    const seed = (kind, name, sub = '') => {
      const key = JSON.stringify([kind, name, sub]);
      if (this.seeds.has(key)) return;
      if (sub) seed(kind, name);
      const id = seedId(kind, name, sub);
      const parentId = sub ? this.seeds.get(JSON.stringify([kind, name, ''])) : '';
      this.nodes.set(id, { id, kind, name: sub || name, parentId });
      this.seeds.set(key, id);
    };
    for (const [kind, roots] of Object.entries(defaults)) for (const name of roots) seed(kind, name);
    const privateSeeds = new Set();
    const used = new Set(this.nodes.keys());
    const edits = Object.values(data.review?.notes || {}).map(n => n.edit).filter(Boolean);
    for (const r of data.ledger || []) {
      if (!classified(r.kind)) continue;
      if (r.categoryId) used.add(r.categoryId);
      else if (r.category) {
        seed(r.kind, r.category, r.sub || '');
        const ids = r.purpose === oldFun ? privateSeeds : used;
        ids.add(this.seeds.get(JSON.stringify([r.kind, r.category, ''])));
        ids.add(this.standardId(r));
      }
    }
    for (const edit of edits) if (edit.categoryId) used.add(edit.categoryId);
    for (const node of data.categories || []) {
      this.stored.add(node.id);
      if (node.deleted) this.nodes.delete(node.id);
      else this.nodes.set(node.id, node);
    }
    // Do not leave duplicates in the old branch just because it was used by
    // legacy entertainment. Keep every seed with manual edits or references.
    for (const node of this.nodes.values()) if (node.parentId && (!privateSeeds.has(node.id)
      || used.has(node.id) || this.stored.has(node.id))) used.add(node.parentId);
    for (const id of privateSeeds) if (!used.has(id) && !this.stored.has(id)) this.nodes.delete(id);
    // If the owner already created 娱乐, retain the original node and its IDs.
    this.funRoot = this.sibling('支出', '', '娱乐')?.id || 'ex_fun';
    if (!this.nodes.has(this.funRoot)) {
      this.nodes.set(this.funRoot, { id: this.funRoot, parentId: '', kind: '支出', name: '娱乐' });
    }
    this.fun = new Map();
    const legacy = [...(data.ledger || []).filter(r => r.kind === '支出' && r.purpose === oldFun),
      ...edits.filter(edit => edit.purpose === oldFun)];
    // Seed legacy labels before resolving any explicit references to them.
    for (const r of legacy) if (!r.categoryId) this.funId(r);
    for (const r of legacy) if (r.categoryId) this.funId(r);
  }

  standardId(r) {
    return r.categoryId || this.seeds.get(JSON.stringify([r.kind, r.category, r.sub || '']));
  }

  // Synthesize independent nodes for the old entertainment purpose. Their
  // immutable IDs are based on the original path, independent of live names.
  funId(r) {
    const signature = JSON.stringify([r.categoryId || '', r.category || '', r.sub || '']);
    if (this.fun.has(signature)) return this.fun.get(signature);
    const parts = r.categoryId ? this.path(r.categoryId, '支出') : [r.category, r.sub].filter(Boolean);
    if (r.categoryId && key(parts[0]) === '娱乐') return r.categoryId;
    if (parts[0] === '娱乐文化' || parts[0] === '娱乐') parts.shift();
    const nodeId = i => 'ex_fun_' + seedId('支出', parts.slice(0, i+1).map(key));
    let parentId = this.funRoot, start = 0;
    // Reuse a moved branch, even if one of its old parents was deleted.
    for (let i = parts.length - 1; i >= 0; i--) {
      const code = nodeId(i);
      if (this.nodes.has(code)) {
        parentId = code;
        start = i + 1;
        break;
      }
    }
    for (let i = start; i < parts.length; i++) {
      const name = parts[i], code = nodeId(i);
      const found = this.nodes.get(code) || this.sibling('支出', parentId, name);
      if (!found) this.nodes.set(code, { id: code, kind: '支出', name, parentId });
      parentId = found?.id || code;
    }
    this.fun.set(signature, parentId);
    return parentId;
  }

  assignment(r) {
    if (!classified(r.kind)) return '';
    return r.kind === '支出' && r.purpose === oldFun ? this.funId(r) : this.standardId(r);
  }

  get(id, kind) {
    const node = this.nodes.get(id);
    ensure(node, '分类不存在，请刷新并重新选择。');
    ensure(kind === undefined || node.kind === kind, '收入和支出分类不能混用。');
    return node;
  }

  // Iterative in both directions: a deep tree never consumes the JS call stack.
  ancestors(id, kind, exclude) {
    const path = [];
    while (id) {
      ensure(id !== exclude && path.length < this.nodes.size, '不能移到自己或下级分类中。');
      const node = this.get(id, kind);
      path.push(node);
      id = node.parentId;
    }
    return path.reverse();
  }

  path(id, kind) {
    const node = this.get(id, kind);
    return this.ancestors(id, node.kind).map(n => n.name);
  }

  rootName(row) {
    const id = this.assignment(row);
    return id ? this.path(id, row.kind)[0] : row.category;
  }

  sibling(kind, parentId, name, exclude) {
    const label = key(name);
    return [...this.nodes.values()].find(n =>
      n.id !== exclude && n.kind === kind && n.parentId === parentId && key(n.name) === label);
  }

  // Older clients can still submit names. Only seed a new legacy path if its
  // ID has never been moved, renamed or deleted by an explicit tree edit.
  legacy(kind, name, sub) {
    const root = this.sibling(kind, '', name);
    const rootId = seedId(kind, name);
    if (!root) {
      ensure(kind === '收入' && !this.stored.has(rootId), '请检查一级分类或重新选择分类。');
    }
    const parentId = root?.id || rootId;
    const leaf = sub ? this.sibling(kind, parentId, sub) : root;
    const id = seedId(kind, name, sub);
    if (leaf) {
      return leaf.id === id ? '' : leaf.id;
    }
    ensure((root || name.length <= 50) && sub.length <= 50 && !/\p{Cf}/u.test(name + sub),
      '新分类名称最多 50 个字符，不能包含不可见字符。');
    ensure(parentId === rootId && !this.stored.has(id), '请在分类管理中新建分类后再选择。');
    return '';
  }

  edit(data, { op, id, name, kind, parentId }, newId) {
    const create = op === 'create';
    if (create) {
      ensure(classified(kind), '请选择收入或支出分类。');
      ensure(typeof newId === 'string' && /^[A-Za-z0-9_-]+$/.test(newId)
        && !this.nodes.has(newId) && !this.stored.has(newId), '分类编号无效，请刷新。');
      id = newId;
    } else {
      ensure(id !== this.funRoot, '娱乐是固定的一级分类，可以调整其子分类。');
      const current = this.get(id);
      kind = current.kind;
      if (op === 'delete') {
        ensure(![...this.nodes.values()].some(n => n.parentId === id), '请先移走或删除下级分类。');
        ensure(!data.ledger.some(r => r.categoryId === id || this.assignment(r) === id), '分类已用于正式流水，请先调整这些流水。');
        ensure(!Object.values(data.review?.notes || {}).some(n => n.edit?.categoryId === id ||
          (n.edit?.purpose === oldFun && this.funId(n.edit) === id)),
          '分类已用于核对意见，请先调整这些意见。');
        // A deleted legacy root must stay hidden across reloads, even if its old
        // spelling also appears in the original fields of a moved descendant.
        const value = /^(ex|in)_/.test(id) ? { id, deleted: true } : null;
        return { changes: [change(id, value)], result: {} };
      }
      if (op === 'move') name = current.name;
      if (op === 'rename') parentId = current.parentId;
    }
    ensure(typeof parentId === 'string', '请选择上级分类。');
    this.ancestors(parentId, kind, id);
    ensure(!this.sibling(kind, parentId, name, id), '该层级已有同名分类。');
    return { changes: [change(id, { id, kind, name, parentId })], result: create ? { id } : {} };
  }

  // Persist the branch before moving the last source transaction away from
  // the legacy purpose. Other rows, descendant nodes or reviews may use it.
  keepBranch(r, keep) {
    const old = this.assignment(r);
    if (!old || (r.categoryId && r.purpose !== oldFun)) return;
    for (const n of this.ancestors(old, r.kind)) {
      if (!this.stored.has(n.id) && n.id !== this.funRoot) keep.set(n.id, n);
    }
    if (!r.categoryId && r.category) {
      for (const id of [seedId(r.kind, r.category), this.standardId(r)]) {
        if (this.nodes.has(id) && !this.stored.has(id)) keep.set(id, this.nodes.get(id));
      }
    }
  }

  assignBook(data, { ids, book }) {
    const fields = bookFields(book, data.books);
    ensure(Array.isArray(ids) && ids.length && ids.length <= 1500, '请选择 1 至 1500 笔支出原单。');
    const selected = new Set(ids);
    const rows = data.ledger.filter(r => selected.has(r.id));
    ensure(rows.every(r => r.transferMode !== '收支'), '跨账本收支不能单独移动到账本。');
    ensure(selected.size === ids.length && rows.length === ids.length &&
      rows.every(r => r.kind === '支出' && bookFor(r.purpose)),
      '只能移动非公司代报销的支出原单，不能重复选择。');
    const keep = new Map();
    const changes = [];
    for (const r of rows) {
      const value = { ...r, ...fields };
      if (r.purpose === oldFun) {
        this.keepBranch(r, keep);
        value.categoryId = this.assignment(r);
      }
      changes.push({ kind: 'ledger', key: r.id, value });
    }
    for (const r of data.ledger) if (r.kind === '退款' && selected.has(r.original)) {
      changes.push({ kind: 'ledger', key: r.id, value: { ...r, ...fields } });
    }
    for (const [id, node] of keep) changes.push(change(id, node));
    return { changes, result: {} };
  }

  classify(data, { ids, categoryId }) {
    ensure(Array.isArray(ids) && ids.length && ids.length <= 1500, '请选择 1 至 1500 笔正式流水。');
    const selected = new Set(ids);
    const target = this.get(categoryId);
    const rows = data.ledger.filter(r => selected.has(r.id));
    ensure(selected.size === ids.length && rows.length === ids.length && rows.every(r => r.kind === target.kind),
      '请只选择同一收支方向的正式原单，不可重复选择。');
    const changes = [];
    const keep = new Map();
    for (const r of rows) {
      this.keepBranch(r, keep);
      const book = r.purpose === oldFun ? storedBookFields(r) : {};
      changes.push({ kind: 'ledger', key: r.id, value: { ...r, ...book, categoryId } });
    }
    for (const [id, node] of keep) changes.push(change(id, node));
    return { changes, result: {} };
  }
}

// Apply live names only when serializing a read. All mutations, including
// company and credit changes, continue to work against original stored rows.
export function projectCategories(data) {
  data = projectTags(data);
  const tree = new CategoryTree(data);
  const originals = new Map(data.ledger.map(r => [r.id, r]));
  const ledger = data.ledger.map(r => {
    const original = ['退款', '报销回款'].includes(r.kind) ? originals.get(r.original) : r;
    if (original?.kind === '支出') r = { ...r, ...storedBookFields(original) };
    const categoryId = original && tree.assignment(original);
    if (!categoryId) return r;
    const categoryPath = tree.path(categoryId, original.kind);
    return { ...r, categoryId, categoryPath, category: categoryPath[0], sub: categoryPath[1] || '' };
  });
  const notes = { ...data.review.notes };
  for (const [id, note] of Object.entries(notes)) {
    if (!note.edit) continue;
    const edit = { ...note.edit, ...storedBookFields(note.edit) };
    if (note.edit.purpose === oldFun) edit.categoryId = tree.funId(note.edit);
    if (edit.categoryId) {
      edit.categoryPath = tree.path(edit.categoryId);
      edit.category = edit.categoryPath.join(' / ');
    }
    notes[id] = { ...note, edit };
  }
  return { ...data, categories: [...tree.nodes.values()], ledger, review: { ...data.review, notes } };
}
