const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname,
  '../web/js/editor/chat-next/proposals/reorganization-structure-category-validation.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { applyDirectStructureLabelOverrides, applyDirectStructurePlanLabelOverrides,
  reuseSameParentStructureCategories, resetDraftNewStructureCategories,
  getNewStructureCategoryIdentityError } = new Function(
  `${source}\nreturn { applyDirectStructureLabelOverrides, applyDirectStructurePlanLabelOverrides, reuseSameParentStructureCategories, resetDraftNewStructureCategories, getNewStructureCategoryIdentityError };`
)();

const category = (overrides = {}) => ({ classId: null, key: 'new-category', tempId: 'N1', ...overrides });

test('reports invalid new-class identity fields separately from parent-scope errors', () => {
  assert.equal(getNewStructureCategoryIdentityError(category({ key: 'bad key' }), new Map()),
    '分類先キーの形式が不正です');
  assert.equal(getNewStructureCategoryIdentityError(category({ tempId: '@N1' }), new Map()),
    '分類先の一時IDが不正です');
  assert.equal(getNewStructureCategoryIdentityError(category({ classId: 'existing-class' }), new Map()),
    '既存分類先IDが指定されています');
});

test('reports a duplicate category key specifically while allowing a unique key', () => {
  const existing = new Map([['already-used', 'N1']]);
  assert.equal(getNewStructureCategoryIdentityError(category({ key: 'already-used' }), existing),
    '分類先キーが重複しています');
  assert.equal(getNewStructureCategoryIdentityError(category(), existing), null);
});

test('reuses an existing same-parent class and repairs child parent references before additions', () => {
  const classesByOpaqueId = new Map([['Ctop', 'top-1'], ['Cexisting', 'middle-1']]);
  const categories = [
    { k: 'new_middle', c: 'Cexisting', i: 'K1', n: '防災・危機管理', p: 'Ctop', q: null, r: '防災基準' },
    { k: 'new_middle', c: 'Cexisting', i: 'K2', n: '避難計画', p: null, q: 'K1', r: '避難基準' }
  ];
  const result = reuseSameParentStructureCategories(categories, {
    eligibleDestinations: [{ id: 'Cexisting', label: '防災・危機管理', type: 'middle', parentId: 'Ctop' }],
    localIdByOpaqueId: classesByOpaqueId,
    opaqueIdByLocalId: new Map([['top-1', 'Ctop'], ['middle-1', 'Cexisting']]),
    parentByChild: new Map([['middle-1', 'top-1']])
  });
  assert.equal(result[0].k, 'existing_middle');
  assert.equal(result[0].c, 'Cexisting');
  assert.equal(result[0].i, null);
  assert.equal(result[1].c, null);
  assert.equal(result[1].q, null);
  assert.equal(result[1].p, 'Cexisting', '子分類は再利用した既存クラスの配下に置く');
});

test('clears an existing ID from a genuinely new category without reusing a different parent class', () => {
  const result = reuseSameParentStructureCategories([
    { k: 'new_middle', c: 'Cother', i: 'K1', n: '防災・危機管理', p: 'Ctop', q: null, r: '防災基準' }
  ], {
    eligibleDestinations: [{ id: 'Cother', label: '防災・危機管理', type: 'middle', parentId: 'CotherTop' }],
    localIdByOpaqueId: new Map([['Ctop', 'top-1'], ['Cother', 'middle-2']]),
    parentByChild: new Map([['middle-2', 'top-2']])
  });
  assert.equal(result[0].k, 'new_middle');
  assert.equal(result[0].c, null);
});

test('resets previous new categories during replanning and retains only omitted existing categories in a partial revision', () => {
  const previousStructure = [
    { kind: 'new_middle', key: 'N1', selectionKey: 'new:N1', label: '前回の新設案' },
    { kind: 'existing_middle', classId: 'Cexisting', selectionKey: 'existing:Cexisting', label: '既存分類', parentId: 'Ctop' }
  ];
  const result = resetDraftNewStructureCategories([
    { k: 'new_middle', i: 'N2', c: null, n: '今回の新設案', p: 'Ctop', q: null, r: '' }
  ], previousStructure, 'partial', [{ key: 'new:N1' }]);
  assert.deepEqual(result.categories.map((item) => item.n), ['既存分類', '今回の新設案']);
  assert.equal(result.preservedExistingCount, 1);
});

test('empty structure revision resets draft categories while retaining existing categories', () => {
  const result = resetDraftNewStructureCategories([], [
    { kind: 'new_middle', key: 'N1', selectionKey: 'new:N1', label: '前回の新設案' },
    { kind: 'existing_middle', classId: 'Cexisting', selectionKey: 'existing:Cexisting', label: '既存分類', parentId: 'Ctop' }
  ], 'full', []);
  assert.deepEqual(result.categories, [
    { k: 'existing_middle', c: 'Cexisting', i: null, n: '既存分類', p: 'Ctop', q: null, r: undefined }
  ]);
  assert.equal(result.preservedExistingCount, 1);
});

test('applies user-edited labels only to selected new categories and keeps the exact label', () => {
  const categories = [
    { k: 'new_middle', i: 'N1', n: '交通安全' },
    { k: 'new_middle', i: 'N2', n: '防犯' },
    { k: 'existing_middle', c: 'middle-1', n: '既存分類' }
  ];
  const result = applyDirectStructureLabelOverrides(categories, [
    { key: 'new:N1', label: '地域の交通安全', directLabelOverride: true }
  ]);
  assert.equal(result[0].n, '地域の交通安全');
  assert.equal(result[1].n, '防犯');
  assert.equal(result[2].n, '既存分類');
  assert.equal(categories[0].n, '交通安全', '元の計画を破壊しない');
});

test('restores a selected edited category omitted by the planner in parent-before-child order', () => {
  const previous = [
    { kind: 'new_middle', key: 'N1', label: '親', parentId: 'top-1', criteria: '親分類' },
    { kind: 'new_middle', key: 'N2', label: '古い子名', parentId: null, parentKey: 'N1', criteria: '子分類' }
  ];
  const result = applyDirectStructureLabelOverrides([
    { k: 'new_middle', i: 'N1', n: '親', p: 'top-1', q: null, r: '親分類' }
  ], [{ key: 'new:N2', label: '重複しない子名', directLabelOverride: true }], previous);
  assert.deepEqual(result.map((item) => item.i), ['N1', 'N2']);
  assert.equal(result[1].n, '重複しない子名');
  assert.equal(result[1].q, 'N1');
});

test('updates the saved structure label and its addition without changing unrelated categories', () => {
  const plan = {
    categories: [
      { kind: 'new_middle', key: 'N1', tempId: 'T1', label: '交通安全' },
      { kind: 'new_middle', key: 'N2', tempId: 'T2', label: '防犯' },
      { kind: 'existing_middle', classId: 'middle-1', label: '既存' }
    ],
    additions: [
      { temporaryId: 'T1', label: '交通安全' },
      { temporaryId: 'T2', label: '防犯' }
    ]
  };
  const result = applyDirectStructurePlanLabelOverrides(plan, [
    { key: 'new:N1', label: '地域交通', directLabelOverride: true }
  ]);
  assert.equal(result.categories[0].label, '地域交通');
  assert.equal(result.additions[0].label, '地域交通');
  assert.equal(result.categories[1].label, '防犯');
  assert.equal(result.additions[1].label, '防犯');
  assert.equal(plan.categories[0].label, '交通安全');
});
