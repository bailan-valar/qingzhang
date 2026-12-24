// Tag nodes live in the owner's workspace; ledger rows keep stable tag IDs so
// renaming or moving a tag updates every bill without rewriting those bills.
// Traversals are iterative so tag trees have no fixed depth limit.
const tagId = /^[A-Za-z0-9_-]{1,100}$/;
const key = s => s.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const tagChange = (id, value) => ({ kind: 'tag', key: id, value });

function ensure(ok, message) {
  if (!ok) throw new Error(message);
}

export class TagTree {
  constructor(data) {
    this.nodes = new Map();
    for (const node of data.tags || []) {
      if (!node || typeof node.id !== 'string') continue;
      this.nodes.set(node.id, node);
    }
  }

  get(id) {
    const node = this.nodes.get(id);
    ensure(node, '标签不存在，请刷新后重新选择。');
    return node;
  }

  ancestors(id, exclude) {
    const path = [];
    while (id) {
      const node = this.get(id);
      ensure(id !== exclude && path.length < this.nodes.size, '不能移到自己或下级标签中。');
      path.push(node);
      id = node.parentId;
    }
    return path.reverse();
  }

  path(id) {
    const node = this.get(id);
    return this.ancestors(id).map(n => n.name);
  }

  sibling(parentId, name, exclude) {
    const label = key(name);
    return [...this.nodes.values()].find(n =>
      n.id !== exclude && n.parentId === parentId && key(n.name) === label);
  }

  edit(data, { op, id, name, parentId }, newId) {
    const create = op === 'create';
    if (create) {
      ensure(typeof newId === 'string' && tagId.test(newId) && !this.nodes.has(newId),
        '标签编号无效，请刷新。');
      id = newId;
    } else {
      const current = this.get(id);
      if (op === 'delete') {
        ensure(![...this.nodes.values()].some(n => n.parentId === id), '请先移走或删除下级标签。');
        ensure(!(data.ledger || []).some(r => Array.isArray(r.tagIds) && r.tagIds.includes(id)),
          '标签已用于正式流水，请先移除这些账单的标签。');
        return { changes: [tagChange(id, null)], result: {} };
      }
      ensure(op === 'rename' || op === 'move', '请选择标签操作。');
      if (op === 'rename') parentId = current.parentId;
      if (op === 'move') name = current.name;
    }
    ensure(typeof parentId === 'string', '请选择上级标签。');
    ensure(typeof name === 'string' && name.trim() && name.length <= 50 && !/\p{Cf}/u.test(name),
      '请填写有效的标签名称。');
    ensure(!this.sibling(parentId, name, id), '该层级已有同名标签。');
    this.ancestors(parentId, create ? undefined : id);
    return { changes: [tagChange(id, { id, name, parentId })], result: create ? { id } : {} };
  }

  assign(data, { ids, tagIds }) {
    ensure(Array.isArray(ids) && ids.length > 0 && ids.length <= 1500, '请选择 1 至 1500 笔正式流水。');
    const selected = new Set(ids);
    ensure(selected.size === ids.length, '请勿重复选择账单。');
    const rows = (data.ledger || []).filter(r => selected.has(r.id));
    ensure(rows.length === ids.length, '账单不存在或已更新，请刷新后重试。');
    ensure(Array.isArray(tagIds) && tagIds.length <= 100, '每笔账单最多添加 100 个标签。');
    const tags = new Set();
    for (const id of tagIds) {
      ensure(typeof id === 'string' && this.nodes.has(id), '标签不存在或已删除，请刷新后重试。');
      ensure(!tags.has(id), '请勿重复选择同一个标签。');
      tags.add(id);
    }
    return {
      changes: rows.map(r => {
        const value = { ...r };
        if (tags.size) value.tagIds = [...tags];
        else delete value.tagIds;
        return { kind: 'ledger', key: r.id, value };
      }),
      result: {},
    };
  }
}

// Drop references to tags that no longer exist and empty tag lists. This also
// protects old snapshots: rows without tagIds remain byte-for-byte unchanged.
export function projectTags(data) {
  const tags = Array.isArray(data.tags) ? data.tags : [];
  const ids = new Set(tags.map(t => t && t.id));
  const ledger = (data.ledger || []).map(row => {
    if (!Array.isArray(row.tagIds) || !row.tagIds.length) {
      if (!('tagIds' in row)) return row;
      const { tagIds, ...rest } = row;
      return rest;
    }
    const seen = new Set(), kept = [];
    for (const id of row.tagIds) if (ids.has(id) && !seen.has(id)) { seen.add(id); kept.push(id); }
    if (kept.length === row.tagIds.length && kept.every((id, i) => id === row.tagIds[i])) return row;
    if (!kept.length) {
      const { tagIds, ...rest } = row;
      return rest;
    }
    return { ...row, tagIds: kept };
  });
  return { ...data, tags, ledger };
}
