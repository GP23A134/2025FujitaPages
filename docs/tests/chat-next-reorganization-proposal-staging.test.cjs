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
  combined.alternativeGroups = [{ id: 'new-alt', proposalIds: ['combined'] }];
  const staged = { proposals: [{ stage: 'structure', proposal: { id: 'structure' } }], alternativeGroups: [] };
  const pipeline = new Function('stageDesignProposals', 'createCombinedReorganizationPreviews', 'groupValidatedMovesByParent',
    `${source}\nreturn { stageReorganizationProposals };`)(
    (...args) => { calls.push(['stage', ...args]); return staged; },
    (...args) => { calls.push(['combine', ...args]); return combined; },
    (items) => items
  );
  const result = pipeline.stageReorganizationProposals(['p'], [], {}, 'work');
  assert.deepEqual(result, { proposals: combined, alternativeGroups: combined.alternativeGroups });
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

test('groups all operations into one proposal when the total stays within 100', () => {
  const combinedSource = fs.readFileSync(path.join(__dirname,
    '../web/js/editor/chat-next/proposals/combined-reorganization-preview.js'), 'utf8')
    .replace(/^export function /gm, 'function ');
  const { createCombinedReorganizationPreviews } = new Function(`${combinedSource}\nreturn { createCombinedReorganizationPreviews };`)();
  const stagedSource = source;
  const pipeline = new Function('stageDesignProposals', 'createCombinedReorganizationPreviews', 'groupValidatedMovesByParent',
    `${stagedSource}\nreturn { stageReorganizationProposals };`)(
    () => { throw new Error('combined path should be used'); },
    createCombinedReorganizationPreviews,
    (items) => items
  );
  const operations = [
    { type: 'addClass', temporaryId: 'reorg:parent', classType: 'middle', label: '親', parentId: 'top-1' },
    { type: 'addClass', temporaryId: 'reorg:child', classType: 'middle', label: '子', parentId: 'reorg:parent' },
    { type: 'moveClass', classId: 'class-a', destinationId: 'reorg:child' },
    { type: 'addClass', temporaryId: 'reorg:grandchild', classType: 'middle', label: '孫', parentId: 'reorg:child' },
    { type: 'moveClass', classId: 'class-b', destinationId: 'reorg:grandchild' }
  ];
  const workItem = {
    proposal: { id: 'source', title: 'source', summary: 'source', operations, reason: '', uncertainties: [] },
    operations, editableIds: ['class-a', 'class-b'], availableIds: ['top-1'], operationPolicy: { allowMove: true },
    baseFingerprint: 'fp', baseDataHash: 'hash', status: 'pending'
  };
  const result = pipeline.stageReorganizationProposals([workItem], [], {
    getState: () => ({ classes: [{ id: 'top-1', type: 'top', label: '上位' }], relations: [] }),
    applyOperations: () => ({})
  }, 'work');
  assert.equal(result.proposals.length, 1);
  assert.deepEqual(result.proposals[0].operations.map((operation) => operation.temporaryId || operation.classId),
    ['reorg:parent', 'reorg:child', 'reorg:grandchild', 'class-a', 'class-b']);
  assert.equal(result.proposals[0].structureDependencyId, null);
  assert.equal(result.proposals[0].status, 'pending');
});
