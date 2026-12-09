const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname,
  '../web/js/editor/chat-next/proposals/reorganization-structure-category-validation.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { applyDirectStructureLabelOverrides, applyDirectStructurePlanLabelOverrides, getNewStructureCategoryIdentityError } = new Function(
  `${source}\nreturn { applyDirectStructureLabelOverrides, applyDirectStructurePlanLabelOverrides, getNewStructureCategoryIdentityError };`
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
