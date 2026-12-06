const { createHash } = require('node:crypto');
const { ProviderError } = require('../../shared/providerError');
const invalid = () => { throw new ProviderError('invalid-collections-payload', 'miscrits'); };
const id = value => Number.isSafeInteger(value) && value > 0;

function definitions(rows) {
  if (!Array.isArray(rows)) invalid();
  const seen = new Set();
  return rows.map(row => {
    if (!row || typeof row !== 'object' || !id(row.i) || seen.has(row.i)
      || typeof row.n !== 'string' || !row.n.trim() || !Array.isArray(row.m)
      || !row.m.length || !row.m.every(id) || typeof row.rt !== 'string' || !row.rt
      || typeof row.ri !== 'string' || !row.ri || !Number.isSafeInteger(row.q) || row.q < 0) invalid();
    seen.add(row.i);
    const quantities = new Map();
    for (const miscritId of row.m) quantities.set(miscritId, (quantities.get(miscritId) || 0) + 1);
    return { collectionId: row.i, name: row.n,
      requirements: [...quantities].map(([miscritId, quantity]) => ({ miscritId, quantity })),
      reward: { type: row.rt, id: row.ri, quantity: row.q } };
  });
}
function completionIds(rows) {
  if (!Array.isArray(rows) || !rows.every(id) || new Set(rows).size !== rows.length) invalid();
  return [...rows];
}
// Hash the complete validated source definition array, not account completion.
const definitionHash = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
function progress(completedCollectionIds, definitionPayload) {
  const completed = new Set(completedCollectionIds);
  const definitions = definitionPayload?.definitions;
  const known = new Set(definitions?.map(row => row.collectionId));
  return { completedCollectionIds,
    collections: definitions ? definitions.map(row => ({ collectionId: row.collectionId,
      completed: completed.has(row.collectionId) })) : null,
    unresolvedCompletedCollectionIds: completedCollectionIds.filter(id => !known.has(id)) };
}
module.exports = { definitions, completionIds, definitionHash, progress };
