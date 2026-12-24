'use strict';

/* Read a WeChat Pay .xlsx or Alipay .csv export locally and turn it into
   pending-review rows for the existing `import` action. Nothing is uploaded
   here: the caller first shows a preview, then submits the rows on confirmation. */
var QzBillImport = (() => {
  const MAX_ROWS = 2000;
  const MAX_FILE_BYTES = 20 * 1024 * 1024;
  const MAX_UNZIPPED = 48 * 1024 * 1024;
  const WECHAT_HEADERS = ['交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)',
    '支付方式', '当前状态', '交易单号', '商户单号', '备注'];
  const ALIPAY_REQUIRED = ['交易时间', '交易对方', '交易订单号', '金额', '收/支', '交易状态'];
  const ALIPAY_ALIASES = {'金额(元)': '金额', '金额（元）': '金额', '收／支': '收/支'};
  const ALIPAY_ACCOUNTS = {'账户余额': '支付宝余额', '余额': '支付宝余额',
    '支付宝余额': '支付宝余额', '余额宝': '余额宝', '花呗': '花呗'};
  const SUGGESTION_FIELDS = ['类型', '账户', '一级分类', '二级分类', '支出用途', '项目',
    '转出账户', '转入账户', '备注'];
  const WALLET = '微信零钱';

  const encoder = new TextEncoder();

  function fail(message) { throw new Error(message); }
  function yuan(cents) { return (cents / 100).toFixed(2); }
  function textOf(node) { return node == null ? '' : String(node); }

  function xmlDecode(value) {
    return String(value).replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(lt|gt|amp|quot|apos));/g,
      (match, hex, dec, name) => {
        if (hex) {
          const n = parseInt(hex, 16);
          return n <= 0x10ffff ? String.fromCodePoint(n) : match;
        }
        if (dec) {
          const n = parseInt(dec, 10);
          return n <= 0x10ffff ? String.fromCodePoint(n) : match;
        }
        return {lt: '<', gt: '>', amp: '&', quot: '"', apos: "'"}[name];
      });
  }

  function attributes(source) {
    const out = {};
    const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    for (const match of source.matchAll(re)) {
      out[match[1]] = xmlDecode(match[2] === undefined ? match[3] : match[2]);
    }
    return out;
  }

  /* A small ZIP reader is enough for Office Open XML: central-directory
     offsets let us leave each compressed entry untouched until it is needed. */
  function concatBytes(chunks, total) {
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) { out.set(chunk, at); at += chunk.byteLength; }
    return out;
  }

  async function inflateRaw(data) {
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(data); controller.close(); },
    }).pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader(), chunks = [];
    let total = 0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_UNZIPPED) {
        await reader.cancel();
        fail('账单工作簿解压后过大，请拆分或导出较小范围的账单。');
      }
      chunks.push(value);
    }
    return concatBytes(chunks, total);
  }

  async function readZip(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = at => view.getUint16(at, true), u32 = at => view.getUint32(at, true);
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
      if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
        end = i;
        break;
      }
    }
    if (end < 0) fail('无法读取这个 Excel 文件：它不是有效的微信支付工作簿。');
    const count = u16(end + 10), directorySize = u32(end + 12), directoryOffset = u32(end + 16);
    if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
      fail('这个 Excel 工作簿过大，暂不支持。');
    }
    if (directoryOffset + directorySize > bytes.length) fail('Excel 工作簿结构不完整。');
    const entries = new Map();
    let at = directoryOffset;
    for (let i = 0; i < count; i++) {
      if (at + 46 > bytes.length || u32(at) !== 0x02014b50) fail('Excel 工作簿目录无效。');
      const method = u16(at + 10), compressedSize = u32(at + 20), uncompressedSize = u32(at + 24);
      const nameLength = u16(at + 28), extraLength = u16(at + 30), commentLength = u16(at + 32);
      const localOffset = u32(at + 42);
      if (at + 46 + nameLength > bytes.length) fail('Excel 工作簿目录无效。');
      const name = new TextDecoder('utf-8').decode(bytes.subarray(at + 46, at + 46 + nameLength));
      entries.set(name.toLowerCase(), {method, compressedSize, uncompressedSize, localOffset, name});
      at += 46 + nameLength + extraLength + commentLength;
    }
    function has(name) { return entries.has(name.toLowerCase()); }
    async function read(name) {
      const entry = entries.get(name.toLowerCase());
      if (!entry) fail('Excel 工作簿缺少必要的表格文件。');
      const local = entry.localOffset;
      if (local + 30 > bytes.length || u32(local) !== 0x04034b50) fail('Excel 工作簿结构不完整。');
      const nameLength = u16(local + 26), extraLength = u16(local + 28);
      const start = local + 30 + nameLength + extraLength;
      const after = start + entry.compressedSize;
      if (after > bytes.length) fail('Excel 工作簿结构不完整。');
      const compressed = bytes.subarray(start, after);
      if (entry.uncompressedSize > MAX_UNZIPPED) fail('账单工作簿解压后过大，请拆分或导出较小范围的账单。');
      if (entry.method === 0) return compressed.slice();
      if (entry.method === 8) {
        try { return await inflateRaw(compressed); }
        catch (error) {
          if (String(error.message || '').includes('过大')) throw error;
          fail('无法解压账单工作簿，请确认文件是微信支付导出的原始账单。');
        }
      }
      fail('账单工作簿使用了不支持的压缩方式。');
    }
    return {has, read};
  }

  const utf8 = new TextDecoder('utf-8');
  function columnIndex(letters) {
    let n = 0;
    for (const letter of letters) n = n * 26 + letter.charCodeAt(0) - 64;
    return n - 1;
  }

  function sharedStrings(xml) {
    const out = [];
    const re = /<(?:[\w.-]+:)?si\b[^>]*(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?si>)/g;
    for (const item of xml.matchAll(re)) {
      let value = '';
      for (const part of (item[1] || '').matchAll(/<(?:[\w.-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?t>/g)) {
        value += xmlDecode(part[1]);
      }
      out.push(value);
    }
    return out;
  }

  function parseSheet(xml, shared) {
    const rows = [];
    for (const rowMatch of xml.matchAll(/<(?:[\w.-]+:)?row\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?row>/g)) {
      const rowAttrs = attributes(rowMatch[1]);
      const rowNo = Number(rowAttrs.r);
      if (!Number.isInteger(rowNo) || rowNo < 1) continue;
      const cells = Array(WECHAT_HEADERS.length).fill(null);
      for (const cellMatch of rowMatch[2].matchAll(/<(?:[\w.-]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?c>)/g)) {
        const cellAttrs = attributes(cellMatch[1]);
        const ref = /^([A-Z]+)\d+$/.exec(cellAttrs.r || '');
        if (!ref) continue;
        const col = columnIndex(ref[1]);
        if (col < 0 || col >= WECHAT_HEADERS.length) continue;
        const inner = cellMatch[2] || '';
        if (/<(?:[\w.-]+:)?f(?=[\s\/>])/.test(inner) || cellAttrs.t === 'e') {
          cells[col] = {value: null, invalid: true};
          continue;
        }
        const v = /<(?:[\w.-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?v>/.exec(inner);
        const raw = v ? xmlDecode(v[1]) : null;
        let value = null;
        if (cellAttrs.t === 's') {
          if (raw != null && raw !== '') {
            const index = Number(raw);
            if (!Number.isInteger(index) || index < 0 || index >= shared.length) fail('Excel 工作簿的文本索引无效。');
            value = shared[index];
          }
        } else if (cellAttrs.t === 'inlineStr') {
          let text = '';
          for (const part of inner.matchAll(/<(?:[\w.-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?t>/g)) text += xmlDecode(part[1]);
          value = text;
        } else if (cellAttrs.t === 'str') {
          value = raw == null ? '' : raw;
        } else if (cellAttrs.t === 'b') {
          value = raw === '1';
        } else if (raw != null && raw !== '') {
          value = Number(raw);
          if (!Number.isFinite(value)) value = raw;
        }
        cells[col] = {value};
      }
      rows.push({rowNo, cells});
    }
    rows.sort((a, b) => a.rowNo - b.rowNo);
    return rows;
  }

  function resolveZipPath(baseFile, target) {
    if (target.startsWith('/')) return target.slice(1).toLowerCase();
    const parts = baseFile.split('/');
    parts.pop();
    for (const part of target.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') parts.pop(); else parts.push(part);
    }
    return parts.join('/').toLowerCase();
  }

  function masked(value) {
    return textOf(value).trim().replace(/\d(?:[ -]?\d){10,}/g, '****');
  }

  function accountName(value) {
    return (typeof value === 'string' ? value.trim() : '').replace(/[（(](\d{4})[）)]$/, '($1)');
  }

  function cardFromExport(value) {
    const name = accountName(value);
    return /^[\u4e00-\u9fff]+银行(?:储蓄卡|信用卡)\(\d{4}\)$/.test(name) ? name : null;
  }

  function purchaseDetails(raw) {
    const details = {};
    const candidates = [['商户', raw['交易对方']], ['备注', raw['商品说明'] || raw['商品']]];
    for (const [field, value] of candidates) {
      if (value && !['/', '—', '****'].includes(value) && !/[|<>]|!\[/.test(value)) {
        details[field] = String(value).split(/\s+/).filter(Boolean).join(' ');
      }
    }
    return details;
  }

  /* This follows the Python readers' text cleanup so imported suggestions
     have the same masked references and the same shape as the CLI path. */
  function cleanText(value, order = '') {
    if (value == null || value === '' || value === '/' || value === '—') return '';
    let text = String(value).split(/\s+/).filter(Boolean).join(' ');
    if (order && order.length > 4) {
      text = text.split(order).join('****');
      const base = order.replace(/:\d+$/, '');
      if (base.length > 4 && base !== order) text = text.split(base).join('****');
    }
    text = text.replace(/((?:订单|交易|商户单|支付单|流水|缴款单|凭证)(?:编号|号|ID)[：:#\s]*)[a-z0-9_-]+/gi, '$1****');
    text = text.replace(/[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领][\s·.\-]*[A-Z](?:[\s·.\-]*[A-Z0-9挂学警港澳使领]){5,6}/gi, '车牌已隐藏');
    text = text.replace(/(?=[A-Za-z0-9_\-]*\d)[A-Za-z0-9_\-]{14,}/g, '****');
    return text.replace(/[\w.+-]+@[\w.-]+|wxid_[a-z0-9_-]+|\d(?:[ \-]?\d){7,}/gi, '****');
  }

  function moneyCents(value, allowZero = false) {
    let raw = textOf(value).trim();
    if (allowZero && /^0+(?:\.0{1,2})?$/.test(raw)) return 0;
    if (raw.startsWith('¥') || raw.startsWith('￥')) raw = raw.replace(/^[¥￥]+/, '');
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw)) fail('bad amount');
    const [whole, fraction = ''] = raw.replace(/,/g, '').split('.');
    const cents = Number(whole) * 100 + Number((fraction + '00').slice(0, 2));
    if (!Number.isSafeInteger(cents) || cents < (allowZero ? 0 : 1) || cents > 99999999999) fail('bad amount');
    return cents;
  }

  function zeroPad(value) { return String(value).padStart(2, '0'); }
  function isoDate(date) {
    if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return null;
    return `${date.getUTCFullYear()}-${zeroPad(date.getUTCMonth() + 1)}-${zeroPad(date.getUTCDate())}`;
  }

  function excelSerialDate(serial) {
    const days = Math.floor(serial), seconds = Math.round((serial - days) * 86400);
    const date = new Date(Date.UTC(1899, 11, 30) + days * 86400000 + seconds * 1000);
    const iso = isoDate(date);
    if (!iso || iso.startsWith('1899-') || iso.startsWith('1900-01')) fail('bad date');
    return `${iso} ${zeroPad(date.getUTCHours())}:${zeroPad(date.getUTCMinutes())}:${zeroPad(date.getUTCSeconds())}`;
  }

  function normalizeDateTime(value) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return excelSerialDate(value);
    const normalized = textOf(value).trim().replace('/', '-').replace('T', ' ');
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/.exec(normalized);
    if (!match) fail('bad date');
    const date = new Date(Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +(match[6] || 0)));
    if (date.getUTCFullYear() !== +match[1] || date.getUTCMonth() !== +match[2] - 1 ||
      date.getUTCDate() !== +match[3] || date.getUTCHours() !== +match[4] ||
      date.getUTCMinutes() !== +match[5] || date.getUTCSeconds() !== +(match[6] || 0)) fail('bad date');
    return `${match[1]}-${zeroPad(match[2])}-${zeroPad(match[3])} ` +
      `${zeroPad(match[4])}:${match[5]}:${zeroPad(match[6] || 0)}`;
  }

  function wechatAccount(value) {
    if (value === '零钱' || value === WALLET) return WALLET;
    if (value === '零钱通') return '微信零钱通';
    return cardFromExport(value);
  }

  function wechatWithdrawal(item) {
    const raw = item.raw, amount = item.amountCents, issues = item.issues;
    item.summary = '零钱提现';
    if (raw['当前状态'] !== '提现已到账' || item.direction !== '不计收支') {
      issues.push('核对提现是否到账和原表收支标记。');
      return;
    }
    const target = wechatAccount(raw['支付方式']);
    const feeMatch = /服务费\s*[:：]?\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)(?![\d.])/.exec(raw['备注']);
    if (!target || target === WALLET || !feeMatch) {
      issues.push('核对提现到账账户、到账本金和手续费。');
      return;
    }
    let fee;
    try { fee = moneyCents(feeMatch[1], true); } catch { fee = -1; }
    if (fee < 0 || fee >= amount) {
      issues.push('服务费不低于提现金额，请核对原始数据。');
      return;
    }
    const principal = yuan(amount - fee);
    issues.push(`若原金额已含 ${yuan(fee)} 元服务费，请核对银行卡实际到账是否为 ${principal} 元。`);
    item.proposal.push({'类型': '转账', '金额': principal, '转出账户': WALLET, '转入账户': target, '备注': '零钱提现'});
    if (fee) item.proposal.push({'类型': '支出', '金额': yuan(fee), '账户': WALLET,
      '一级分类': '金融费用', '二级分类': '手续费', '备注': '提现服务费'});
  }

  function wechatClassify(item) {
    const r = item.raw, kind = r['交易类型'], party = r['交易对方'], state = r['当前状态'];
    const direction = item.direction, amount = yuan(item.amountCents), issues = item.issues;
    if (kind === '零钱提现') {
      wechatWithdrawal(item);
    } else if (kind === '转账') {
      item.summary = '个人转账';
      if (party.includes('保洁')) {
        item.summary = direction === '支出' ? '转给保洁联系人' : '保洁联系人转账';
        issues.push('对方名称含“保洁”，核对是否为个人保洁费及实际用途。');
      } else {
        issues.push('核对转账用途，区分个人收支、借还款及代收代付。');
      }
      if (state !== '已存入零钱' && state !== '对方已收钱') issues.push('核对收款状态和资金实际去向。');
    } else if (kind === '微信红包' && direction === '收入' && state === '已存入零钱') {
      item.summary = '微信红包';
      item.proposal.push({'类型': '收入', '金额': amount, '账户': WALLET, '一级分类': '红包收入', '备注': '微信红包'});
    } else if (kind === '商户消费' && direction === '支出' && state === '支付成功') {
      const account = wechatAccount(r['支付方式']);
      if (!account) issues.push('付款账户未识别，请核对扣款渠道。');
      let category, sub;
      if (party === '顺丰速运' && r['商品'].includes('运费')) { category = '其他'; sub = '快递运费'; }
      else if (party === '蜜雪冰城') { category = '吃'; sub = '零食饮料'; }
      else if (party === '京东') {
        category = '日用购物'; sub = '—';
        issues.push('请核对京东订单的实际商品与品类，暂按日用购物建议。');
      } else {
        item.summary = '商户消费';
        issues.push('核对商品用途、所属账本及支出分类。');
        return;
      }
      item.summary = party;
      const entry = {'类型': '支出', '金额': amount, '一级分类': category, '二级分类': sub, ...purchaseDetails(r)};
      if (account) entry['账户'] = account;
      item.proposal.push(entry);
    } else {
      issues.push('核对交易状态、收支方向和用途，尚无适用的分类规则。');
    }
  }

  function linkWechatTransfers(items) {
    const groups = new Map();
    for (const item of items) {
      const party = item.raw['交易对方'];
      if (item.raw['交易类型'] === '转账' && party && !['/', '—', '****'].includes(party)) {
        const key = party + '\u0000' + item.amountCents;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
      }
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const incoming = group.filter(r => r.direction === '收入').sort((a, b) => a.at.localeCompare(b.at));
      const outgoing = group.filter(r => r.direction === '支出');
      if (!incoming.length && !outgoing.length) continue;
      const positions = group.map(r => r.rowNo).join('、');
      let detail = `Excel 第 ${positions} 行是同一联系人同额转账，转入 ${incoming.length} 笔、转出 ${outgoing.length} 笔。`;
      if (incoming.length === 2 && incoming[0].tradeNo !== incoming[1].tradeNo) {
        const t1 = Date.parse(incoming[0].at.replace(' ', 'T') + 'Z');
        const t2 = Date.parse(incoming[1].at.replace(' ', 'T') + 'Z');
        detail += `两笔转入相隔 ${Math.trunc((t2 - t1) / 1000)} 秒，交易单号不同，分别保留。`;
      }
      for (const item of group) item.issues.push(detail + '请确认是否关联及各笔款项性质。');
    }
  }

  function wechatCandidate(n, values) {
    const tradeNo = values['交易单号'];
    if (typeof tradeNo !== 'string' || tradeNo.trim() === '' || tradeNo.trim() === '/') {
      fail(`第 ${n} 行微信交易单号缺失或非文本，无法安全查重`);
    }
    let at, cents;
    try { at = normalizeDateTime(values['交易时间']); cents = moneyCents(values['金额(元)']); }
    catch { fail(`第 ${n} 行交易时间或金额格式异常`); }
    const raw = {};
    for (const key of WECHAT_HEADERS) {
      if (key !== '商户单号' && key !== '交易单号') raw[key] = masked(values[key]);
    }
    raw['交易时间'] = at;
    raw['金额(元)'] = yuan(cents);
    let direction = raw['收/支'];
    const issues = [];
    if (direction !== '收入' && direction !== '支出') {
      if (direction !== '/' && direction !== '不计收支') issues.push('未识别收支标记，核对原表方向。');
      direction = '不计收支';
    }
    const item = {rowNo: n, at, direction, amountCents: cents, tradeNo: tradeNo.trim(),
      summary: '微信交易', raw, issues, proposal: []};
    wechatClassify(item);
    return item;
  }

  async function readWechatXlsx(bytes, limit) {
    const zip = await readZip(bytes);
    let shared = [];
    if (zip.has('xl/sharedStrings.xml')) shared = sharedStrings(utf8.decode(await zip.read('xl/sharedStrings.xml')));
    const workbook = utf8.decode(await zip.read('xl/workbook.xml'));
    const sheetTag = /<(?:[\w.-]+:)?sheet\b([^>]*?)\/?>/.exec(workbook);
    if (!sheetTag) fail('未找到微信支付标准账单表头');
    const sheetAttrs = attributes(sheetTag[1]);
    let rel = sheetAttrs['r:id'];
    if (!rel) for (const key of Object.keys(sheetAttrs)) if (/:id$/i.test(key)) { rel = sheetAttrs[key]; break; }
    let target = '';
    if (rel && zip.has('xl/_rels/workbook.xml.rels')) {
      const rels = utf8.decode(await zip.read('xl/_rels/workbook.xml.rels'));
      for (const match of rels.matchAll(/<(?:[\w.-]+:)?Relationship\b([^>]*?)\/?>/g)) {
        const attrs = attributes(match[1]);
        if (attrs.Id === rel) { target = attrs.Target || ''; break; }
      }
    }
    if (!target) target = 'worksheets/sheet1.xml';
    const sheet = utf8.decode(await zip.read(resolveZipPath('xl/workbook.xml', target)));
    const rows = parseSheet(sheet, shared);
    let header = -1;
    for (let i = 0; i < rows.length; i++) {
      const values = WECHAT_HEADERS.map((_, j) => rows[i].cells[j] ? textOf(rows[i].cells[j].value).trim() : '');
      if (values.every((value, j) => value === WECHAT_HEADERS[j])) { header = i; break; }
    }
    if (header < 0) fail('未找到微信支付标准账单表头');
    const items = [];
    for (let i = header + 1; i < rows.length && items.length < limit; i++) {
      const row = rows[i];
      if (row.cells.every(cell => !cell || cell.value == null || cell.value === '')) continue;
      if (row.cells.some(cell => cell && cell.invalid)) fail(`第 ${row.rowNo} 行包含公式或错误值`);
      const values = {};
      for (let j = 0; j < WECHAT_HEADERS.length; j++) values[WECHAT_HEADERS[j]] = row.cells[j] ? row.cells[j].value : null;
      items.push(wechatCandidate(row.rowNo, values));
    }
    if (!items.length) fail('所选文件没有账单明细');
    if (items.length > MAX_ROWS) fail(`单批最多导入 ${MAX_ROWS} 笔，请拆分账单文件后重试。`);
    linkWechatTransfers(items);
    return items;
  }

  function parseCsv(text) {
    text = text.replace(/\r\n?/g, '\n');
    let line = 1, startLine = 1, field = '', quoted = false;
    let row = [];
    const out = [];
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
        } else {
          if (ch === '\n') line++;
          field += ch;
        }
      } else if (ch === ',') {
        row.push(field); field = '';
      } else if (ch === '\n') {
        row.push(field);
        out.push({cells: row, line: startLine});
        row = []; field = ''; line++; startLine = line;
      } else if (ch === '"' && field === '') {
        quoted = true;
      } else {
        field += ch;
      }
    }
    if (field !== '' || row.length) {
      row.push(field);
      out.push({cells: row, line: startLine});
    }
    return out;
  }

  function decodeCsv(bytes) {
    try {
      return new TextDecoder('utf-8', {fatal: true}).decode(bytes).replace(/^\uFEFF/, '');
    } catch {
      return new TextDecoder('gb18030').decode(bytes).replace(/^\uFEFF/, '');
    }
  }

  function alipayClassify(raw, direction, issues) {
    const status = raw['交易状态'], category = raw['交易分类'] || '', product = raw['商品说明'] || '';
    const context = [status, category, product].join(' ');
    if (context.includes('退款') || status.includes('退回')) {
      issues.push('核对原消费、退款金额和到账状态，避免把退款算作收入。');
      return ['支付宝退款', []];
    }
    if (status === '等待确认收货') {
      issues.push('订单还在等待确认收货，请核对实际扣款、后续退款和订单最终状态。');
      return ['等待确认收货', []];
    }
    if (status !== '交易成功' && status !== '支付成功') issues.push('交易状态未确认为成功，请核对是否实际扣款或到账。');
    if (category === '充值缴费' && product.includes('社保费缴纳') && direction === '支出') {
      issues.push('商品说明为社保缴费，请核对缴费对象、实际承担人及支出用途。');
      return ['社保缴费', []];
    }
    if (category === '投资理财' && product.includes('收益发放') && direction === '不计收支') {
      issues.push('原表标为不计收支，请核对收益是否已到账、是否已记录，以及是否单列投资收益。');
      return ['理财收益发放', []];
    }
    if (/转账|转帐|还款|提现|充值|红包|借款|理财|申购|赎回/.test(context)) {
      issues.push('核对转入及转出账户和资金用途，区分自有资金划转、借还款和个人收支。');
      return ['支付宝资金往来', []];
    }
    if (direction === '不计收支') issues.push('原表未列为收入或支出，核对是否涉及内部划转或其他资金变动。');
    if (issues.length) return ['支付宝交易', []];
    let suggestion = null;
    if (direction === '支出') {
      if (category === '爱车养车' && product.includes('停车缴费')) suggestion = ['停车缴费', '出行', '停车'];
      else if (category === '保险' && product.includes('保费')) suggestion = ['保险缴费', '金融费用', '保险'];
      else if (['餐饮美食', '餐饮外卖', '餐饮'].includes(category) || product.includes('餐饮外卖')) {
        if (/等\s*\d+\s*类商品/.test(product)) {
          issues.push('原表列为餐饮，但商品说明包含多类商品，请核对购物明细、分类和用途。');
          return ['多类商品合购', []];
        }
        suggestion = ['餐饮消费', '吃', '餐饮外卖'];
      }
    }
    if (suggestion) {
      const [summary, main, sub] = suggestion;
      const proposal = {'类型': '支出', '金额': raw['金额'], '一级分类': main, '二级分类': sub, ...purchaseDetails(raw)};
      const payment = raw['收/付款方式'];
      const account = ALIPAY_ACCOUNTS[payment] || cardFromExport(payment);
      if (account) proposal['账户'] = account;
      else issues.push('付款账户未识别，请核对实际扣款渠道。');
      return [summary, [proposal]];
    }
    if (direction === '支出' && ['文化休闲', '日用百货'].includes(category)) {
      issues.push('请核对具体购买项目、消费分类及支出用途。');
      return [category, []];
    }
    issues.push(direction === '收入' ? '核对收入性质及分类。' : '核对实际商品、用途及支出分类。');
    return ['支付宝交易', []];
  }

  function alipayCandidate(n, fields) {
    const order = (fields['交易订单号'] || '').replace(/\t/g, '').trim();
    if (!order || order === '/' || order === '—') fail(`第 ${n} 行支付宝交易订单号缺失，无法查重`);
    let at, cents;
    try {
      at = normalizeDateTime(String(fields['交易时间']).trim().replace(/\//g, '-'));
      let value = String(fields['金额']).replace(/^[¥￥]+/, '').trim();
      cents = moneyCents(value, true);
    } catch { fail(`第 ${n} 行交易时间异常或金额不是精确到分的正数`); }
    const raw = {};
    for (const [name, value] of Object.entries(fields)) {
      if (!name || ['交易订单号', '商家订单号', '商户订单号', '对方账号', '对方账户'].includes(name)) continue;
      raw[name] = String(value).replace(/\d(?:[ -]?\d){10,}/g, '****');
    }
    raw['交易时间'] = at;
    raw['金额'] = yuan(cents);
    let direction = raw['收/支'];
    const issues = [];
    if (direction !== '收入' && direction !== '支出') {
      if (direction !== '不计收支' && direction !== '/' && direction !== '不计入收支') issues.push('核对原表中未识别的收支标记。');
      direction = '不计收支';
    }
    let summary, proposal;
    if (cents === 0) {
      summary = '支付宝零元记录'; proposal = [];
      issues.push('原单金额为零，请核对原始状态及后续实扣。仅供核对，不可入账。');
    } else {
      [summary, proposal] = alipayClassify(raw, direction, issues);
    }
    return {rowNo: n, at, direction, amountCents: cents, tradeNo: order, summary, raw, issues, proposal};
  }

  function readAlipayCsv(bytes, limit) {
    const records = parseCsv(decodeCsv(bytes));
    let header = null, headerAt = -1;
    for (let i = 0; i < records.length; i++) {
      const names = records[i].cells.map(cell => ALIPAY_ALIASES[cell.trim()] || cell.trim());
      if (ALIPAY_REQUIRED.every(name => names.includes(name))) { header = names; headerAt = i; break; }
    }
    if (!header) fail('未找到支付宝标准账单表头');
    const items = [];
    for (let i = headerAt + 1; i < records.length && items.length < limit; i++) {
      const record = records[i], cells = record.cells;
      if (!cells.some(cell => cell.trim() !== '')) continue;
      if (cells[0].trim().startsWith('-----') && !cells.slice(1).some(cell => cell.trim() !== '')) break;
      if (cells.slice(header.length).some(cell => cell.trim() !== '')) fail(`第 ${record.line} 行列数超出表头`);
      const fields = {};
      for (let j = 0; j < header.length; j++) fields[header[j]] = (cells[j] ?? '').trim();
      items.push(alipayCandidate(record.line, fields));
    }
    if (!items.length) fail('所选文件没有账单明细');
    if (items.length > MAX_ROWS) fail(`单批最多导入 ${MAX_ROWS} 笔，请拆分账单文件后重试。`);
    return items;
  }

  async function sha256Hex(text) {
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function serverRows(source, items) {
    return Promise.all(items.map(async item => {
      const raw = item.raw, trade = item.tradeNo.trim();
      const suggestion = item.proposal.length
        ? item.proposal.map(line => SUGGESTION_FIELDS.filter(key => line[key]).map(key => String(line[key])).join(' · ')).join(' / ')
        : item.summary;
      let party, product, state, account;
      if (source === '微信导入') {
        party = raw['交易对方']; product = raw['商品'];
        state = raw['当前状态']; account = wechatAccount(raw['支付方式']) || '';
      } else {
        party = raw['交易对方']; product = raw['商品说明'];
        state = raw['交易状态'];
        const payment = raw['收/付款方式'] || '';
        account = ALIPAY_ACCOUNTS[payment] || cardFromExport(payment) || payment;
      }
      const [date, time] = item.at.split(' ');
      return {
        row: item.rowNo, date, time, kind: item.direction, amount: item.amountCents,
        party: cleanText(party, trade), product: cleanText(product, trade),
        state: cleanText(state, trade), account: cleanText(account, trade),
        suggestion: cleanText(suggestion || item.summary, trade),
        issues: item.issues.filter(Boolean).map(issue => cleanText(issue, trade)),
        tradeHash: await sha256Hex(source + '\n' + trade),
      };
    }));
  }

  function summarize(rows) {
    const kinds = {}, amounts = {};
    for (const row of rows) {
      kinds[row.kind] = (kinds[row.kind] || 0) + 1;
      amounts[row.kind] = (amounts[row.kind] || 0) + row.amount;
    }
    const dates = rows.map(row => row.date).sort();
    return {total: rows.length, kinds, amounts, withIssues: rows.filter(row => row.issues.length).length,
      minDate: dates[0] || '', maxDate: dates[dates.length - 1] || ''};
  }

  async function parseFile(name, input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (!bytes.byteLength) fail('账单文件是空的。');
    if (bytes.byteLength > MAX_FILE_BYTES) fail('账单文件过大，请导出较小时间范围的账单。');
    const lower = String(name || '').toLowerCase();
    let source, items;
    if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) {
      source = '微信导入';
      items = await readWechatXlsx(bytes, MAX_ROWS + 1);
    } else if (lower.endsWith('.csv')) {
      source = '支付宝导入';
      items = readAlipayCsv(bytes, MAX_ROWS + 1);
    } else {
      fail('网页只支持微信支付导出的 .xlsx 账单或支付宝导出的 .csv 账单；银行账单 PDF 请通过对话端导入。');
    }
    const rows = await serverRows(source, items);
    return {source, rows, summary: summarize(rows)};
  }

  return {parseFile};
})();
