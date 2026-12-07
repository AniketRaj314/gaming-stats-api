const ratings = ['S+', 'S', 'A+', 'A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F+', 'F', 'F-'];
const validInteger = (value, min, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
const level = row => validInteger(row?.level, 1, 35);
function quality(row) {
  const score = validInteger(row?.qualityScore, 6, 18);
  if (score !== null) return score;
  // Older normalized records can carry the rating without its numeric score.
  const index = ratings.indexOf(row?.rating);
  return index < 0 ? null : 18 - index;
}
function compareValue(a, b, descending = true) {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return descending ? b - a : a - b;
}
const compareLevelAndQuality = (a, b) => compareValue(level(a), level(b))
  || compareValue(quality(a), quality(b));

// Player.sort_miscrits: level, innate quality sum, then species/family ID.
// Individual ID ascending is an API tie-breaker, not a verified game rule.
function compareOwned(a, b) {
  return compareLevelAndQuality(a, b)
    || compareValue(validInteger(a?.miscritId, 1), validInteger(b?.miscritId, 1))
    || compareValue(validInteger(a?.playerMiscritId, 1), validInteger(b?.playerMiscritId, 1), false);
}
const sortOwned = rows => [...rows].sort(compareOwned);

function sortFamilies(families, miscrits) {
  const byId = new Map(miscrits.map(row => [row.playerMiscritId, row]));
  const representatives = new Map();
  const rows = families.map(family => {
    const playerMiscritIds = [...family.playerMiscritIds].sort((a, b) =>
      compareOwned(byId.get(a), byId.get(b))
      || compareValue(validInteger(a, 1), validInteger(b, 1), false));
    representatives.set(family.miscritId, byId.get(playerMiscritIds[0]));
    return { ...family, playerMiscritIds };
  });
  return rows.sort((a, b) => Number(b.owned) - Number(a.owned)
    || compareLevelAndQuality(representatives.get(a.miscritId), representatives.get(b.miscritId))
    || compareValue(validInteger(a.miscritId, 1), validInteger(b.miscritId, 1)));
}

// Apply to persisted snapshots too. Do not mutate source evidence, party slots,
// catalog ordering, freshness metadata, or the stored snapshot.
function withSnapshotSorting(payload) {
  const miscrits = sortOwned(payload.miscrits);
  return { ...payload, miscrits, families: sortFamilies(payload.families, miscrits) };
}
module.exports = { compareOwned, sortOwned, sortFamilies, withSnapshotSorting };
