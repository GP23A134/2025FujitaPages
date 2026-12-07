const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/proposals/staged-reorganization.js');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/export function /g, 'function ');
const { stageDesignProposals } = new Function(`${source}\nreturn { stageDesignProposals };`)();

function makeItem(id, label) {
  const temporaryId = 'temp-class';
  const operations = [
    { type: 'addClass', classType: 'middle', label, temporaryId, parentId: 'top-1' },
    { type: 'moveClass', classId: 'class-1', destinationId: temporaryId }
  ];
  return {
    proposal: { id, title: `提案 ${id}`, operations },
    operations,
    baseFingerprint: 'fingerprint',
    editableIds: ['class-1'],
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
