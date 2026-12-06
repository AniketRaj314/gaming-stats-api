const c = require('../../src/providers/miscrits/collections');
const f = require('./fixtures');
test('normalizes client fields, counts repeated requirements and preserves unknown reward meanings', () => {
  const rows = [f.collection({ m: [1, 2, 1], rt: 'future-reward', ri: 'unknown-item' })];
  expect(c.definitions(rows)).toEqual([{ collectionId: 1, name: 'Example Mission',
    requirements: [{ miscritId: 1, quantity: 2 }, { miscritId: 2, quantity: 1 }],
    reward: { type: 'future-reward', id: 'unknown-item', quantity: 10 } }]);
  expect(rows[0].m).toEqual([1, 2, 1]);
  expect(c.definitionHash(rows)).toHaveLength(64);
  expect(c.definitionHash(rows)).not.toBe(c.definitionHash([f.collection()]));
});
test.each([null, {}, [null], [f.collection({ i: '1' })], [f.collection(), f.collection()],
  [f.collection({ m: [1, '2'] })], [f.collection({ m: [] })], [f.collection({ q: -1 })],
  [f.collection({ rt: null })], [f.collection({ n: '' })]])('rejects malformed definitions %j', rows => {
  expect(() => c.definitions(rows)).toThrow('invalid-collections-payload');
});
test.each([null, {}, [1, 1], [0], [-1], ['1'], [1.5], [{ i: 1 }]])('rejects malformed progress %j', rows => {
  expect(() => c.completionIds(rows)).toThrow('invalid-collections-payload');
});
test('empty progress is valid and unknown completion IDs are retained without definitions', () => {
  expect(c.completionIds([])).toEqual([]);
  expect(c.definitions([])).toEqual([]);
  expect(c.progress([1, 999], null)).toEqual({ completedCollectionIds: [1, 999],
    collections: null, unresolvedCompletedCollectionIds: [1, 999] });
  expect(c.progress([999], { definitions: c.definitions([f.collection()]), definitionCatalog: { hash: 'hash' } }))
    .toEqual({ completedCollectionIds: [999], collections: [{ collectionId: 1, completed: false }],
      unresolvedCompletedCollectionIds: [999] });
});
