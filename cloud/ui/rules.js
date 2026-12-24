'use strict';
// Import rules only suggest values for pending intake records. Nothing here
// posts a ledger row: every prefill still needs an explicit confirmation.
const irFields = ['type', 'book', 'categoryId', 'account', 'memo', 'project', 'company'];
const irFieldNames = {type: '入账类型', book: '支出归属', categoryId: '分类', account: '实际资金账户',
  memo: '事项说明', project: '项目', company: '报销公司'};
const irApplyNames = {fill: '预填草稿', hint: '仅提示'};
const irTypes = [['', '不指定类型'], ['支出', '支出'], ['收入', '收入'], ['退款', '退款'], ['报销回款', '报销回款'], ['ai往来', 'ai往来（冲减 ai账户往来，不计个人收支）']];

function irNorm(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

function irMatches(rule, row) {
  if (!rule || !rule.enabled) return false;
  if (rule.source && rule.source !== row.source) return false;
  if (rule.direction && rule.direction !== row.kind) return false;
  const party = irNorm(row.party);
  const text = party + ' ' + irNorm(row.product);
  if (rule.partyMode === 'exact' && party !== irNorm(rule.party)) return false;
  if (rule.partyMode === 'contains' && !party.includes(irNorm(rule.party))) return false;
  if ((rule.keywords || []).length && !rule.keywords.some(word => text.includes(irNorm(word)))) return false;
  if ((rule.exclude || []).some(word => text.includes(irNorm(word)))) return false;
  return true;
}

function irOrder(a, b) {
  const specific = Number(Boolean(b.source)) - Number(Boolean(a.source));
  if (specific) return specific;
  if (a.priority !== b.priority) return b.priority - a.priority;
  return String(a.id).localeCompare(String(b.id));
}

// Suggest only the fields that the saved draft has not already filled. Once a
// person saves or changes a field, that saved value always takes precedence.
function irState(row, saved) {
  const matched = (db.importRules || []).filter(rule => irMatches(rule, row)).sort(irOrder);
  const draft = {...(saved || {})};
  const filled = [], conflicts = {};
  for (const field of irFields) {
    if (draft[field]) continue;
    const candidates = matched.filter(rule => rule.apply !== 'hint' && rule.result?.[field]);
    if (!candidates.length) continue;
    const top = candidates[0];
    const tie = candidates.filter(rule => rule.source === top.source && rule.priority === top.priority);
    const values = [...new Set(tie.map(rule => rule.result[field]))];
    if (values.length > 1) {
      conflicts[field] = values.map(value => ({
        value, ruleNames: tie.filter(rule => rule.result[field] === value).map(rule => rule.name),
      }));
      continue;
    }
    draft[field] = top.result[field];
    filled.push(field);
  }
  return {matched, draft, filled, conflicts};
}

function irResultText(result) {
  const lines = [];
  if (result.type) lines.push('入账类型：' + result.type);
  if (result.book) lines.push('支出归属：' + result.book);
  if (result.categoryId) {
    const node = categoryNode(result.categoryId);
    lines.push('分类：' + (node ? node.path : '分类已删除，请重新选择'));
  }
  if (result.account) lines.push('实际资金账户：' + result.account);
  if (result.company) lines.push('报销公司：' + result.company);
  if (result.memo) lines.push('事项说明：' + result.memo);
  if (result.project) lines.push('项目：' + result.project);
  if (result.advice) lines.push('提示：' + result.advice);
  return lines.join('；');
}

function irConditionsText(rule) {
  const bits = [rule.source || '全部来源'];
  if (rule.direction) bits.push('方向：' + rule.direction);
  if (rule.party) bits.push('交易对方' + (rule.partyMode === 'exact' ? '等于' : '包含') + '「' + rule.party + '」');
  if ((rule.keywords || []).length) bits.push('含任一「' + rule.keywords.join('、') + '」');
  if ((rule.exclude || []).length) bits.push('不含「' + rule.exclude.join('、') + '」');
  return bits.join(' · ');
}

function irPendingMatches(rule) {
  return (db.imports || []).filter(row => row.scope === 'live' && row.status === '待审核' && irMatches(rule, row));
}

function irNotice(state) {
  if (!state.matched.length) return '';
  const conflicts = Object.entries(state.conflicts);
  const list = state.matched.map(rule => `<li><b>${esc(rule.name)}</b> ${tag(irApplyNames[rule.apply] || rule.apply, rule.apply === 'hint' ? 'amber' : 'green')}<span>${esc(irResultText(rule.result))}</span></li>`).join('');
  let html = `<div class="advice ir-notice"><b>命中导入规则，仅作为建议</b><ul class="ir-hits">${list}</ul>`;
  if (state.filled.length) html += `<p>已预填：${state.filled.map(field => esc(irFieldNames[field])).join('、')}。请逐项核对后保存；仍不会自动入账。</p>`;
  for (const [field, values] of conflicts) {
    html += `<p class="ir-conflict"><b>规则冲突：${esc(irFieldNames[field])}</b> ` +
      values.map(item => `${esc(item.value)}（${esc(item.ruleNames.join('、'))}）`).join('；') +
      '。该字段未预填，请自行选择。</p>';
  }
  return html + '</div>';
}

function irPage() {
  const all = db.importRules || [];
  const query = (filters.q || '').trim().toLowerCase();
  let list = all.filter(rule => (!filters.irSource || rule.source === filters.irSource) &&
    (!filters.irState || (filters.irState === 'on' ? rule.enabled : !rule.enabled)));
  if (query) list = list.filter(rule => [rule.name, irConditionsText(rule), irResultText(rule.result)].join(' ').toLowerCase().includes(query));
  list = list.slice().sort((a, b) => irOrder(a, b) || String(a.name).localeCompare(String(b.name)));
  const pending = (db.imports || []).filter(row => row.scope === 'live' && row.status === '待审核');
  const hits = pending.filter(row => (db.importRules || []).some(rule => irMatches(rule, row))).length;
  const sourceOptions = [['', '全部来源'], ...IMPORT_SOURCES.map(source => [source, source])];
  const rows = list.map(rule => {
    const count = irPendingMatches(rule).length;
    return `<tr class="${rule.enabled ? '' : 'ir-off'}" data-rule="${esc(rule.id)}">
      <td><strong>${esc(rule.name)}</strong><small>${esc(rule.source || '全部来源')} · 优先级 ${rule.priority}</small></td>
      <td><small>${esc(irConditionsText(rule))}</small></td>
      <td><small>${esc(irResultText(rule.result))}</small></td>
      <td>${tag(irApplyNames[rule.apply] || rule.apply, rule.apply === 'hint' ? 'amber' : 'green')}</td>
      <td>${count ? btn('irMatches:' + rule.id, count + ' 笔', 'link') : '<small>0 笔</small>'}</td>
      <td class="ir-actions">${btn('irEdit:' + rule.id, '编辑', 'soft')}${btn('irToggle:' + rule.id, rule.enabled ? '停用' : '启用', 'border')}${btn('irDelete:' + rule.id, '删除', 'border')}</td></tr>`;
  }).join('');
  return `<article class="content ir-page">
    <div class="ir-summary"><span>已启用 <b>${all.filter(rule => rule.enabled).length}</b> 条</span><span>匹配待审核 <b>${hits}</b> 笔</span>
      <span>预填后仍须逐笔核对并确认，规则不会自动入账。</span></div>
    <div class="filters">${search('搜索规则名称、条件或结果')}
      <select name="irSource" aria-label="规则来源">${options(sourceOptions, filters.irSource || '')}</select>
      <select name="irState" aria-label="规则状态">${options([['', '全部规则'], ['on', '只看启用'], ['off', '只看停用']], filters.irState || '')}</select>
      ${btn('irNew', '新建规则', 'border', 'add')}
    </div>
    <div class="subbar">来源专属规则优先于通用规则，同层按优先级从高到低匹配。只作用于正式导入库的待审核记录；每条规则都需你确认。不同来源请分别建规则。</div>
    ${all.length ? (list.length ? table(['规则', '条件', '建议结果', '强度', '命中待审核', '操作'], rows, 'ir-table') : empty('没有符合筛选条件的规则')) : empty('还没有导入规则') + `<p class="ir-empty-action">${btn('irNew', '新建第一条导入规则', 'primary', 'add')}</p>`}
    <p class="hint">示例：来源选支付宝导入，关键词填“停车”，建议结果选“支出”和“出行 › 停车”，强度选“预填草稿”。在「待整理」打开记录时只会预填，不会自动入账。</p>
  </article>`;
}

function irBookOptions() {
  return [['', '不指定支出归属'], ...intakeBookRecords().map(book => [book.name, book.name]), ['公司代报销', '公司代报销']];
}

function irForm(rule) {
  const result = rule.result || {};
  const editId = rule.id || '';
  const categories = [['', '不指定分类'], ...categoryChoices('')];
  return `<div class="fields ir-fields">
    <input type="hidden" name="irId" value="${esc(editId)}">
    <label class="wide"><span>规则名称</span><input name="irName" required maxlength="60" value="${esc(rule.name || '')}" placeholder="例如：支付宝 · 停车费"></label>
    <label><span>适用来源</span><select name="irSource">${options([['', '全部来源'], ...IMPORT_SOURCES.map(source => [source, source])], rule.source || '')}</select></label>
    <label><span>原表方向</span><select name="irDirection">${options([['', '不限方向'], ['支出', '支出'], ['收入', '收入'], ['不计收支', '不计收支']], rule.direction || '')}</select></label>
    <label><span>交易对方匹配</span><select name="irPartyMode">${options([['', '不限'], ['exact', '完全等于'], ['contains', '包含']], rule.partyMode || '')}</select></label>
    <label><span>交易对方</span><input name="irParty" maxlength="150" value="${esc(rule.party || '')}" placeholder="例如：滴滴出行"></label>
    <label class="wide"><span>关键词（交易对方或商品摘要包含任一即可，用逗号或换行分隔）</span><textarea name="irKeywords" rows="2" maxlength="800">${esc((rule.keywords || []).join('，'))}</textarea></label>
    <label class="wide"><span>排除词（命中任一就不应用这条规则）</span><textarea name="irExclude" rows="2" maxlength="800">${esc((rule.exclude || []).join('，'))}</textarea></label>
  </div>
  <h3 class="ir-heading">建议结果</h3>
  <p class="hint">可以只填其中几项，缺的仍由你在「待整理」补全。适用于支出的入账类型、支出归属、分类等。</p>
  <div class="fields ir-fields">
    <label><span>入账类型</span><select name="irType">${options(irTypes, result.type || '')}</select></label>
    <label><span>支出归属</span><select name="irBook">${options(irBookOptions(), result.book || '')}</select></label>
    <label class="wide"><span>分类（支出和收入分类不能混用）</span><select name="irCategoryId">${options(categories, result.categoryId || '')}</select></label>
    <label><span>实际资金账户</span><input name="irAccount" list="irAccountList" maxlength="150" value="${esc(result.account || '')}"></label>
    <label><span>报销公司（仅公司代报销）</span><input name="irCompany" maxlength="80" value="${esc(result.company || '')}"></label>
    <label class="wide"><span>事项说明</span><input name="irMemo" maxlength="300" value="${esc(result.memo || '')}" placeholder="例如：停车费"></label>
    <label><span>项目</span><input name="irProject" maxlength="150" value="${esc(result.project || '')}"></label>
    <label><span>优先级（0–9999，数字越大越优先）</span><input name="irPriority" type="number" min="0" max="9999" step="1" required value="${Number.isSafeInteger(rule.priority) ? rule.priority : 100}"></label>
    <label><span>规则强度</span><select name="irApply">${options([['fill', '预填草稿（仍需确认）'], ['hint', '仅提示（不预填）']], rule.apply || 'fill')}</select></label>
    <label class="wide"><span>处理提示（仅提示规则可写：疑似还款，请到账户转账登记）</span><textarea name="irAdvice" rows="2" maxlength="500">${esc(result.advice || '')}</textarea></label>
    <label class="wide ir-check"><input type="checkbox" name="irEnabled" ${rule.enabled === false ? '' : 'checked'}> 启用这条规则</label>
  </div>
  <datalist id="irAccountList">${uniq([...(db.accountPrefs || []).map(item => item.name), ...(db.ledger || []).flatMap(item => [item.account, item.toAccount])]).map(name => `<option value="${esc(name)}"></option>`).join('')}</datalist>
  <p class="hint">交易对方、关键词至少要填一项。同一层两条规则对同一字段给出不同值时，会标出冲突而不会猜测。转账、还款请只做提示，入账仍到账户转账登记。</p>`;
}

function irOpen(rule) {
  const editing = !!rule?.id;
  panel(editing ? '编辑导入规则' : '新建导入规则', irForm(rule || {enabled: true, priority: 100, apply: 'fill', result: {}}),
    btn('close', '取消', 'border') + submit(editing ? '保存规则' : '创建规则'), 'rule');
}

function irFromIntake(id) {
  const row = db.catalog.get('live-' + Number(id));
  if (!row) return toast('未找到该导入记录，请刷新后重试。');
  const form = $('#panel[data-purpose="intake"]');
  let saved = {};
  if (form) {
    try { saved = intakeDraftFromForm(form, row); } catch { saved = {}; }
  } else saved = {...(row.triage?.draft || {})};
  const result = {};
  for (const field of irFields) if (saved[field]) result[field] = saved[field];
  if (!result.type && ['支出', '收入', '退款', '报销回款'].includes(row.kind)) result.type = row.kind;
  const name = String(row.party || row.product || row.source || '导入记录').slice(0, 50) + ' · 规则';
  dirty = false; // the intake values were intentionally copied into this rule editor
  irOpen({
    name: name.slice(0, 60), enabled: true, source: row.source || '', priority: 100,
    direction: ['支出', '收入', '不计收支'].includes(row.kind) ? row.kind : '',
    partyMode: row.party ? 'exact' : '', party: row.party || '',
    keywords: row.party ? [] : [String(row.product || '').slice(0, 80)].filter(Boolean),
    exclude: [], apply: 'fill', result,
  });
}

function irWords(value) {
  return [...new Set(String(value || '').split(/[\n,，;；]+/).map(word => word.trim()).filter(Boolean))];
}

function irValues(form) {
  const els = form.elements;
  const value = name => (els[name]?.value || '').trim();
  const result = {};
  if (value('irType')) result.type = value('irType');
  if (value('irBook')) result.book = value('irBook');
  if (value('irCategoryId')) result.categoryId = value('irCategoryId');
  if (value('irAccount')) result.account = value('irAccount');
  if (value('irMemo')) result.memo = value('irMemo');
  if (value('irProject')) result.project = value('irProject');
  if (value('irCompany')) result.company = value('irCompany');
  if (value('irAdvice')) result.advice = value('irAdvice');
  const priority = Number(value('irPriority'));
  const rule = {
    name: value('irName'), enabled: !!els.irEnabled?.checked, source: value('irSource'),
    priority: Number.isFinite(priority) ? priority : NaN, direction: value('irDirection'),
    partyMode: value('irPartyMode'), party: value('irParty'), keywords: irWords(value('irKeywords')),
    exclude: irWords(value('irExclude')), apply: value('irApply') || 'fill', result,
  };
  if (!rule.name) throw Error('请填写规则名称。');
  if ((rule.partyMode === '') !== (rule.party === '')) throw Error('填写交易对方的同时，请选择完全等于或包含。');
  if (!rule.party && !rule.keywords.length) throw Error('请至少填写交易对方或一个关键词。');
  if (!Number.isSafeInteger(rule.priority) || rule.priority < 0 || rule.priority > 9999) throw Error('优先级须为 0 至 9999 的整数。');
  if (result.categoryId && ['支出', '收入'].includes(result.type) && categoryNode(result.categoryId)?.kind !== result.type)
    throw Error('所选分类与入账类型不一致。');
  if (!Object.keys(result).length) throw Error('请至少填写一项规则结果或处理提示。');
  return rule;
}

async function irSave(form) {
  if (busy) return;
  let rule;
  try { rule = irValues(form); } catch (e) { return errorMsg(e); }
  const id = (form.elements.irId?.value || '').trim();
  await intakeWithBusy(form, async () => {
    const payload = id ? {op: 'update', id, rule} : {op: 'create', rule};
    const saved = await commitChange('rule', payload);
    dlg.close(); draw();
    toast('导入规则已保存；只会建议和预填，仍须人工确认入账');
    if (id) {
      const row = root.querySelector(`[data-rule="${CSS.escape(saved.id || id)}"]`);
      row?.scrollIntoView({block: 'nearest'});
    }
  });
}

async function irAction(k, value) {
  if (k === 'irNew') { irOpen(null); return; }
  if (k === 'irFrom') { irFromIntake(value); return; }
  const rule = (db.importRules || []).find(item => item.id === value);
  if (k === 'irEdit') { if (rule) irOpen(rule); else toast('规则已更新，请刷新后重试。'); return; }
  if (k === 'irMatches') {
    if (!rule) return toast('规则已更新，请刷新后重试。');
    const matches = irPendingMatches(rule);
    const body = `<p class="hint">命中 ${matches.length} 笔正式导入库的待审核记录。规则只会在打开时预填，不会保存草稿或确认入账。</p>` +
      (matches.length ? `<div class="ir-trial">${matches.slice(0, 30).map(row => btn('intakeOpen:' + row.id,
        `${row.date} · ${row.party || row.product || row.id} · ¥${money(row.amount)}`, 'ir-trial-row')).join('')}</div>` : empty('当前没有命中的待审核记录')) +
      (matches.length > 30 ? `<p class="hint">只列出前 30 笔，共 ${matches.length} 笔。</p>` : '');
    panel('规则试算 · ' + rule.name, body, btn('close', '关闭', 'soft'), 'ruleTrial');
    return;
  }
  if (k === 'irToggle') {
    if (!rule || busy) return;
    busy = true;
    try {
      const saved = await commitChange('rule', {op: 'toggle', id: rule.id});
      draw(); toast(saved.enabled === false ? '已停用规则' : '已启用规则');
    } catch (e) { errorMsg(e); }
    finally { busy = false; }
    return;
  }
  if (k === 'irDelete') {
    if (!rule || busy) return;
    if (!confirm(`确定删除规则“${rule.name}”？已保存在草稿里的内容不会改变。`)) return;
    busy = true;
    try {
      await commitChange('rule', {op: 'delete', id: rule.id});
      draw(); toast('导入规则已删除');
    } catch (e) { errorMsg(e); }
    finally { busy = false; }
  }
}
