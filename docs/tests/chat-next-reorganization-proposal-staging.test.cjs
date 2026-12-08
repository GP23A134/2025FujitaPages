const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/proposals/reorganization-proposal-staging.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace(/^export function /gm, 'function ');

test('uses the combined preview path first and falls back to staged proposals when it cannot combine', () => {
  const calls = [];
  const combined = [{ stage: 'combined', proposal: { id: 'combined' } }];
  const staged = { proposals: [{ stage: 'structure', proposal: { id: 'structure' } }], alternativeGroups: [] };
  const pipeline = new Function('stageDesignProposals', 'createCombinedReorganizationPreviews', 'groupValidatedMovesByParent',
    `${source}\nreturn { stageReorganizationProposals };`)(
    (...args) => { calls.push(['stage', ...args]); return staged; },
    (...args) => { calls.push(['combine', ...args]); return combined; },
    (items) => items
  );
  const result = pipeline.stageReorganizationProposals(['p'], [], {}, 'work');
  assert.deepEqual(result, { proposals: combined, alternativeGroups: [] });
  assert.deepEqual(calls.map(([kind]) => kind), ['combine']);

  const fallback = new Function('stageDesignProposals', 'createCombinedReorganizationPreviews', 'groupValidatedMovesByParent',
    `${source}\nreturn { stageReorganizationProposals };`)(
    (...args) => { calls.push(['stage', ...args]); return staged; },
    () => null,
    (items) => items
  );
  assert.equal(fallback.stageReorganizationProposals(['p'], [], {}, 'work'), staged);
  assert.equal(calls.at(-1)[0], 'stage');
});

test('attaches structure gates and groups movement proposals through the shared path', () => {
  const staged = {
    proposals: [
      { stage: 'structure', proposal: { id: 's1' } },
      { stage: 'movement', structureDependencyId: 's1', proposal: { id: 'm1' } }
    ],
    alternativeGroups: []
  };
  const pipeline = new Function('stageDesignProposals', 'createCombinedReorganizationPreviews', 'groupValidatedMovesByParent',
    `${source}\nreturn { prepareReviewableReorganizationProposals };`)(
    () => staged,
    () => null,
    (items, groups, editor) => [...items, { editorSeen: editor }]
  );
  const editor = {};
  const result = pipeline.prepareReviewableReorganizationProposals([], [], editor, 'work');
  assert.deepEqual(staged.proposals[1].structureGateIds, ['s1']);
  assert.deepEqual(staged.proposals[1].structureGateGroups, []);
  assert.equal(result.proposals.at(-1).editorSeen, editor);
  assert.equal(result.alternativeGroups, staged.alternativeGroups);
});
