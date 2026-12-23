'use strict';

let assistance = null;

function aiBill(row, reason, selectable, checked = false, caution = '') {
  const title = row.party || row.product || row.kind;
  const info = [row.date, row.id + ' 号', row.kind, row.party && row.product].filter(Boolean).join(' · ');
  const element = selectable ? 'label' : 'div';
  return `<${element} class="ai-bill">
    ${selectable ? `<input type="checkbox" name="aiRow" value="${+row.id}" ${checked ? 'checked' : ''}>` : ''}
    <span class="ai-info"><b>${esc(title)}</b><small>${esc(info)}</small>
    ${reason ? `<span class="ai-why">${esc(reason)}${caution ? `<em>${esc(caution)}</em>` : ''}</span>` : ''}</span>
    <strong>${signed(row)}</strong>
  </${element}>`;
}

function startAssistance() {
  const reference = activeList[pos], single = $('#panel');
  if (!reviewModel.eligible(reference) || db.review.warning || single?.dataset.purpose !== 'review') return;
  const { matches, suggestion, includeSeed } = reviewModel.analyse(reference, db);
  const draft = Object.fromEntries(new FormData(single));
  const kind = isClassifiable(reference) ? reference.kind : '';
  const selectedNode = categoryNode(draft.categoryId);
  const categoryId = selectedNode && (!kind || selectedNode.kind === kind) ? selectedNode.id : suggestion.categoryId;
  const purpose = kind === '收入' ? '' : draft.purpose || suggestion.purpose;
  const status = ['待查', '已标记', '已核对'].includes(draft.status) && includeSeed
    ? draft.status : categoryId || purpose ? '已核对' : '待查';
  const inList = new Set(showRows);
  const limited = matches.some(m => !inList.has(m.row));
  const restrict = includeSeed && (view === 'inbox' || filters.q || filters.party || filters.group);
  const scope = limited ? select('aiScope', [['all', '全部核对单'], ['list', '当前筛选结果']],
    restrict ? 'list' : 'all', '查找范围') : '<span>全部核对单</span>';
  const seedReason = includeSeed ? '本笔 · 取消勾选可仅作参考' : '参考账单 · 已有记录将保留';
  const note = includeSeed ? draft.note || '' : '';
  assistance = {
    reference, matches, includeSeed, inList, single, singleDirty: dirty, revision: db.revision,
    singleScroll: single.querySelector('.dbody').scrollTop, changed: false,
    picks: new Set(matches.filter(m => m.strong).map(m => m.row.id)),
  };
  if (includeSeed) assistance.picks.add(reference.id);
  const basis = dirty && (draft.categoryId || draft.purpose) ? '优先沿用你在本笔选择的账本和分类' : suggestion.basis;
  const body = `<div class="ai-anchor">${aiBill(reference, seedReason, includeSeed, true)}</div>
    <div class="ai-heading"><h3>${icon('spark', 18)}批量核对意见</h3><span>仅在本机分析</span></div>
    <p class="ai-basis">${esc(basis)}。可修改后再保存。</p>
    <div class="fields ai-fields">
      ${field('核对状态', select('status', ['已核对', '待查', '已标记'], status, '核对状态'))}
      ${kind === '收入' ? '' : bookField('purpose', { purpose }, true)}
      ${categoryPicker('categoryId', kind, categoryId, '', true)}
      ${companyField('company', includeSeed ? draft.company || '' : '', purpose === '公司代报销', false)}
    </div>
    <details class="ai-note" ${note ? 'open' : ''}><summary>统一说明（选填）</summary>
      <textarea name="note" rows="2" maxlength="500" aria-label="统一说明" placeholder="同一条说明会写入每笔所选账单">${esc(note)}</textarea>
    </details>
    <div class="ai-heading ai-results"><h3>查找相似账单</h3>${scope}</div>
    <div class="ai-tools"><select name="aiMode" aria-label="匹配方式"></select>
      ${btn('aiStrong', '只选推荐', 'link')}${btn('aiAll', '全选', 'link')}${btn('aiNone', '清空', 'link')}
    </div>
    <p class="ai-caption">仅匹配同类收支中的待核对和其他初判。未预选的记录请逐笔确认。</p>
    <div id="ai-matches"></div>`;
  panel('AI 批量处理', body, `<div class="ai-total" role="status"></div>` +
    btn('aiBack', '返回本笔', 'border') + submit('预览意见'), 'assist');
  renderAssistance();
  dlg.querySelector('.dtop button').focus({ preventScroll: true });
}

function renderAssistance() {
  const a = assistance, mode = dlg.querySelector('[name=aiMode]');
  const local = dlg.querySelector('[name=aiScope]')?.value === 'list';
  const pool = a.matches.filter(m => !local || a.inList.has(m.row));
  const modes = [['similar', 'AI 相似'], ['merchant', '同一商户'], ['group', '同一分组']];
  const counts = modes.map(([key, title]) => [key, title, pool.filter(m => m[key]).length]);
  const chosen = mode.value || counts.find(([, , count]) => count)?.[0] || 'similar';
  mode.innerHTML = options(counts.map(([k, t, n]) => [k, t + ' · ' + n + ' 笔']), chosen);
  a.visible = pool.filter(m => m[chosen]);
  const message = local && pool.length < a.matches.length ? '当前范围没有匹配项，可切换至全部核对单。'
    : pool.length ? '此方式没有匹配项，可切换匹配方式。' : '暂无其他相似的未处理账单。';
  $('#ai-matches').innerHTML = a.visible.map(m => aiBill(m.row, m.reasons.join(' · '), true,
    a.picks.has(m.row.id), m.caution)).join('') || `<p class="ai-empty">${message}</p>`;
  updateAssistance();
}

function pickedAssistance() {
  const a = assistance;
  const rows = a.visible.map(m => m.row);
  if (a.includeSeed) rows.unshift(a.reference);
  return rows.filter(row => a.picks.has(row.id));
}

function updateAssistance() {
  const rows = pickedAssistance(), n = rows.length;
  const ok = n > 0 && n <= 1500;
  dlg.querySelector('.ai-total').innerHTML = `已选 <b>${n} 笔</b><strong>${yuan(sumRows(rows))}</strong>`;
  const button = dlg.querySelector('[type=submit]');
  button.disabled = !ok;
  button.textContent = n > 1500 ? '最多 1500 笔' : '预览意见';
  dlg.querySelectorAll('.ai-tools button').forEach(b => {
    b.disabled = b.dataset.go === 'aiNone' ? !n : !assistance.visible.length;
  });
}

function assistChange(target) {
  const a = assistance;
  if (target.name === 'aiRow') {
    if (target.checked) a.picks.add(+target.value);
    else a.picks.delete(+target.value);
    updateAssistance();
  }
  if (target.name === 'aiScope' || target.name === 'aiMode') renderAssistance();
}

function restoreAssistForm(form, scroll, focus) {
  dlg.replaceChildren(form);
  form.querySelector('.dbody').scrollTop = scroll;
  form.querySelector(focus)?.focus({ preventScroll: true });
}

function assistAction(key) {
  if (key === 'aiStart') return startAssistance();
  const a = assistance;
  if (!a) return;
  if (key === 'aiBack') {
    if (a.changed && !confirm('放弃批量修改，返回原来的单笔意见吗？')) return;
    restoreAssistForm(a.single, a.singleScroll, '[data-go=aiStart]');
    dirty = a.singleDirty;
    assistance = null;
  } else if (key === 'aiModify') {
    restoreAssistForm(a.form, a.scroll, '[type=submit]');
  } else if (['aiAll', 'aiStrong', 'aiNone'].includes(key)) {
    if (key === 'aiNone') {
      a.picks.clear();
      const seed = dlg.querySelector('.ai-anchor input');
      if (seed) seed.checked = false;
    }
    for (const m of a.visible) {
      if (key === 'aiAll' || (key === 'aiStrong' && m.strong)) a.picks.add(m.row.id);
      else a.picks.delete(m.row.id);
    }
    renderAssistance();
  }
}

function previewAssistance(form, data) {
  const a = assistance, rows = pickedAssistance();
  if (!rows.length || rows.length > 1500) return errorMsg(Error('请选择 1 至 1500 笔账单。'));
  const category = categoryNode(data.categoryId);
  if (category?.kind === '收入' && data.purpose) return errorMsg(Error('收入分类不能选择支出账本或公司代报销。'));
  const opinion = toBookPayload({ status: data.status, purpose: data.purpose || '', note: data.note.trim() });
  if (category) opinion.categoryId = category.id;
  if (opinion.purpose === '公司代报销' && data.company?.trim()) opinion.company = data.company.trim();
  a.changes = rows.map(row => ({ id: row.id, ...opinion }));
  a.form = form;
  a.scroll = form.querySelector('.dbody').scrollTop;
  const fields = [['核对状态', opinion.status], ['所属账本', a.reference.kind === '收入' ? '' : data.purpose || '不指定'],
    ['报销公司', opinion.company], ['收支分类', category ? category.kind + ' · ' + category.path : '不指定'], ['统一说明', opinion.note]];
  const body = `<div class="ai-preview"><span>已选 ${rows.length} 笔 · ${esc(a.reference.kind)}</span>
    <strong>${yuan(sumRows(rows))}</strong></div>${detailLines(fields)}
    <p class="ai-notice">${!rows.includes(a.reference) ? '参考账单不会修改。' : ''}以下每笔都会保存相同的核对意见，不会入账。</p>
    ${rows.map(row => aiBill(row, row === a.reference ? '本笔' : '', false)).join('')}`;
  panel('确认批量核对', body, btn('aiModify', '返回修改', 'border') +
    submit('确认保存 ' + rows.length + ' 笔'), 'assistConfirm');
  dlg.querySelector('[data-go=aiModify]').focus({ preventScroll: true });
}

async function saveAssistance() {
  const a = assistance;
  if (!a?.changes?.length || a.revision !== db.revision) throw Error('账本有更新，请重新选择。');
  await commitChange('review', { referenceId: a.reference.id, changes: a.changes });
  draw();
  if (a.singleDirty && !a.changes.some(c => c.id === a.reference.id)) {
    restoreAssistForm(a.single, a.singleScroll, '[data-go=aiStart]');
    const notice = document.createElement('p');
    notice.className = 'ai-notice';
    notice.textContent = '已保存其他 ' + a.changes.length + ' 笔意见，未入账。本笔修改仍未保存。';
    a.single.querySelector('.ai-start').after(notice);
    notice.scrollIntoView({ block: 'nearest' });
    dirty = true;
    assistance = null;
    return;
  }
  dlg.close();
  toast('已保存 ' + a.changes.length + ' 笔核对意见，未入账');
}
