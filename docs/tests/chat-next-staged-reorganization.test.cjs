const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/proposals/staged-reorganization.js');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/export function /g, 'function ');
const { stageDesignProposals } = new Function(`${source}\nreturn { stageDesignProposals };`)();
const stagingSource = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/proposals/reorganization-proposal-staging.js'), 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace(/export function /g, 'function ');
const { attachStructureProposalDependencies } = new Function(
  `${stagingSource}\nreturn { attachStructureProposalDependencies };`
)();

function makeItem(id, label) {
  const temporaryId = `${id}-temp-class`;
  const classId = `${id}-class-1`;
  const operations = [
    { type: 'addClass', classType: 'middle', label, temporaryId, parentId: 'top-1' },
    { type: 'moveClass', classId, destinationId: temporaryId }
  ];
  return {
    proposal: { id, title: `提案 ${id}`, operations },
    operations,
    baseFingerprint: 'fingerprint',
    editableIds: [classId],
    availableIds: ['class-1', 'top-1'],
    operationPolicy: { allowedTypes: ['addClass', 'moveClass'] },
    candidate: { classes: [], relations: [] },
    status: 'pending'
  };
}

test('separates structure and movement proposals, namespaces temporary IDs, and locks dependent moves', () => {
  const editor = { applyOperations: (operations) => ({ classes: [], relations: [], verifiedOperations: operations }) };
  const result = stageDesignProposals([makeItem('proposal-1', '分類A'), makeItem('proposal-2', '分類B')], [], editor, 'plan-1');

  assert.equal(result.proposals.length, 4);
  const structures = result.proposals.filter((item) => item.stage === 'structure');
  const movements = result.proposals.filter((item) => item.stage === 'movement');
  assert.equal(structures.length, 2);
  assert.equal(movements.length, 2);
  assert.notEqual(structures[0].operations[0].temporaryId, structures[1].operations[0].temporaryId);
  for (const movement of movements) {
    assert.equal(movement.status, 'waiting_structure');
    assert.equal(movement.structurePlanId, 'plan-1');
    const dependency = structures.find((item) => item.proposal.id === movement.structureDependencyId);
    assert.ok(dependency);
    assert.equal(movement.operations[0].destinationId, dependency.operations[0].temporaryId);
  }
});

test('validates additions across proposals as one parent-first batch and preserves their dependency', () => {
  const applied = [];
  const editor = { applyOperations: (operations) => {
    applied.push(operations);
    return { classes: [], relations: [], verifiedOperations: operations };
  } };
  const proposals = [
    {
      proposal: { id: 'parent-plan', title: '親の追加', operations: [
        { type: 'addClass', classType: 'middle', label: '親分類', temporaryId: 'parent-temp', parentId: 'top-1' },
        { type: 'moveClass', classId: 'target-parent', destinationId: 'parent-temp' }
      ] },
      operations: [
        { type: 'addClass', classType: 'middle', label: '親分類', temporaryId: 'parent-temp', parentId: 'top-1' },
        { type: 'moveClass', classId: 'target-parent', destinationId: 'parent-temp' }
      ],
      baseFingerprint: 'shared-fingerprint', editableIds: ['target-parent'], availableIds: ['top-1'],
      operationPolicy: { allowedTypes: ['addClass', 'moveClass'], addClassTypes: ['middle', 'class'] }
    },
    {
      proposal: { id: 'child-plan', title: '子の追加', operations: [
        { type: 'addClass', classType: 'class', label: '子分類', temporaryId: 'child-temp', parentId: 'parent-temp' },
        { type: 'moveClass', classId: 'target-child', destinationId: 'child-temp' }
      ] },
      operations: [
        { type: 'addClass', classType: 'class', label: '子分類', temporaryId: 'child-temp', parentId: 'parent-temp' },
        { type: 'moveClass', classId: 'target-child', destinationId: 'child-temp' }
      ],
      baseFingerprint: 'shared-fingerprint', editableIds: ['target-child'], availableIds: ['top-1'],
      operationPolicy: { allowedTypes: ['addClass', 'moveClass'], addClassTypes: ['middle', 'class'] }
    }
  ];

  const staged = attachStructureProposalDependencies(
    stageDesignProposals(proposals, [], editor, 'plan')
  );
  assert.deepEqual(applied[0].map((operation) => operation.temporaryId), ['parent-temp', 'child-temp'],
    '親クラスを先にして追加操作全体を一括検証する');
  const parentStructure = staged.proposals.find((item) => item.proposal.id === 'parent-plan__structure');
  const childStructure = staged.proposals.find((item) => item.proposal.id === 'child-plan__structure');
  const childMovement = staged.proposals.find((item) => item.proposal.id === 'child-plan__movement');
  assert.equal(childStructure.structureDependencyId, parentStructure.proposal.id);
  assert.equal(childStructure.status, 'waiting_structure');
  assert.equal(childMovement.structureDependencyId, childStructure.proposal.id);
  assert.equal(childMovement.status, 'waiting_structure');
});

test('rejects duplicate new class names across proposals instead of risking duplicate or conflicting creation', () => {
  const editor = { applyOperations: () => ({ classes: [], relations: [] }) };
  assert.throws(() => stageDesignProposals([
    makeItem('proposal-1', '同じ分類'),
    makeItem('proposal-2', '同じ分類')
  ], [], editor, 'plan-1'), /同じ種類の「同じ分類」が重複/u);
});

test('keeps movement chunks dependent on their shared addition proposal', () => {
  const addition = {
    type: 'addClass', classType: 'middle', label: '共通分類', temporaryId: 'reorg:temp', parentId: 'top-1'
  };
  const moveOperations = Array.from({ length: 101 }, (_, index) => ({
    type: 'moveClass', classId: `class-${index}`, destinationId: 'reorg:temp'
  }));
  const proposals = [{
    ...makeItem('group-1', '共通分類'),
    proposal: { id: 'group-1', title: '共通分類への移動', operations: [addition, ...moveOperations.slice(0, 99)] },
    operations: [addition, ...moveOperations.slice(0, 99)]
  }, {
    ...makeItem('group-2', '共通分類'),
    proposal: { id: 'group-2', title: '共通分類への移動', operations: moveOperations.slice(99) },
    operations: moveOperations.slice(99)
  }];
  const editor = { applyOperations: (operations) => ({ classes: [], relations: [], verifiedOperations: operations }) };
  const result = stageDesignProposals(proposals, [], editor, 'plan-1');
  const structure = result.proposals.find((item) => item.stage === 'structure');
  const movements = result.proposals.filter((item) => item.stage === 'movement');
  assert.equal(movements.length, 2);
  for (const movement of movements) {
    assert.equal(movement.status, 'waiting_structure');
    assert.equal(movement.structureDependencyId, structure.proposal.id);
    assert.equal(movement.operations.every((operation) => operation.destinationId === structure.operations[0].temporaryId), true);
  }
});
