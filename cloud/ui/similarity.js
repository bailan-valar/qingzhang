'use strict';

// Fit a small nearest-neighbour model on the open book. No records, vectors or
// predictions leave the page. Field-specific vectors keep names out of item matches.
const reviewModel = (() => {
  const normalize = value => String(value || '').normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '').slice(0, 160);
  const unknown = /^(?:无|未知|其他|未填写|未说明|不详|支付宝|微信支付|支付宝支付|转账|扫码付款|商家收款|消费|收款|付款|订单|商品|支付|交易|二维码收款|收钱码收款|线下消费|商户消费|\d+)$/;
  const meaningful = value => value.length >= 2 && !unknown.test(value) ? value : '';
  function describe(row) {
    const party = meaningful(normalize(row.party));
    const product = meaningful(normalize(row.product || row.memo).replace(/\d{4,}/g, ''));
    const flow = (String(row.state || '') + (row.product || row.memo || '')).match(/退款|退回|退货|撤销|关闭|还款|提现|充值|转账|红包|借款/)?.[0] || '';
    return { row, party, product, flow };
  }
  function terms(value) {
    const result = new Set();
    for (let i = 0; i < value.length - 1; i++) {
      result.add(value.slice(i, i + 2));
      if (i + 3 <= value.length) result.add(value.slice(i, i + 3));
    }
    return result;
  }
  // Binary term frequencies and smoothed inverse document frequencies. Build
  // only the reference vector and its dot products, not an all-pairs matrix.
  function similarities(items, field) {
    const documents = items.map(item => terms(item[field]));
    const frequency = new Map();
    for (const doc of documents) {
      for (const term of doc) frequency.set(term, (frequency.get(term) || 0) + 1);
    }
    const weights = new Map();
    for (const [term, count] of frequency) {
      weights.set(term, (1 + Math.log((items.length + 1) / (count + 1))) ** 2);
    }
    const length = doc => Math.sqrt([...doc].reduce((n, t) => n + weights.get(t), 0));
    const norm = length(documents[0]);
    return documents.map(doc => {
      let dot = 0;
      for (const term of doc) if (documents[0].has(term)) dot += weights.get(term);
      return dot ? dot / (norm * length(doc)) : 0;
    });
  }
  function eligible(row) {
    const n = row?.review;
    return !!n && row.scope === 'test' && row.source === '支付宝导入' &&
      row.status === '待审核' && n.stage !== '已排除' &&
      ['batch', 'row', 'date', 'amount'].every(k => row[k] === n[k]);
  }
  function pending(row) {
    return eligible(row) && row.review.stage === '初判' && !row.review.held && !row.review.edit;
  }
  function vote(neighbours, field) {
    const scores = new Map();
    let total = 0;
    for (const { labels, score } of neighbours) {
      const label = labels[field]?.trim();
      if (!label) continue;
      total += score ** 2;
      scores.set(label, (scores.get(label) || 0) + score ** 2);
    }
    const winner = [...scores].sort((a, b) => b[1] - a[1])[0];
    return winner && winner[1] >= total * 0.75 ? winner[0] : '';
  }
  // A limited vocabulary for a new merchant. Personal labels take precedence.
  const examples = [
    ['吃', /餐饮|餐厅|外卖|小吃|早餐|快餐|咖啡|奶茶|面馆|火锅|饭店|食堂|便当|烧烤|烘焙|甜品|汉堡|披萨|瑞幸|肯德基|麦当劳|星巴克/],
    ['出行', /网约车|打车|出租车|滴滴出行|公交|地铁|骑行|停车|高速费|通行费|加油站|充电桩|铁路|火车票|机票|单车/],
    ['住', /水费|电费|燃气费|房租|物业费|住宿|酒店|民宿/],
    ['健康', /药房|药店|挂号|门诊|医院|体检|诊所/],
    ['娱乐文化', /电影院|电影票|演唱会|音乐会|书店|图书/],
    ['日用购物', /超市|便利店|日用品|洗衣液|洗发水|纸巾/],
    ['金融费用', /手续费|服务年费|利息支出/],
  ];
  function suggest(seed, neighbours, categories) {
    // A leaf name can occur under different parents. Vote on stable IDs and
    // only resolve a legacy label when it has a single possible destination.
    const nodes = categories.filter(n => n.kind === seed.row.kind);
    function resolve(labels) {
      if (!labels) return {};
      const possible = labels.categoryId ? nodes.filter(n => n.id === labels.categoryId)
        : nodes.filter(n => n.name === labels.category);
      const purpose = labels.purpose === '公司代报销' ? labels.purpose : bookOf(labels);
      return { purpose, categoryId: possible.length === 1 ? possible[0].id : '' };
    }
    const prior = resolve(seed.row.review.edit);
    const votes = neighbours.map(n => ({ score: n.score, labels: resolve(n.labels) }));
    const personal = seed.row.kind === '支出' && !seed.flow;
    const purpose = prior.purpose || (personal ? vote(votes, 'purpose') : '');
    let categoryId = prior.categoryId || vote(votes, 'categoryId');
    let basis = prior.categoryId || prior.purpose ? '参考本笔核对意见' : '';
    if ((!prior.categoryId && categoryId) || (!prior.purpose && purpose)) {
      basis = [basis, '参考 ' + neighbours.length + ' 笔相似历史记录'].filter(Boolean).join('，');
    }
    if (!categoryId && personal && !neighbours.some(n => n.labels.categoryId || n.labels.category)) {
      const hints = examples.filter(([, pattern]) => pattern.test(seed.party + ' ' + seed.product));
      const root = hints.length === 1 && nodes.find(n => !n.parentId && n.name === hints[0][0]);
      if (root) {
        categoryId = root.id;
        basis = [basis, '根据商户和商品描述建议分类'].filter(Boolean).join('，');
      }
    }
    return { purpose, categoryId, basis: basis || '缺少一致的历史意见，请自行填写或先标为待查' };
  }
  function analyse(reference, book) {
    const seed = describe(reference);
    const candidates = [], history = [];
    for (const row of book.reviewRows) {
      if (row.id === reference.id || row.kind !== reference.kind) continue;
      if (pending(row)) candidates.push(describe(row));
      else if (eligible(row) && row.review.edit?.status === '已核对') {
        history.push({ ...describe(row), labels: row.review.edit });
      }
    }
    for (const row of book.ledger) {
      if (row.kind === reference.kind && (row.categoryId || row.category || row.purpose)) history.push({ ...describe(row), labels: row });
    }
    const items = [seed, ...candidates, ...history];
    const names = similarities(items, 'party'), products = similarities(items, 'product');
    const neighbours = [], matches = [];
    items.forEach(({ row, party, product, flow, labels }, i) => {
      if (!i || seed.flow !== flow) return;
      const merchant = !!party && seed.party === party;
      const sameItem = !!product && seed.product === product;
      const group = !!reference.review.group && reference.review.group === row.review?.group;
      const name = names[i], item = products[i];
      const score = Math.max(0.64 * name + 0.36 * item, 0.78 * item + 0.22 * name);
      if (labels) {
        if (score >= 0.62 && (merchant || item >= 0.75 || name >= 0.8)) neighbours.push({ labels, score });
        return;
      }
      const similar = merchant || sameItem || item >= 0.46 || name >= 0.52 ||
        (group && (item >= 0.23 || name >= 0.28));
      if (!similar && !group) return;
      const ratio = Math.min(row.amount, reference.amount) / Math.max(row.amount, reference.amount, 1);
      const caution = row.links?.length || reference.links?.length ? '有关联单' :
        row.state !== reference.state ? '交易状态不同' : ratio < 0.25 ? '金额相差较大' :
        flow || reference.kind !== '支出' ? '需单独确认' : '';
      const strong = !caution && merchant && (sameItem || item >= 0.65 ||
        (!product && !seed.product && group && row.amount === reference.amount));
      const reasons = [merchant ? '同一商户' : name >= 0.28 ? '商户名相近' : '',
        sameItem && row.product === reference.product ? '商品描述一致' : item >= 0.23 ? '商品相似' : '', group ? '同组' : ''].filter(Boolean);
      matches.push({ row, score, similar, group, merchant, strong, caution, reasons });
    });
    matches.sort((a, b) => Number(b.strong) - Number(a.strong) || b.score - a.score);
    neighbours.sort((a, b) => b.score - a.score);
    return { matches, suggestion: suggest(seed, neighbours.slice(0, 7), book.categories || []), includeSeed: pending(reference) };
  }
  return { eligible, pending, analyse };
})();
