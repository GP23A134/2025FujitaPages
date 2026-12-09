const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname,
  '../web/js/editor/chat-next/proposals/reorganization-structure-category-validation.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { getNewStructureCategoryIdentityError } = new Function(
  `${source}\nreturn { getNewStructureCategoryIdentityError };`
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
