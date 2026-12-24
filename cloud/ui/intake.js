'use strict';
// Live-import intake desk. The old test-zone review notes stay in app.js's
// queue(); everything here operates on formal-import (scope=live) records.
const intakeTypeLabels = {支出: '支出', 收入: '收入', 退款: '退款', 报销回款: '报销回款'};
const intakeDraftReasons = ['非收支资金往来', '重复或无需入账', '信息不足不入账', '其他'];
const intakePageStates = ['待处理', '待整理', '待补充', '待确认', '挂起待查', '已入账', '已排除', '重复佐证', '已完成', '全部'];

function intakeState(r) {
  if (r.status === '已入账') return '已入账';
  if (r.status === '已排除') return '已排除';
  if (r.status === '重复佐证') return '重复佐证';
  const saved = r.triage?.stage;
  if (saved === '挂起待查') return '挂起待查';
  const draft = r.triage?.draft || {};
  if (!r.triage?.draft || !Object.keys(draft).length) return '待整理';
  return intakeMissingDraft(draft).length ? '待补充' : '待确认';
}

function intakeMissingDraft(draft) {
  const type = draft.type || '';
  const missing = [];
  if (!type) return ['入账类型'];
  if (!draft.account) missing.push('实际资金账户');
  if (!draft.memo) missing.push('事项说明');
  if (type === '支出') {
    if (!draft.book) missing.push('支出归属');
    if (!draft.purpose) missing.push('支出用途');
    if (!draft.categoryId) missing.push('支出分类');
    if (draft.book === '公司代报销' && !draft.company) missing.push('报销公司');
  } else if (type === '收入') {
    if (!draft.categoryId) missing.push('收入分类');
  } else if (type === '退款' || type === '报销回款') {
    if (!draft.originalId) missing.push('原支出流水');
  }
  return missing;
}

function intakeBookRecords() {
  const raw = Array.isArray(db.books) && db.books.length
    ? db.books
    : (BOOKS || []).map(name => ({name, purpose: name === '家庭共同开支' ? '家庭共同开支' : '个人日常支出'}));
  return raw.map(b => typeof b === 'string'
    ? {name: b, purpose: b === '家庭共同开支' ? '家庭共同开支' : '个人日常支出'}
    : b);
}

function intakeBookForDraft(draft) {
  if (draft.book) return draft.book;
  if (draft.purpose === '公司代报销') return '公司代报销';
  if (draft.purpose === '家庭共同开支') return '家庭共同开支';
  return intakeBookRecords().find(b => b.purpose === draft.purpose)?.name || '';
}

function intakePrettyState(r) {
  const state = intakeState(r);
  const cls = state === '已入账' ? 'green' : state === '待确认' || state === '待补充' ? 'amber' : state === '已排除' || state === '重复佐证' ? 'rose' : '';
  return tag(state, cls);
}

function intakeDefaultMemo(r) {
  return String(r.party || r.product || r.suggestion || '').slice(0, 300);
}

function intakeDraftFromForm(form, r) {
  const e = form.elements;
  const type = e.intakeType?.value || '';
  const draft = {type};
  const read = name => (e[name]?.value || '').trim();
  if (type) {
    draft.account = read('intakeAccount');
    draft.memo = read('intakeMemo');
    draft.party = read('intakeParty');
    draft.project = read('intakeProject');
  } else {
    draft.memo = read('intakeMemo');
  }
  if (type === '支出') {
    const book = read('intakeBook');
    if (book) {
      draft.book = book;
      if (book === '公司代报销') draft.purpose = '公司代报销';
      else draft.purpose = intakeBookRecords().find(b => b.name === book)?.purpose
        || (book === '家庭共同开支' ? '家庭共同开支' : '个人日常支出');
    }
    if (read('intakeExpenseCategory')) draft.categoryId = read('intakeExpenseCategory');
    draft.company = read('intakeCompany');
  } else if (type === '收入') {
    if (read('intakeIncomeBook')) draft.book = read('intakeIncomeBook');
    if (read('intakeIncomeCategory')) draft.categoryId = read('intakeIncomeCategory');
  } else if (type === '退款' || type === '报销回款') {
    if (read('intakeOriginalId')) draft.originalId = read('intakeOriginalId');
  }
  if (read('intakeNote')) draft.note = read('intakeNote');
  return draft;
}

function intakeEntryFromDraft(r, draft) {
  const common = {日期: r.date, 金额: (r.amount / 100).toFixed(2), 备注: draft.memo};
  if (r.time) common.时间 = r.time.slice(0, 5);
  if (draft.party) common.商户 = draft.party;
  if (draft.type === '支出') {
    const entry = {...common, 类型: '支出', 账户: draft.account, 支出用途: draft.purpose, 分类编号: draft.categoryId};
    if (draft.purpose !== '公司代报销') entry.账本 = draft.book;
    if (draft.project) entry.项目 = draft.project;
    if (draft.company) entry.报销公司 = draft.company;
    return entry;
  }
  if (draft.type === 'ai往来') {
    return {...common, 类型: '转账', 转账性质: '内部转账', 转出账户: draft.account, 转入账户: 'ai账户'};
  }
  if (draft.type === '收入') {
    const entry = {...common, 类型: '收入', 账户: draft.account, 分类编号: draft.categoryId};
    if (draft.book) entry.账本 = draft.book;
    if (draft.project) entry.项目 = draft.project;
    return entry;
  }
  return {...common, 类型: draft.type, 账户: draft.account, 原单: draft.originalId};
}

function intakeCandidates(r) {
  if (r.status !== '待审核') return {imports: [], ledger: []};
  const at = r.date;
  const close = other => Math.abs(Date.parse(at) - Date.parse(other.date)) <= 86400000;
  const imports = (db.imports || []).filter(o => o.scope === 'live' && o.id !== r.id
    && o.status === '待审核' && o.amount === r.amount && o.kind === r.kind && close(o));
  const ledger = (db.ledger || []).filter(o => o.amount === r.amount && o.kind === r.kind && close(o));
  return {imports: imports.slice(0, 12), ledger: ledger.slice(0, 12)};
}

function intakeIssueWarnings(r) {
  const lines = r.issues || [];
  if (!lines.length) return '';
  return `<div class="advice intake-issues"><b>导入时标记的疑点</b>${lines.map(x => `<p>${esc(x)}</p>`).join('')}</div>`;
}

function intakeLegacyReviews(r) {
  const list = r.legacyReviews || [];
  if (!list.length) return '';
  return `<details class="intake-issues intake-legacy"><summary>迁移前的核对意见 · ${list.length} 条（仅供参考）</summary>${list.map(x =>
    `<div class="intake-legacy-item"><b>${esc(x.stage || '历史意见')}</b>${x.summary ? `<p>${esc(x.summary)}</p>` : ''}${x.advice ? `<p>建议：${esc(x.advice)}</p>` : ''}${x.topic ? `<p>主题：${esc(x.topic)}</p>` : ''}${x.edit?.note ? `<p>旧备注：${esc(x.edit.note)}</p>` : ''}</div>`).join('')}</details>`;
}

function intakeDetail(r) {
  const rows = [
    ['来源', `${r.source || ''} · ${r.batch || ''}`],
    ['原表行', r.row],
    ['交易日期', r.date],
    ['原表类型候选', r.kind],
    ['交易金额', yuan(r.amount)],
    ['交易对方', r.party],
    ['摘要 / 商品', r.product],
    ['原表状态', r.state],
    ['候选付款账户', r.account || '原表未提供'],
  ];
  return detailLines(rows) + intakeIssueWarnings(r) + intakeLegacyReviews(r);
}

function intakeResolution(r) {
  const x = r.resolution;
  if (!x) return '';
  if (x.kind === 'duplicate') {
    const where = x.primary.kind === 'import' ? `导入记录 ${x.primary.id} 号` : `正式流水 ${x.primary.id}`;
    const link = x.primary.kind === 'import'
      ? (db.catalog.get('live-' + x.primary.id) ? btn('intakeOpen:' + x.primary.id, '查看主记录', 'link') : '')
      : (db.bank.get(x.primary.id) ? btn('bill:' + x.primary.id, '查看已入账主记录', 'link') : '');
    return `<div class="intake-resolution"><b>重复佐证</b><p>关联主记录：${esc(where)} ${link}</p>${x.note ? `<p>${esc(x.note)}</p>` : ''}${r.posted?.length ? `<p>主记录已入账：正式流水 ${esc(r.posted.join('、'))}</p>` : ''}</div>`;
  }
  if (x.kind === 'excluded') {
    return `<div class="intake-resolution"><b>已排除</b><p>原因：${esc(x.reason)}</p>${x.note ? `<p>${esc(x.note)}</p>` : ''}</div>`;
  }
  return '';
}

function intakeFormSections(r, draft) {
  const type = draft.type || ((r.kind === '支出' || r.kind === '收入') ? r.kind : '');
  const book = intakeBookForDraft(draft);
  const account = draft.account ?? r.account ?? '';
  const memo = draft.memo ?? intakeDefaultMemo(r);
  const party = draft.party ?? r.party ?? '';
  const project = draft.project ?? '';
  const company = draft.company ?? '';
  const originalId = draft.originalId ?? '';
  const chosenType = type || '';
  const typeOptions = [['', '请选择入账类型'], ['支出', '支出'], ['收入', '收入'], ['退款', '退款（关联原支出）'], ['报销回款', '报销回款（关联公司垫付）'], ['ai往来', '冲减 ai账户往来（不计个人收支）']];
  const bookOptions = [['', '请选择支出归属'], ...intakeBookRecords().map(b => [b.name, b.name]), ['公司代报销', '公司代报销（单独核算）']];
  const incomeBooks = [['', '不指定账本'], ...intakeBookRecords().map(b => [b.name, b.name])];
  const accounts = uniq([
    ...(db.accountPrefs || []).map(x => x.name),
    ...(db.ledger || []).flatMap(x => [x.account, x.toAccount]),
    r.account,
  ]);
  return `<div class="fields intake-fields">
  <label class="wide"><span>这一步准备怎么处理</span><select name="intakeType" aria-label="入账类型">${options(typeOptions, chosenType)}</select></label>
  <span class="hint wide">先选类型；支出补用途和分类，收入补分类，退款关联原支出。全部核对后再点「确认入账」。</span>
  <div class="wide" data-intake-types="支出"><label><span>支出归属</span><select name="intakeBook" aria-label="支出归属">${options(bookOptions, book)}</select></label></div>
  <div class="wide" data-intake-types="支出" data-intake-company><label><span>报销公司（公司代报销必填）</span><input name="intakeCompany" maxlength="80" value="${esc(company)}" placeholder="例如某某公司"></label></div>
  <div class="wide" data-intake-types="支出">${categoryPicker('intakeExpenseCategory', '支出', type === '支出' ? (draft.categoryId || '') : '')}</div>
  <div class="wide" data-intake-types="收入"><label><span>收入所属账本（选填）</span><select name="intakeIncomeBook" aria-label="收入所属账本">${options(incomeBooks, draft.book || '')}</select></label></div>
  <div class="wide" data-intake-types="收入">${categoryPicker('intakeIncomeCategory', '收入', type === '收入' ? (draft.categoryId || '') : '')}</div>
  <div class="wide" data-intake-types="退款 报销回款"><label><span>关联原支出流水</span><input name="intakeOriginalId" maxlength="100" list="intakeOriginalList" value="${esc(originalId)}" placeholder="选择或输入原支出编号"></label></div>
  <label><span>实际资金账户</span><input name="intakeAccount" maxlength="150" list="intakeAccountList" value="${esc(account)}" placeholder="选择或填写账户名称"></label>
  <label><span>事项说明（必填）</span><input name="intakeMemo" maxlength="300" value="${esc(memo)}" placeholder="这笔钱实际是做什么的"></label>
  <label><span>商户 / 交易对方（选填）</span><input name="intakeParty" maxlength="150" value="${esc(party)}"></label>
  <label><span>项目（选填）</span><input name="intakeProject" maxlength="150" value="${esc(project)}"></label>
  <label class="wide"><span>整理备注（待查原因等）</span><textarea name="intakeNote" rows="2" maxlength="500">${esc(draft.note || r.triage?.note || '')}</textarea></label>
  <label class="wide"><span>排除原因（只用于“标为不计收支/排除”）</span><select name="intakeReason" aria-label="排除原因">${options(intakeDraftReasons)}</select></label>
  <datalist id="intakeAccountList">${accounts.map(x => `<option value="${esc(x)}"></option>`).join('')}</datalist>
  <datalist id="intakeOriginalList">${intakeOriginalOptions().map(x => `<option value="${esc(x[0])}">${esc(x[1])}</option>`).join('')}</datalist>
  </div>`;
}

function intakeOriginalOptions() {
  return (db.ledger || []).filter(r => r.kind === '支出' && !r.transferId && r.net > 0)
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 120)
    .map(r => [r.id, `${r.date} · ${r.party || r.memo || r.category || ''} · ¥${money(r.amount)}`]);
}

function intakeCandidateHtml(r, candidates) {
  if (!candidates.imports.length && !candidates.ledger.length) return '';
  const lines = [];
  candidates.imports.forEach(o => lines.push(`<label class="intake-candidate"><input type="radio" name="duplicateChoice" value="import:${o.id}" ${lines.length ? '' : 'checked'}> <span>待审核 · ${esc(o.source)} · ${esc(o.date)} · ${esc(o.kind)} · ¥${money(o.amount)} · ${esc((o.party || o.product || '').slice(0, 42))}（${o.id} 号）</span></label>`));
  candidates.ledger.forEach(o => lines.push(`<label class="intake-candidate"><input type="radio" name="duplicateChoice" value="ledger:${esc(o.id)}" ${lines.length ? '' : 'checked'}> <span>已入账 · ${esc(o.date)} · ${esc(o.kind)} · ¥${money(o.amount)} · ${esc((o.party || o.memo || '').slice(0, 42))}（${esc(o.id)}）</span></label>`));
  return `<fieldset class="intake-candidates"><legend>若这是重复记录，请选择主记录（${lines.length} 个候选）</legend>${lines.join('')}<p class="hint">选定的是保留并最终入账的主记录；本记录将保存为重复佐证，不再计一笔支出。</p></fieldset>`;
}

function intakeOpen(id) {
  const r = db.catalog.get('live-' + Number(id));
  if (!r) return toast('未找到该正式导入记录');
  const state = intakeState(r);
  const pending = r.status === '待审核';
  const ruleState = irState(r, r.triage?.draft || {});
  const draft = ruleState.draft;
  const c = intakeCandidates(r);
  let body = `<div class="dhero"><span>${esc(r.kind)} · 原表候选</span><strong>${yuan(r.amount)}</strong><h3>${esc(r.party || r.product || r.source)}</h3>${intakePrettyState(r)}</div>` + intakeDetail(r);
  if (!pending) {
    body += intakeResolution(r);
    if (r.posted?.length) body += `<p>${r.posted.map(l => btn('bill:' + l, '查看已入账流水 ' + l, 'primary')).join(' ')}</p>`;
    const footer = `${r.status === '已排除' || r.status === '重复佐证' ? btn('intakeRestore:' + r.id, '恢复为待审核', 'border') : ''}${btn('close', '关闭', 'soft')}`;
    return panel('导入整理　' + (r.batch || '') + ' · ' + r.id + ' 号', body, footer, 'intakeReadonly');
  }
  body += irNotice(ruleState) + intakeFormSections(r, draft) + intakeCandidateHtml(r, c);
  const duplicateWarning = c.imports.length || c.ledger.length
    ? '<label class="confirmExtra"><input type="checkbox" name="intakeConfirmDuplicate"> 我已核对，确认这是另一笔交易，不是重复</label>' : '';
  body += duplicateWarning;
  body += `<div class="intake-actions">${btn('intakeSave:' + r.id, '保存草稿', 'border')}${btn('intakeHang:' + r.id, '暂挂待查', 'border')}${btn('intakeExclude:' + r.id, '标为不计收支/排除', 'border')}${btn('intakeDuplicate:' + r.id, '标为重复佐证', 'border')}</div>`;
  panel('待整理导入　' + (r.batch || '') + ' · ' + r.id + ' 号', body, btn('close', '关闭', 'soft') + btn('irFrom:' + r.id, '以此笔建规则', 'border') + submit('确认入账'), 'intake');
  const opened = $('#panel[data-purpose="intake"]');
  if (opened) opened.dataset.id = String(r.id);
  const typeField = opened?.elements.intakeType;
  if (typeField) intakeFieldChange(typeField);
}

async function intakeWithBusy(form, task) {
  if (busy) return;
  busy = true;
  form?.setAttribute('aria-busy', 'true');
  const controls = form ? [...form.querySelectorAll('button,input,textarea,select')].filter(x => !x.disabled) : [];
  controls.forEach(x => x.disabled = true);
  try { await task(); }
  catch (e) { errorMsg(e); }
  finally {
    busy = false;
    form?.removeAttribute('aria-busy');
    controls.forEach(x => x.disabled = false);
  }
}

async function intakeSaveDraft(id, hang = false) {
  const form = $('#panel[data-purpose="intake"]'); if (!form) return;
  const r = db.catalog.get('live-' + Number(id)); if (!r) return;
  await intakeWithBusy(form, async () => {
    const draft = intakeDraftFromForm(form, r);
    const note = (form.elements.intakeNote?.value || '').trim();
    if (hang && !note) throw Error('请先在整理备注写明待查原因，再暂挂。');
    delete draft.note;
    const missing = intakeMissingDraft(draft);
    const stage = hang ? '挂起待查' : (!draft.type ? '待整理' : missing.length ? '待补充' : '待确认');
    await commitChange('review', {op: 'save', id: r.id, stage, draft, note});
    dlg.close(); draw();
    toast(hang ? '已暂挂待查' : stage === '待整理' ? '已保存草稿' : stage === '待补充' ? '草稿已保存，仍有待补项目' : '草稿已保存，可继续确认入账');
  });
}

async function intakeRestore(id) {
  if (busy) return;
  busy = true;
  try {
    await commitChange('review', {op: 'restore', id: Number(id)});
    dlg.close(); draw(); toast('已恢复为待审核');
  } catch (e) { errorMsg(e); }
  finally { busy = false; }
}

async function intakeExclude(id) {
  const form = $('#panel[data-purpose="intake"]'); if (!form) return;
  const r = db.catalog.get('live-' + Number(id)); if (!r) return;
  await intakeWithBusy(form, async () => {
    const reason = form.elements.intakeReason?.value || '其他';
    const note = (form.elements.intakeNote?.value || '').trim();
    if (reason === '其他' && !note) throw Error('选择“其他”时请在整理备注写明原因。');
    await commitChange('review', {op: 'exclude', id: r.id, reason, note});
    dlg.close(); draw(); toast('已标为排除，不计入正式流水；原始导入记录保留');
  });
}

async function intakeDuplicate(id) {
  const form = $('#panel[data-purpose="intake"]'); if (!form) return;
  const r = db.catalog.get('live-' + Number(id)); if (!r) return;
  await intakeWithBusy(form, async () => {
    const choice = form.elements.duplicateChoice?.value || '';
    if (!choice) throw Error('请先选择一个主记录，再标为重复佐证。');
    const pos = choice.indexOf(':');
    const primaryKind = choice.slice(0, pos);
    const raw = choice.slice(pos + 1);
    const primaryId = primaryKind === 'import' ? Number(raw) : raw;
    const note = (form.elements.intakeNote?.value || '').trim();
    await commitChange('review', {op: 'duplicate', id: r.id, primaryKind, primaryId, note});
    dlg.close(); draw(); toast('已标为重复佐证，只保留证据关联，不再计一笔支出');
  });
}

async function intakePost(form) {
  if (busy) return;
  const r = db.catalog.get('live-' + Number(form.dataset.id)); if (!r) throw Error('记录已更新，请刷新。');
  const draft = intakeDraftFromForm(form, r);
  delete draft.note;
  const missing = intakeMissingDraft(draft);
  if (missing.length) throw Error('还不能确认入账，请补齐：' + missing.join('、'));
  const entry = intakeEntryFromDraft(r, draft);
  const payload = {importId: r.id, entry};
  if (form.elements.intakeConfirmDuplicate?.checked) payload.confirmDuplicate = true;
  await intakeWithBusy(form, async () => {
    const saved = await commitChange('manual', payload);
    dlg.close(); draw();
    toast('已确认入账，正式流水 ' + (saved.id || '') + '；来源保留为' + r.source);
  });
}

function intakeFieldChange(el) {
  const form = el.form; if (!form) return;
  const type = form.elements.intakeType?.value || '';
  form.querySelectorAll('[data-intake-types]').forEach(box => {
    box.hidden = !box.dataset.intakeTypes.split(' ').includes(type);
  });
  const company = form.querySelector('[data-intake-company]');
  if (company) company.hidden = !(type === '支出' && form.elements.intakeBook?.value === '公司代报销');
}

function intakeCounts(live) {
  const c = {};
  for (const r of live) { const s = intakeState(r); c[s] = (c[s] || 0) + 1; }
  return c;
}

function intakeOverviewCard() {
  const live = (db.imports || []).filter(r => r.scope === 'live');
  const c = intakeCounts(live);
  const todo = (c['待整理'] || 0) + (c['待补充'] || 0);
  const confirm = c['待确认'] || 0;
  const posted = c['已入账'] || 0;
  const t = Math.max(1, todo + confirm + posted);
  const meters = [['待整理', todo, '#eda94f'], ['待确认', confirm, '#159782'], ['已入账', posted, '#9baec3']];
  return `<article class="progress"><div class="cardtitle"><h2>导入待整理进度</h2>${btn('nav:intake', '去待整理', 'action')}</div>
  <div class="meters">${meters.map(([label, n, color]) => `<button data-go="nav:intake"><span>${dot(color)}${label}</span><strong>${n}<small> 笔</small></strong></button>`).join('')}</div>
  <div class="bar" aria-label="待整理进度"><i style="background:#eda94f;width:${100 * todo / t}%"></i><i style="background:#159782;width:${100 * confirm / t}%"></i><i style="background:#9baec3;width:${100 * posted / t}%"></i></div></article>`;
}

function intakeTable(rows) {
  return table(['交易对象 / 事项', '日期 · 来源', '原表类型', '原表金额', '整理状态', '疑点'], rows.map(r => {
    const state = intakeState(r);
    const hasDup = (r.issues || []).some(x => x.includes('其他来源') || x.includes('已入账流水'));
    return `<tr tabindex="0" data-go="intakeOpen:${r.id}">
      <td><div class="subject"><div><strong>${esc(r.party || r.product || r.source || '导入记录')}</strong><small>${esc(r.batch || '')} · ${r.id} 号${r.product && r.product !== r.party ? ' · ' + esc(r.product.slice(0, 48)) : ''}</small></div></div></td>
      <td><span>${esc(r.date)}</span><small class="intake-source">${sourceMark(r.source)}</small></td>
      <td>${esc(r.kind)}</td><td class="num">${yuan(r.amount)}</td><td>${intakePrettyState(r)}</td>
      <td>${hasDup ? tag('疑似重复线索', 'amber') : tag((r.issues?.length || 0) + ' 项')}</td></tr>`;
  }).join(''), 'intake-table');
}

function intakePage() {
  const live = (db.imports || []).filter(r => r.scope === 'live');
  const counts = intakeCounts(live);
  const monthValue = filters.month === undefined ? chinaDay().slice(0, 7) : filters.month;
  const stateValue = filters.state === undefined ? '待处理' : filters.state;
  const months = uniq(live.map(r => r.date.slice(0, 7))).sort().reverse();
  const sources = uniq(live.map(r => r.source));
  const accounts = uniq(live.map(r => r.account));
  const issueOptions = [['dup', '只看疑似重复线索'], ['done', '只看已完成'], ['todo', '只看待处理']];
  const wantState = s => s === '全部' || stateValue === '全部' || stateValue === '待处理' && ['待整理', '待补充', '待确认', '挂起待查'].includes(s) || stateValue === s || stateValue === '已完成' && ['已入账', '已排除', '重复佐证'].includes(s);
  let list = live.filter(r => (!monthValue || r.date.startsWith(monthValue)) && fmatch('source', r.source) && fmatch('account', r.account)
    && wantState(intakeState(r))
    && (!filters.sort || filters.sort === 'newest' || true)
    && matches(filters.q, r.party, r.product, r.source, r.date, r.batch, r.id, r.account, r.kind, r.state, r.triage?.note, r.suggestion, (r.issues || []).join(' ')));
  if (filters.flag === 'dup') list = list.filter(r => (r.issues || []).some(x => x.includes('其他来源') || x.includes('已入账流水')) || intakeCandidates(r).imports.length || intakeCandidates(r).ledger.length);
  if (filters.flag === 'done') list = list.filter(r => ['已入账', '已排除', '重复佐证'].includes(r.status));
  if (filters.flag === 'todo') list = list.filter(r => r.status === '待审核');
  if (filters.sort === 'amount') list.sort((a, b) => b.amount - a.amount);
  else list.sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')) || b.id - a.id);
  const stateOptions = intakePageStates.map(s => [s, s]);
  return `<article class="content intake-page">
    <div class="intake-summary">
      <div><b>${counts['待整理'] || 0}</b><span>待整理</span></div><div><b>${counts['待补充'] || 0}</b><span>待补充</span></div>
      <div><b>${counts['待确认'] || 0}</b><span>待确认</span></div><div><b>${counts['挂起待查'] || 0}</b><span>挂起待查</span></div>
      <div><b>${counts['已入账'] || 0}</b><span>已入账</span></div><div><b>${counts['已排除'] || 0}</b><span>已排除</span></div>
      <div><b>${counts['重复佐证'] || 0}</b><span>重复佐证</span></div>
    </div>
    <div class="cardtitle"><h2>导入待整理</h2>${tag('只处理正式导入库 live','green')}</div>
    <div class="filters">
      ${search('搜索对方、事项、编号')}
      <select name="month" aria-label="月份">${options([['', '全部月份'], ...months.map(m => [m, m])], monthValue)}</select>
      <select name="state" aria-label="整理状态">${options(stateOptions, stateValue)}</select>
      <select name="source" aria-label="来源">${options([['', '全部来源'], ...sources.map(s => [s, s])], filters.source || '')}</select>
      <select name="account" aria-label="付款账户">${options([['', '全部账户'], ...accounts.map(s => [s, s])], filters.account || '')}</select>
      <select name="flag" aria-label="快捷筛选">${options([['', '全部记录'], ...issueOptions], filters.flag || '')}</select>
      <select name="sort" aria-label="排序">${options([['newest', '最新优先'], ['amount', '金额从大到小']], filters.sort || 'newest')}</select>
      ${btn('intakeReset', '重置', 'link')}
    </div>
    <div class="subbar">当前筛选 <b>${list.length}</b> 条 · 待审核的导入只是候选，点开逐笔确认；确认入账才会生成正式流水，异常记录请排除或标为重复佐证。${btn('nav:rules', '管理导入规则', 'link')}</div>
    ${pages(list, intakeTable)}
  </article>`;
}
