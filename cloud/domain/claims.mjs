// Unified 往来单 read model. One claim is a receivable/payable against one
// counterparty and may link many ledger rows. This module is pure: it never
// mutates ledger rows and is safe to use from web, dialog and plugin functions.
// The legacy `outstanding` snapshot is respected for compatibility; the long
// term source of truth is the linked create/settle/refund events.

const canonical = value => String(value ?? '').replace(/[（(](\d{4})[）)]$/, '($1)');
const amount = rows => rows.reduce((sum, row) => sum + (row.amount || 0), 0);
const recent = rows => rows.slice().sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')));

function advanceClaims(data) {
  const ledger = data.ledger || [];
  return ledger.filter(row => row.kind === '支出' && row.purpose === '公司代报销').map(row => {
    const principal = Math.max(0, row.net || 0);
    const outstanding = Math.max(0, Number.isFinite(row.outstanding) ? row.outstanding : principal);
    return {
      key: `advance:${row.id}`, kind: 'advance', direction: 'receivable',
      party: String(row.company || '').trim() || '待确认', partyKind: '组织', nature: '报销垫付',
      date: row.date, principal, settled: Math.max(0, principal - outstanding), outstanding,
      status: outstanding > 0 ? 'open' : 'settled', legacy: false, srcId: row.id,
      records: recent(ledger.filter(x => x.id === row.id || x.original === row.id))
    };
  });
}

function loanClaims(data) {
  const ledger = data.ledger || [], paid = new Map();
  for (const row of ledger) if (row.transferMode === '还款' && row.loanId) {
    const list = paid.get(row.loanId) || []; list.push(row); paid.set(row.loanId, list);
  }
  return ledger.filter(row => row.transferMode === '借款').map(row => {
    const payments = paid.get(row.id) || [], repaid = amount(payments), left = row.amount - repaid;
    let direction = 'other', party;
    if (row.fromOwner === '本人' && row.toOwner === '本人') { direction = 'internal'; party = '本人跨账本'; }
    else if (row.fromOwner === '本人') { direction = 'receivable'; party = row.toOwner || row.toAccount || ''; }
    else if (row.toOwner === '本人') { direction = 'payable'; party = row.fromOwner || row.account || ''; }
    else { direction = 'other'; party = [...new Set([row.fromOwner, row.toOwner].filter(Boolean))].join(' → '); }
    return {
      key: `loan:${row.id}`, kind: 'loan', direction, party: party || '待确认', partyKind: '个人', nature: '借款',
      date: row.date, principal: row.amount, settled: repaid, outstanding: left,
      status: left > 0 ? 'open' : 'settled', legacy: false, srcId: row.id,
      records: recent([row, ...payments])
    };
  });
}

// Mirrors the flows of the old account page for 往来款 ledger accounts:
// positive net (paid into the virtual account) is an asset to collect;
// negative net (money came out of it) is a payable.
function legacyClaims(data) {
  const ledger = data.ledger || [];
  return (data.accountPrefs || []).filter(pref => pref.group === '往来款').map(pref => {
    const name = canonical(pref.name);
    let income = 0, out = 0;
    const add = (who, value) => {
      if (!who || !value || canonical(who) !== name) return;
      if (value > 0) income += value; else out -= value;
    };
    for (const row of ledger) {
      const move = row.kind === '转账' || row.kind === '还款';
      const delta = move || row.kind === '支出' ? -row.amount
        : ['报销回款', '收入', '退款'].includes(row.kind) ? row.amount : 0;
      add(row.account, delta);
      if (move) add(row.toAccount, row.amount);
    }
    const net = income - out, unbalanced = Math.abs(net), marked = pref.status === 'settled';
    const records = recent(ledger.filter(row => canonical(row.account) === name || canonical(row.toAccount) === name));
    return {
      key: `legacy:${pref.name}`, kind: 'legacy',
      direction: net > 0 ? 'receivable' : net < 0 ? 'payable' : 'settled',
      party: pref.owner || pref.name.replace(/^往来款·/, ''), partyKind: pref.partyKind || '', nature: '往来款余额',
      date: records[0]?.date || '', principal: unbalanced,
      settled: marked ? unbalanced : 0, outstanding: marked ? 0 : unbalanced,
      status: marked || net === 0 ? 'settled' : 'open', legacy: true, srcId: pref.name, records
    };
  });
}

export function buildClaims(data) {
  return [...advanceClaims(data), ...loanClaims(data), ...legacyClaims(data)];
}

// Read the persisted claim/claimLink/counterparty records and rebuild the same
// view shape the UI already consumes. Outstanding for advances and loans is
// derived from role=settle links rather than trusting a ledger snapshot.
export function storedClaims(data) {
  const parties = new Map((data.counterparties || []).map(p => [p.id, p]));
  const ledger = new Map((data.ledger || []).map(r => [r.id, r]));
  const byClaim = new Map();
  for (const link of data.claimLinks || []) {
    const list = byClaim.get(link.claimId) || [];
    list.push(link);
    byClaim.set(link.claimId, list);
  }
  return (data.claimRecords || []).map(cr => {
    const links = byClaim.get(cr.id) || [];
    const party = parties.get(cr.counterpartyId);
    const records = recent(links.map(l => ledger.get(l.entryId)).filter(Boolean));
    let outstanding, settled;
    if (cr.kind === 'legacy') {
      outstanding = cr.status === 'settled' ? 0 : cr.principal || 0;
      settled = Math.max(0, (cr.principal || 0) - outstanding);
    } else {
      settled = Math.min(cr.principal || 0, links.filter(l => l.role === 'settle').reduce((s, l) => s + (l.amount || 0), 0));
      outstanding = Math.max(0, (cr.principal || 0) - settled);
    }
    const status = cr.kind === 'legacy' ? cr.status : (outstanding > 0 ? 'open' : 'settled');
    return {
      ...cr, key: cr.id, srcId: cr.sourceId, party: party?.name || cr.counterpartyId || '', partyKind: party?.kind || '',
      settled, outstanding, status, records
    };
  });
}
