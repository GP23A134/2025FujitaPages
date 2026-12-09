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
const { createReorganizationPages, verifyPageCoverage, mergeReorganizationPageResults, resolveUnresolvedStructureTargets, summarizeReorganizationPage } = new Function(
  'splitTargetIds', 'TARGET_BATCH_SIZE',
  `${source}\nreturn { createReorganizationPages, verifyPageCoverage, mergeReorganizationPageResults, resolveUnresolvedStructureTargets, summarizeReorganizationPage };`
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

test('preserves every destination-expanded proposal ID and keeps each source as one alternative choice', () => {
  const editor = { getState: () => ({ classes: [], relations: [] }), applyOperations: () => ({}) };
  const source = (id, classId, destinations) => ({
    proposal: { id, title: id, uncertainties: [] },
    operations: destinations.map((destinationId, index) => ({ type: 'moveClass', classId: `${classId}-${index}`, destinationId })),
    availableIds: ['top', ...destinations], editableIds: destinations.map((_, index) => `${classId}-${index}`),
    baseFingerprint: 'f'
  });
  const result = mergeReorganizationPageResults([{
    proposals: [source('option-a', 'a', ['dest-a', 'dest-b', 'dest-c', 'dest-d']), source('option-b', 'b', ['dest-e'])],
    alternativeGroups: [{ id: 'choice', proposalIds: ['option-a', 'option-b'] }]
  }], editor, 'plan');

  assert.equal(result.alternativeGroups[0].proposalIds.length, 5);
  assert.deepEqual(result.alternativeGroups[0].choices.map((choice) => choice.proposalIds.length), [4, 1]);
  assert.equal(new Set(result.alternativeGroups[0].proposalIds).size, 5);
});

test('compacts structure assessment reasons across pages', () => {
  const editor = { getState: () => ({ classes: [], relations: [] }), applyOperations: () => ({}) };
  const result = mergeReorganizationPageResults([
    { structureAssessment: { needsRevision: true, reason: '共通する不足はありません。', affectedTargetIds: ['a'] } },
    { structureAssessment: { needsRevision: true, reason: '共通する不足はありません。', affectedTargetIds: ['b'] } },
    { structureAssessment: { needsRevision: true, reason: '個別対象を保留します。', affectedTargetIds: ['c'] } },
    { structureAssessment: { needsRevision: true, reason: '別の分類先が不足しています。', affectedTargetIds: ['d'] } },
    { structureAssessment: { needsRevision: true, reason: '追加の重複理由です。', affectedTargetIds: ['e'] } }
  ], editor, 'plan');

  assert.equal(result.structureAssessment.reason,
    '共通する不足はありません。、個別対象を保留します。、別の分類先が不足しています。、ほか1件');
  assert.deepEqual(result.structureAssessment.affectedTargetIds, ['a', 'b', 'c', 'd', 'e']);
});

test('keeps unaffected moves and marks unresolved structure targets as individual holds', () => {
  const combined = {
    proposals: [
      { proposal: { id: 'move-a' }, operations: [{ type: 'moveClass', classId: 'a', destinationId: 'existing' }], editableIds: ['a'] },
      { proposal: { id: 'move-b' }, operations: [
        { type: 'addClass', temporaryId: 'new-target', label: '追加先' },
        { type: 'moveClass', classId: 'b', destinationId: 'new-target' }
      ], editableIds: ['b'] }
    ],
    targetReviews: [
      { targetId: 'a', disposition: 'move', reason: '' },
      { targetId: 'b', disposition: 'move', reason: '' },
      { targetId: 'c', disposition: 'hold', reason: '意味を特定できません。' }
    ],
    structureAssessment: {
      needsRevision: true, reason: '個別対象の情報が不足しています。', affectedTargetIds: ['b', 'c']
    }
  };

  const resolved = resolveUnresolvedStructureTargets(combined);
  assert.ok(resolved);
  assert.equal(resolved.structureAssessment.needsRevision, false);
  assert.equal(resolved.structureAssessment.unresolved, true);
  assert.deepEqual(resolved.structureAssessment.affectedTargetIds, ['b', 'c']);
  assert.deepEqual(resolved.proposals.map((item) => item.proposal.id), ['move-a']);
  assert.equal(resolved.targetReviews.find((review) => review.targetId === 'a').disposition, 'move');
  assert.equal(resolved.targetReviews.find((review) => review.targetId === 'b').disposition, 'hold');
  assert.equal(resolved.targetReviews.find((review) => review.targetId === 'c').disposition, 'hold');
  assert.equal(combined.targetReviews.find((review) => review.targetId === 'b').disposition, 'move',
    '元の結果オブジェクトは変更しない');
  assert.equal(resolveUnresolvedStructureTargets({ structureAssessment: { affectedTargetIds: [] } }), null,
    '影響対象が分からない場合は部分確定しない');
});
