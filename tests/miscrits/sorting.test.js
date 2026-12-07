const { sortOwned, sortFamilies } = require('../../src/providers/miscrits/sorting');
const n = require('../../src/providers/miscrits/normalize');
const f = require('./fixtures');
const row = (id, level = 35, qualityScore = 18, miscritId = 1) =>
  ({ playerMiscritId: id, level, qualityScore, miscritId });
const ids = rows => rows.map(m => m.playerMiscritId);

test('level precedes innate quality, then family ID descending and individual ID ascending', () => {
  const input = [row(10, 34, 18), row(9, 35, 6), row(8, 35, 7),
    row(7, 35, 7, 2), row(6, 35, 7, 2)];
  const original = structuredClone(input);
  expect(ids(sortOwned(input))).toEqual([6, 7, 8, 9, 10]);
  expect(input).toEqual(original);
});

test('all thirteen game rating tiers come from the six innate qualities', () => {
  const tiers = ['S+', 'S', 'A+', 'A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F+', 'F', 'F-'];
  const keys = ['h', 's', 'e', 'd', 'p', 'pd'];
  const miscrits = Array.from({ length: 13 }, (_, i) => {
    let extra = i;
    const qualities = Object.fromEntries(keys.map(key => {
      const value = Math.min(extra, 2); extra -= value; return [key, 1 + value];
    }));
    return f.owned({ id: 101 + i, ...qualities });
  });
  const data = n.player(f.player({ miscrits }), n.catalog([f.species()]));
  expect(data.miscrits.map(m => m.rating)).toEqual(tiers);
  expect(data.miscrits.map(m => m.qualityScore)).toEqual(Array.from({ length: 13 }, (_, i) => 18 - i));
  expect(data.snapshot.miscrits.map(m => m.id)).toEqual(miscrits.map(m => m.id));
  expect(data.player.teamOrder).toEqual([101]);
  expect(ids(sortOwned(tiers.slice().reverse().map((rating, id) =>
    ({ ...row(id), qualityScore: null, rating }))))).toEqual(Array.from({ length: 13 }, (_, i) => 12 - i));
});

test('equipment, training bonuses and battle stats never affect ordering', () => {
  const data = n.player(f.player({ miscrits: [
    f.owned({ id: 101, h: 2, hb: 999, r1: { id: 1, effect: { hp: 9999 } } }),
    f.owned({ id: 102, hb: 0 }),
  ] }), n.catalog([f.species()]));
  expect(ids(data.miscrits)).toEqual([102, 101]);
  expect(data.miscrits[1].totalStats.hp).toBeGreaterThan(data.miscrits[0].totalStats.hp);
});

test.each([null, undefined, NaN, Infinity, -1, 0, '35', 36, 1.5])('unknown or invalid level %s follows valid levels', value => {
  const unknown = { ...row(1), level: value };
  expect(ids(sortOwned([unknown, row(2, 1, 6)]))).toEqual([2, 1]);
  expect(unknown.level).toBe(value);
});
test.each([null, undefined, NaN, Infinity, -1, 0, '18', 19, 6.5])('unknown quality %s follows every valid rating at equal level', value => {
  const unknown = { ...row(1), qualityScore: value, rating: 'unknown' };
  expect(ids(sortOwned([unknown, row(2, 35, 6)]))).toEqual([2, 1]);
  expect(unknown.rating).toBe('unknown');
});

test('families use one highest-level, highest-rated copy, not separate level and quality maxima', () => {
  const species = n.catalog([1, 2, 3, 4, 5, 6].map(id => f.species(id)));
  const miscrits = [row(1, 35, 6, 1), row(2, 34, 18, 1), row(3, 35, 7, 2),
    row(4, 35, 6, 3), row(6, 35, 8, 4), row(5, 35, 8, 4), row(7, 35, 7, 4),
    row(8, 1, 6, 999)];
  const families = n.families(species, miscrits);
  expect(families.map(m => m.miscritId)).toEqual([4, 2, 3, 1, 999, 6, 5]);
  expect(families[0].playerMiscritIds).toEqual([5, 6, 7]);
  expect(families.find(m => m.miscritId === 1).playerMiscritIds).toEqual([1, 2]);
  expect(families.find(m => m.miscritId === 999).catalogStatus).toBe('unresolved');
  expect(families[0]).not.toHaveProperty('bestCopy');
  expect(species.map(m => m.id)).toEqual([1, 2, 3, 4, 5, 6]);
  const original = structuredClone(families);
  expect(sortFamilies(families, miscrits)).toEqual(families);
  expect(families).toEqual(original);
});

test('empty ownership and missing representatives are retained without invented ratings', () => {
  const families = n.families(n.catalog([f.species(1), f.species(2)]), []);
  expect(families.map(m => m.miscritId)).toEqual([2, 1]);
  const missing = { miscritId: 3, owned: true, playerMiscritIds: [100, 99] };
  const result = sortFamilies([...families, missing], []);
  expect(result[0]).toEqual({ ...missing, playerMiscritIds: [99, 100] });
  expect(sortOwned([])).toEqual([]);
});
