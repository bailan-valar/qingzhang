import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const QzBillImport = new Function(
  readFileSync(new URL('../ui/bill-import.js', import.meta.url), 'utf8') + '\nreturn QzBillImport;')();

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[i] = c >>> 0;
}
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(entries) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const raw = Buffer.from(text, 'utf8'), packed = deflateRawSync(raw), nameBytes = Buffer.from(name, 'utf8');
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(crc32(raw), 14); localHeader.writeUInt32LE(packed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22); localHeader.writeUInt16LE(nameBytes.length, 26);
    local.push(localHeader, nameBytes, packed);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(0x0800, 8); directory.writeUInt16LE(8, 10);
    directory.writeUInt32LE(crc32(raw), 16); directory.writeUInt32LE(packed.length, 20);
    directory.writeUInt32LE(raw.length, 24); directory.writeUInt16LE(nameBytes.length, 28);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, nameBytes);
    offset += localHeader.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
const xesc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const column = index => {
  let out = '';
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + (n - 1) % 26) + out;
  return out;
};
function wechatFile(rows) {
  const strings = [], index = new Map();
  const shared = value => {
    if (!index.has(value)) { index.set(value, strings.length); strings.push(value); }
    return index.get(value);
  };
  const rowXml = rows.map((cells, rowIndex) => {
    const inside = cells.map((value, colIndex) => {
      if (value == null) return '';
      const ref = column(colIndex) + (rowIndex + 1);
      if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`;
      if (typeof value === 'string') return `<c r="${ref}" t="s"><v>${shared(value)}</v></c>`;
      if (value.formula) return `<c r="${ref}"><f>${xesc(value.formula)}</f><v>1</v></c>`;
      if (value.error) return `<c r="${ref}" t="e"><v>${xesc(value.error)}</v></c>`;
      throw Error('unsupported fixture cell');
    }).join('');
    return inside ? `<row r="${rowIndex + 1}">${inside}</row>` : '';
  }).join('');
  const sst = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${
    strings.map(value => `<si><t xml:space="preserve">${xesc(value)}</t></si>`).join('')}</sst>`;
  return zip({
    'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': sst,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`,
  });
}
const excelSerial = value => (Date.parse(value.replace(' ', 'T') + 'Z') - Date.UTC(1899, 11, 30)) / 86400000;
const HEADER = ['交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)', '支付方式', '当前状态', '交易单号', '商户单号', '备注'];
const tr = (overrides = {}) => {
  const row = [excelSerial('2025-01-02 10:00:00'), '商户消费', '蜜雪冰城', '奶茶', '支出', 12.5,
    '零钱', '支付成功', 'TXN-1', 'M-1', '/'];
  for (const [index, value] of Object.entries(overrides)) row[+index] = value;
  return row;
};
const sha = (source, trade) => createHash('sha256').update(source + '\n' + trade, 'utf8').digest('hex');
const fileBytes = text => new TextEncoder().encode(text);

test('WeChat workbook: shared strings, Excel dates, cents, classification and transfer links', async () => {
  const rows = [
    ['微信支付账单明细'],
    HEADER,
    tr(),
    ['2025-01-03 11:20:30', '微信红包', '张三', '/', '收入', '8.00', '零钱', '已存入零钱', 'TXN-2', 'M-2', '/'],
    ['2025-01-04 09:00:00', '转账', '李四', '/', '支出', '20', '零钱', '对方已收钱', 'TXN-3', '', '/'],
    ['2025-01-04 09:05:00', '转账', '李四', '/', '收入', '20', '零钱', '已存入零钱', 'TXN-4', '', '/'],
    ['2025-01-05 12:00:00', '商户消费', '京东', '京东-订单编号123', '支出', 100, '零钱', '支付成功', 'TXN-5', '', '/'],
  ];
  const parsed = await QzBillImport.parseFile('2025-01.xlsx', wechatFile(rows));
  assert.equal(parsed.source, '微信导入');
  assert.deepEqual(parsed.summary, {
    total: 5, kinds: {'支出': 3, '收入': 2},
    amounts: {'支出': 13250, '收入': 2800}, withIssues: 3, minDate: '2025-01-02', maxDate: '2025-01-05',
  });
  const [one, red, out, incoming, shop] = parsed.rows;
  assert.deepEqual({row: one.row, date: one.date, time: one.time, kind: one.kind, amount: one.amount,
    party: one.party, product: one.product, state: one.state, account: one.account}, {
    row: 3, date: '2025-01-02', time: '10:00:00', kind: '支出', amount: 1250,
    party: '蜜雪冰城', product: '奶茶', state: '支付成功', account: '微信零钱',
  });
  assert.equal(one.suggestion, '支出 · 微信零钱 · 吃 · 零食饮料 · 奶茶');
  assert.deepEqual(one.issues, []);
  assert.equal(one.tradeHash, sha('微信导入', 'TXN-1'));
  assert.equal(red.suggestion, '收入 · 微信零钱 · 红包收入 · 微信红包');
  assert.equal(red.account, '微信零钱');
  assert.match(out.issues.join(' '), /同一联系人同额转账/);
  assert.match(incoming.issues.join(' '), /Excel 第 5、6 行/);
  assert.match(shop.suggestion, /京东-订单编号\*\*\*\*/);
  assert.ok(shop.issues.some(issue => issue.includes('请核对京东订单')));
  assert.ok(parsed.rows.every(row => /^[0-9a-f]{64}$/.test(row.tradeHash) && row.status === undefined));
});

test('WeChat workbook rejects formula/error cells and non-WeChat workbooks', async () => {
  const formula = [HEADER, tr({5: {formula: '1+1'}})];
  await assert.rejects(QzBillImport.parseFile('bad.xlsx', wechatFile(formula)), /第 2 行包含公式或错误值/);
  const error = [HEADER, tr({5: {error: '#DIV/0!'}})];
  await assert.rejects(QzBillImport.parseFile('bad.xlsx', wechatFile(error)), /第 2 行包含公式或错误值/);
  const noHeader = [['别的表格'], ['1', '2', '3']];
  await assert.rejects(QzBillImport.parseFile('bad.xlsx', wechatFile(noHeader)), /未找到微信支付标准账单表头/);
  await assert.rejects(QzBillImport.parseFile('bad.xlsx', Buffer.from('not a zip')), /无法读取这个 Excel 文件/);
  await assert.rejects(QzBillImport.parseFile('bad.txt', Buffer.from('x')), /只支持微信支付导出的/);
});

test('an openpyxl-written workbook (real Excel date cells and shared strings) parses the same way', async () => {
  const parsed = await QzBillImport.parseFile('synthetic-wechat.xlsx',
    readFileSync(new URL('./fixtures/synthetic-wechat.xlsx', import.meta.url)));
  assert.deepEqual(parsed.summary, {
    total: 4, kinds: {'支出': 2, '收入': 2}, amounts: {'支出': 3250, '收入': 2800},
    withIssues: 3, minDate: '2025-01-02', maxDate: '2025-01-04',
  });
  assert.deepEqual(parsed.rows.map(row => [row.row, row.date, row.time, row.amount, row.party]),
    [[4, '2025-01-02', '10:00:00', 1250, '测试饮品店'],
      [5, '2025-01-03', '11:20:30', 800, '测试伙伴'],
      [6, '2025-01-04', '09:00:00', 2000, '测试友人'],
      [7, '2025-01-04', '09:05:00', 2000, '测试友人']]);
  assert.match(parsed.rows[2].issues.join(' '), /Excel 第 6、7 行是同一联系人同额转账/);
});

const ALIPAY_HEADER = '导出说明\n\n交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额(元),收/付款方式,交易状态,交易订单号,商家订单号,备注,\n';
const alipayRow = (order = '000123456789012345678', kind = '餐饮美食', status = '交易成功', direction = '支出') =>
  `2025-06-25 10:30:04,${kind},示例商家,示例账户,"套餐,饮品",${direction},"1,001.20",余额宝,${status},${order}\t,示例商家单号,,\r\n`;

test('Alipay CSV: quoted commas, order number, card account, row number and zero amount row', async () => {
  const parsed = await QzBillImport.parseFile('alipay.csv', fileBytes(ALIPAY_HEADER + alipayRow()));
  assert.equal(parsed.source, '支付宝导入');
  assert.deepEqual(parsed.rows[0], {
    row: 4, date: '2025-06-25', time: '10:30:04', kind: '支出', amount: 100120,
    party: '示例商家', product: '套餐,饮品', state: '交易成功', account: '余额宝',
    suggestion: '支出 · 余额宝 · 吃 · 餐饮外卖 · 套餐,饮品', issues: [],
    tradeHash: sha('支付宝导入', '000123456789012345678'),
  });
  const zero = await QzBillImport.parseFile('alipay.csv', fileBytes(ALIPAY_HEADER +
    alipayRow().replace('"1,001.20"', '"0.00"')));
  assert.equal(zero.rows[0].amount, 0);
  assert.deepEqual(zero.rows[0].issues, ['原单金额为零，请核对原始状态及后续实扣。仅供核对，不可入账。']);
  assert.equal(zero.rows[0].suggestion, '支付宝零元记录');
  const card = await QzBillImport.parseFile('alipay.csv', fileBytes(ALIPAY_HEADER +
    alipayRow().replace('余额宝', '示例银行储蓄卡（1234）')));
  assert.equal(card.rows[0].account, '示例银行储蓄卡(1234)');
  assert.match(card.rows[0].suggestion, /示例银行储蓄卡\(1234\)/);
  await assert.rejects(QzBillImport.parseFile('alipay.csv', fileBytes(ALIPAY_HEADER + alipayRow(''))), /第 4 行支付宝交易订单号缺失/);
  await assert.rejects(QzBillImport.parseFile('bad.csv', fileBytes('a,b\n1,2\n')), /未找到支付宝标准账单表头/);
});

test('Alipay CSV: refund, pending and multi-kind rows remain pending-review candidates with issues', async () => {
  const text = ALIPAY_HEADER +
    alipayRow('ORDER-1', '充值缴费', '交易成功', '支出').replace('套餐,饮品', '社保费缴纳') +
    alipayRow('ORDER-2', '转账', '交易成功', '支出') +
    alipayRow('ORDER-3', '餐饮美食', '退款成功', '支出') +
    alipayRow('ORDER-4', '餐饮美食', '等待确认收货', '支出') +
    alipayRow('ORDER-5', '餐饮美食', '交易成功', '收入') +
    '----- 分隔线 -----\n' +
    'this row is after the terminator and must be ignored\n';
  const parsed = await QzBillImport.parseFile('alipay.csv', fileBytes(text));
  assert.equal(parsed.rows.length, 5);
  assert.equal(parsed.rows[0].suggestion, '社保缴费');
  assert.ok(parsed.rows[0].issues.some(issue => issue.includes('社保缴费')));
  assert.equal(parsed.rows[1].suggestion, '支付宝资金往来');
  assert.equal(parsed.rows[2].suggestion, '支付宝退款');
  assert.equal(parsed.rows[3].suggestion, '等待确认收货');
  assert.ok(parsed.rows.every(row => row.amount > 0 && row.issues.length > 0));
  assert.deepEqual(parsed.rows.map(row => row.row), [4, 5, 6, 7, 8]);
});
