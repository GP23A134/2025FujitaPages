const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const batchingPath = path.join(__dirname, '../web/js/editor/chat-next/proposals/proposal-batching.js');
const batchingSource = fs.readFileSync(batchingPath, 'utf8')
  .replace(/^export const /gm, 'const ')
  .replace(/^export (async )?function /gm, '$1function ');
const { splitTargetIds, TARGET_BATCH_SIZE } = new Function(
  `${batchingSource}\nreturn { splitTargetIds, TARGET_BATCH_SIZE };`
)();
const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/proposals/paged-reorganization.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/^import .*;\r?\n/m, '')
  .replace(/^export function /gm, 'function ');
const { createReorganizationPages, verifyPageCoverage, mergeReorganizationPageResults, summarizeReorganizationPage } = new Function(
  'splitTargetIds', 'TARGET_BATCH_SIZE',
  `${source}\nreturn { createReorganizationPages, verifyPageCoverage, mergeReorganizationPageResults, summarizeReorganizationPage };`
)(splitTargetIds, TARGET_BATCH_SIZE);

test('creates stable pages and verifies exact, duplicate-free target coverage', () => {
  const pages = createReorganizationPages(['c', 'a', 'b', 'a'], 2);
  assert.deepEqual(pages, [
    { id: 'page-1', targetIds: ['a', 'b'] },
    { id: 'page-2', targetIds: ['c'] }
  ]);
  assert.equal(verifyPageCoverage(['a', 'b', 'c'], [
    { targetReviews: [{ targetId: 'a' }, { targetId: 'b' }] },
    { targetReviews: [{ targetId: 'c' }] }
  ]).valid, true);
  assert.deepEqual(verifyPageCoverage(['a', 'b'], [
    { targetReviews: [{ targetId: 'a' }, { targetId: 'a' }, { targetId: 'outside' }] }
  ]), { valid: false, missing: ['b'], duplicates: ['a'], outOfScope: ['outside'] });
  const defaultPages = createReorganizationPages(Array.from({ length: 201 }, (_, index) => `id-${index}`));
  assert.deepEqual(defaultPages.map((page) => page.targetIds.length), [100, 100, 1]);
});

test('merges equivalent additions across pages and keeps every reviewed target', () => {
  const editor = { getState: () => ({ classes: [], relations: [] }), applyOperations: () => ({}) };
  const result = mergeReorganizationPageResults([
    {
      proposals: [{ proposal: { id: 'p1', title: '新分類', uncertainties: [] }, operations: [
        { type: 'addClass', classType: 'middle', label: ' 共通分類 ', temporaryId: 'local-1', parentId: 'top' },
        { type: 'moveClass', classId: 'a', destinationId: 'local-1' }
      ], availableIds: ['top', 'a'], editableIds: ['a'], baseFingerprint: 'f' }],
      targetReviews: [{ targetId: 'a', disposition: 'move' }]
    },
    {
      proposals: [{ proposal: { id: 'p2', title: '新分類', uncertainties: [] }, operations: [
        { type: 'addClass', classType: 'middle', label: '共通分類', temporaryId: 'local-2', parentId: 'top' },
        { type: 'moveClass', classId: 'b', destinationId: 'local-2' }
      ], availableIds: ['top', 'b'], editableIds: ['b'], baseFingerprint: 'f' }],
      targetReviews: [{ targetId: 'b', disposition: 'move' }]
    }
  ], editor, 'plan');

  assert.equal(result.proposals.length, 1);
  const operations = result.proposals[0].operations;
  assert.equal(operations.filter((operation) => operation.type === 'addClass').length, 1);
  assert.deepEqual(operations.filter((operation) => operation.type === 'moveClass').map((operation) => operation.classId).sort(), ['a', 'b']);
  assert.equal(new Set(operations.map((operation) => operation.destinationId).filter(Boolean)).size, 1);
  assert.deepEqual(result.targetReviews.map((review) => review.targetId).sort(), ['a', 'b']);
  const summary = summarizeReorganizationPage(result, []);
  assert.equal(summary.dispositionCounts.move, 2);
  assert.equal(summary.categories[0].count, 2);
});
