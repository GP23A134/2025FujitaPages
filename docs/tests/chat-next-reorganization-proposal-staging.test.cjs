const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/proposals/reorganization-proposal-staging.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace(/^export function /gm, 'function ');

test('uses the combined preview path and does not fall back to split structure/movement staging', () => {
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

  let stagedFallbackCalled = false;
  const failing = new Function('stageDesignProposals', 'createCombinedReorganizationPreviews', 'groupValidatedMovesByParent',
    `${source}\nreturn { stageReorganizationProposals };`)(
    (...args) => { stagedFallbackCalled = true; calls.push(['stage', ...args]); return staged; },
    () => null,
    (items) => items
  );
  assert.throws(() => failing.stageReorganizationProposals(['p'], [], {}, 'work'), {
    code: 'REORGANIZATION_PROPOSAL_ASSEMBLY_FAILED', message: /統合できませんでした/u
  });
  assert.equal(stagedFallbackCalled, false);
});

test('retains the legacy dependency helper behavior without using it as a staging fallback', () => {
  const staged = {
    proposals: [
      { stage: 'structure', proposal: { id: 's1' } },
      { stage: 'movement', structureDependencyId: 's1', proposal: { id: 'm1' } }
    ],
    alternativeGroups: []
  };
  const pipeline = new Function('stageDesignProposals', 'createCombinedReorganizationPreviews', 'groupValidatedMovesByParent',
    `${source}\nreturn { attachStructureProposalDependencies };`)(
    () => staged,
    () => null,
    (items) => items
  );
  const result = pipeline.attachStructureProposalDependencies(staged);
  assert.deepEqual(staged.proposals[1].structureGateIds, ['s1']);
  assert.deepEqual(staged.proposals[1].structureGateGroups, []);
  assert.equal(result, staged);
});

test('groups operations by new middle class and bundles child cards for one-step application', () => {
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
  assert.equal(result.proposals.length, 3);
  const [parent, child, grandchild] = result.proposals;
  assert.deepEqual(parent.operations.map((operation) => operation.temporaryId || operation.classId), ['reorg:parent']);
  assert.deepEqual(child.operations.map((operation) => operation.temporaryId || operation.classId), ['reorg:child', 'class-a']);
  assert.deepEqual(grandchild.operations.map((operation) => operation.temporaryId || operation.classId), ['reorg:grandchild', 'class-b']);
  assert.equal(parent.structureDependencyId, null);
  assert.deepEqual(parent.choiceBundleMemberIds, [child.proposal.id, grandchild.proposal.id]);
  assert.equal(child.choiceBundleRootId, parent.proposal.id);
  assert.equal(grandchild.choiceBundleRootId, parent.proposal.id);
  assert.deepEqual([parent.structureDependencyId, child.structureDependencyId, grandchild.structureDependencyId], [null, null, null]);
  assert.deepEqual([parent.status, child.status, grandchild.status], ['pending', 'pending', 'pending']);
});
