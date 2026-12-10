const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/proposals/move-target-clustering.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/^export function /gm, 'function ');
const { clusterEquivalentMoveTargets, expandClusteredMoveResponse } = new Function(
  `${source}\nreturn { clusterEquivalentMoveTargets, expandClusteredMoveResponse };`
)();

test('clusters only targets with the same normalized label, type, and current parent', () => {
  const rows = [
    ['opaque-a', '  環境影響評価 ', 'class', 'parent-a'],
    ['opaque-b', '環境影響評価', 'class', 'parent-a'],
    ['opaque-c', '環境影響評価', 'middle', 'parent-a'],
    ['opaque-d', '環境影響評価', 'class', 'parent-b'],
    ['opaque-e', '地域環境', 'class', 'parent-a']
  ];
  const result = clusterEquivalentMoveTargets(rows);
  assert.deepEqual(result.editableClasses.map(([id]) => id), ['opaque-a', 'opaque-c', 'opaque-d', 'opaque-e']);
  assert.deepEqual(result.membersByRepresentative.get('opaque-a'), ['opaque-a', 'opaque-b']);
});

test('expands a representative movement, unchanged judgment, and hold to every cluster member', () => {
  const members = new Map([['opaque-a', ['opaque-a', 'opaque-b']]]);
  const response = {
    proposals: [{ id: 'move', operations: [['m', 'opaque-a', 'parent-new']] }],
    targetReviews: { unchangedIds: ['opaque-c', 'opaque-a'], holds: [['opaque-a', 'ambiguous_target']] }
  };
  const expanded = expandClusteredMoveResponse(response, members);
  assert.deepEqual(expanded.proposals[0].operations, [
    ['m', 'opaque-a', 'parent-new'], ['m', 'opaque-b', 'parent-new']
  ]);
  assert.deepEqual(expanded.targetReviews.unchangedIds, ['opaque-c', 'opaque-a', 'opaque-b']);
  assert.deepEqual(expanded.targetReviews.holds, [
    ['opaque-a', 'ambiguous_target'], ['opaque-b', 'ambiguous_target']
  ]);
  assert.deepEqual(response.proposals[0].operations, [['m', 'opaque-a', 'parent-new']]);
});
