const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname,
  '../web/js/editor/chat-next/proposals/rebase-fixed-reorganization-page-results.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { rebaseFixedReorganizationPageResults } = new Function(
  `${source}\nreturn { rebaseFixedReorganizationPageResults };`
)();

test('rebases saved page additions and destinations to edited labels without losing target judgments', () => {
  const pageResult = {
    proposals: [{
      proposal: { id: 'page-proposal' },
      operations: [
        { type: 'addClass', classType: 'middle', temporaryId: 'N1', label: '環境影響評価', parentId: 'top-1' },
        { type: 'moveClass', classId: 'class-1', destinationId: 'N1' }
      ]
    }],
    targetReviews: [{ targetId: 'class-1', disposition: 'move', destinationId: 'N1' }]
  };
  const pageResults = new Map([['page-1', pageResult]]);
  const previous = {
    categories: [{ kind: 'new_middle', key: 'environment', tempId: 'N1' }],
    additions: [{ temporaryId: 'N1', classType: 'middle', label: '環境影響評価', parentId: 'top-1' }]
  };
  const revised = {
    categories: [{ kind: 'new_middle', key: 'environment', tempId: 'N2' }],
    additions: [{ temporaryId: 'N2', classType: 'middle', label: '環境評価', parentId: 'top-1', description: '更新した基準' }]
  };

  rebaseFixedReorganizationPageResults(pageResults, previous, revised);

  assert.deepEqual(pageResult.proposals[0].operations, [
    { type: 'addClass', temporaryId: 'N2', classType: 'middle', label: '環境評価', parentId: 'top-1', description: '更新した基準' },
    { type: 'moveClass', classId: 'class-1', destinationId: 'N2' }
  ]);
  assert.deepEqual(pageResult.proposals[0].proposal.operations, pageResult.proposals[0].operations);
  assert.equal(pageResult.targetReviews[0].destinationId, 'N2');
  assert.equal(pageResult.targetReviews[0].disposition, 'move');
});

test('keeps unrelated or unplanned operations and judgments intact while rebasing', () => {
  const result = {
    proposals: [{ operations: [{ type: 'moveClass', classId: 'class-2', destinationId: 'existing-middle' }] }],
    targetReviews: [{ targetId: 'class-2', disposition: 'move', destinationId: 'existing-middle' }]
  };
  rebaseFixedReorganizationPageResults(new Map([['page-2', result]]), {
    categories: [{ kind: 'new_middle', key: 'unused', tempId: 'N1' }]
  }, { categories: [], additions: [] });
  assert.deepEqual(result.proposals[0].operations, [{ type: 'moveClass', classId: 'class-2', destinationId: 'existing-middle' }]);
  assert.deepEqual(result.targetReviews, [{ targetId: 'class-2', disposition: 'move', destinationId: 'existing-middle' }]);
});
