import {CategoryTree,projectCategories} from './categories.mjs';
import {TagTree} from './tags.mjs';

export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const key = name => name.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
const reserved = new Set(['个人支出','家庭共同开支','个人日常支出','个人娱乐','公司代报销','全部账本',
  'fucking money','账本未设','合并支出','未指定','待确认','unset'].map(key));
function check(ok, message) {
  if (!ok) throw Error(message);
}
function label(value, max, title) {
  const s = typeof value === 'string' ? value.trim() : '';
  check(s && s.length <= max && !/[\p{C}\p{Zl}\p{Zp}<>|]/u.test(s)
    && !/\d{11}/u.test(key(s).replaceAll('-','')), title+'须为 1 至 '+max+' 个可见字符，请勿填写完整卡号或手机号。');
  return s;
}

export function management(data, payload) {
  check(Array.isArray(data.books) && data.memberCode && !data.shareId, '请在自己的账本中管理授权。');
  const {op, id, purpose, role} = payload;
  const fields = new Map([['create',['name','purpose']],['rename',['id','name']],['delete',['id']],
    ['grant',['id','code','alias','role']],['revoke',['id','code']]]);
  check(fields.has(op) && Object.keys(payload).every(k=>['revision','op',...fields.get(op)].includes(k)),
    '请检查账本管理操作和字段。');
  const book = data.books.find(b=>b.id===id && b.role==='owner');
  if (op !== 'create') check(book, '账本不存在或无权管理。');
  if (op === 'delete' || op === 'rename') check(uuid.test(id), '内置账本不能改名或删除。');
  if (op === 'create' || op === 'rename') {
    const name = label(payload.name,24,'账本名称');
    check(!key(name).includes(':') && !reserved.has(key(name)) &&
      !data.books.some(b=>b.id!==id && key(b.name)===key(name)), '账本名称重复、已保留或含冒号，请换个名称。');
    if (op === 'rename') {
      check(book.name!==name, '账本名称没有变化。');
      return {op,id,name};
    }
    check(['个人日常支出','家庭共同开支'].includes(purpose), '请选择支出用途。');
    return {op,name,purpose};
  }
  if (op === 'delete') {
    check(!book.members.length, '请先移除该账本的成员。');
    return {op,id};
  }
  const code = typeof payload.code==='string' && payload.code.trim().toLowerCase();
  check(code && uuid.test(code) && code!==data.memberCode, '请提供对方的成员码。');
  if (op==='revoke') {
    check(book.members.some(m=>m.code===code), '未找到该成员，请刷新。');
    return {op,id,code};
  }
  check(['viewer','editor'].includes(role), '请选择只读或可记账。');
  return {op,id,code,role,alias:label(payload.alias,32,'成员备注')};
}

// The SQL function returns category seeds for resolving old two-level labels.
// No seed, unreferenced custom category, cross-book counterparty or private metadata
// may leave the Edge function. Default categories are available even in empty books.
const defaults = new Map(new CategoryTree({}).nodes);
const visibleFields = ['id','kind','date','time','amount','memo','party','project','purpose','category',
  'sub','categoryPath','categoryId','tagIds','account','source','original','net','outstanding','book','transferMode','transferId'];
export function sharedView(data, snapshot, identity) {
  const book = snapshot.book;
  const seeds = snapshot.categorySeeds || [];
  const projected = projectCategories({...data,ledger:[...data.ledger,...seeds]});
  const rows = projected.ledger.slice(0,data.ledger.length);
  const nodes = new Map(projected.categories.map(n=>[n.id,n]));
  const tagTree = new TagTree({tags: projected.tags || []});
  const allowedTags = new Set();
  const allowed = new Set();
  for (const [id,node] of defaults) {
    const current = nodes.get(id);
    if (current && node.name===current.name && !current.parentId) allowed.add(id);
  }
  const ledger = rows.map(row=>{
    check(row.book===book.name && ['收入','支出','退款'].includes(row.kind)
      && row.purpose!=='公司代报销', '账本数据范围异常。');
    let id = row.categoryId;
    while (id && !allowed.has(id)) {
      allowed.add(id);
      id = nodes.get(id).parentId;
    }
    for (const tagId of row.tagIds || []) {
      for (const node of tagTree.ancestors(tagId)) allowedTags.add(node.id);
    }
    return Object.fromEntries(visibleFields.filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]]));
  });
  return {
    revision:data.revision, touched:data.touched, accountEmail:identity.accountEmail,
    memberCode:identity.memberCode, shareId:book.id, books:[book],
    sharedBooks:identity.sharedBooks.map(b=>b.id===book.id?book:b),
    ledger, categories:[...allowed].map(id=>nodes.get(id)),
    tags:[...allowedTags].sort().map(id=>tagTree.get(id)), imports:[], batches:[], accountBases:[],
    review:{notes:{},warning:'',version:String(data.revision)}, warnings:[],
    accountPrefs:data.accountPrefs.filter(a=>a.book===book.name).map(({name,book})=>({name,book}))
  };
}

export function checkMemberEntry(view, action, entry) {
  const [book] = view.books;
  check(book.role==='editor' && ['manual','preview'].includes(action), '没有此项操作权限。');
  const kind = entry?.['类型'];
  check(['支出','收入','退款'].includes(kind), '共享成员只能登记收支和退款。');
  check(view.accountPrefs.some(a=>a.name===entry['账户']), '请使用所有者为这本账设置的资金账户。');
  if (kind === '退款') {
    check(view.ledger.some(r=>r.id===entry['原单'] && r.kind==='支出' && !r.transferId),
      '请关联这本账的普通支出。');
  } else {
    check(entry['账本']===book.name && !entry['支出用途'], '请指定当前共享账本。');
    check(view.categories.some(c=>c.id===entry['分类编号'] && c.kind===kind), '请选择账本中的收支分类。');
  }
}
