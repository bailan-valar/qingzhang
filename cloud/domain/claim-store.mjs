// Canonical storage projection for the unified 往来 model. This module does
// not write to the database by itself; it defines deterministic records that
// can be persisted by a future claim/claimLink action and replayed safely.
// Keeping IDs stable makes the migration idempotent and avoids duplicate claims.

export function toClaimStore(claims) {
  const counterparties = new Map();
  const links = [];
  for (const c of claims) {
    const kind = c.partyKind || '';
    const partyId = `party:${kind}:${c.party}`;
    if (!counterparties.has(partyId)) {
      counterparties.set(partyId, { id: partyId, name: c.party, kind: kind || '' });
    }
    for (const r of c.records || []) {
      let role = 'link';
      if (c.kind === 'advance') {
        role = r.id === c.srcId ? 'originate' : r.kind === '退款' ? 'refund' : r.kind === '报销回款' ? 'settle' : 'link';
      } else if (c.kind === 'loan') {
        role = r.id === c.srcId ? 'originate' : r.transferMode === '还款' ? 'settle' : 'link';
      }
      links.push({
        id: `${c.key}::${r.id}::${role}`, claimId: c.key, entryId: r.id, role, amount: r.amount || 0
      });
    }
  }
  return {
    counterparties: [...counterparties.values()],
    claims: claims.map(c => ({
      id: c.key, counterpartyId: `party:${c.partyKind || ''}:${c.party}`, direction: c.direction,
      nature: c.nature, date: c.date || '', principal: c.principal || 0, status: c.status,
      kind: c.kind, sourceId: c.srcId, legacy: c.kind === 'legacy' || Boolean(c.legacy)
    })),
    links
  };
}
