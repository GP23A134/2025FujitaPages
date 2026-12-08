const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '../web/js/editor/chat-next');
function load(relativePath, names) {
  const source = fs.readFileSync(path.join(root, relativePath), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/export async function /g, 'async function ')
    .replace(/export function /g, 'function ');
  return new Function(`${source}\nreturn { ${names.join(', ')} };`)();
}

const { completeFixedReorganizationProposals } = load(
  'proposals/fixed-reorganization-proposals.js', ['completeFixedReorganizationProposals']
);
const { validateProposalResponse } = load('proposals/proposal-contract.js', ['validateProposalResponse']);
const middle = (temporaryId, label, parentId) => ({
  classType: 'middle', temporaryId, label, parentId, description: `${label}の分類基準`
});
const add = (temporaryId, label, parentId) => ({
  type: 'add_middle_class', target: null,
  newParent: { kind: parentId.startsWith('reorg-middle-') ? 'temporary_class' : 'existing_class',
    classId: parentId.startsWith('reorg-middle-') ? null : parentId,
    tempId: parentId.startsWith('reorg-middle-') ? parentId : null },
  tempId: temporaryId, label
});
const move = (targetId, destinationId) => ({
  type: 'move_target_class', target: { kind: 'existing_class', classId: targetId, tempId: null },
  newParent: { kind: 'temporary_class', classId: null, tempId: destinationId }, tempId: null, label: null
});
const proposal = (id, operations) => ({ id, title: '案', summary: '要約', reason: '理由', uncertainties: [], questions: [], operations });

test('drops redundant add-only proposals and attaches the approved nested chain to the move', () => {
  const structurePlan = { additions: [
    middle('reorg-middle-parent', '親分類', 'top-1'),
    middle('reorg-middle-child', '子分類', 'reorg-middle-parent')
  ] };
  const input = {
    message: '判定',
    proposals: [
      proposal('structure-only', [add('reorg-middle-parent', '親分類', 'top-1'), add('reorg-middle-child', '子分類', 'reorg-middle-parent')]),
      proposal('move-1', [move('class-1', 'reorg-middle-child')])
    ],
    alternativeGroups: [{ id: 'alt-1', proposalIds: ['structure-only', 'move-1'] }]
  };

  const result = completeFixedReorganizationProposals(input, structurePlan);
  assert.deepEqual(result.proposals.map((item) => item.id), ['move-1']);
  assert.deepEqual(result.proposals[0].operations.map((operation) => operation.tempId || operation.type), [
    'reorg-middle-parent', 'reorg-middle-child', 'move_target_class'
  ]);
  assert.deepEqual(result.alternativeGroups, []);
  assert.equal(input.proposals.length, 2, '入力応答は変更しない');
});

test('the normalized split response passes design validation with the full approved chain', () => {
  const classes = [
    { id: 'top-1', type: 'top', label: '分類領域' },
    { id: 'old-middle', type: 'middle', label: '旧分類' },
    { id: 'class-1', type: 'class', label: '対象' }
  ];
  const relations = [{ child: 'old-middle', parent: 'top-1' }, { child: 'class-1', parent: 'old-middle' }];
  const calls = [];
  const editor = {
    getState: () => ({ classes, relations }),
    applyOperations: (operations) => { calls.push(operations); return { classes, relations }; }
  };
  const structurePlan = { additions: [
    middle('reorg-middle-parent', '親分類', 'top-1'),
    middle('reorg-middle-child', '子分類', 'reorg-middle-parent')
  ] };
  const raw = {
    message: '対象を分類します。',
    structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
    proposals: [
      proposal('structure-only', [add('reorg-middle-parent', '親分類', 'top-1'), add('reorg-middle-child', '子分類', 'reorg-middle-parent')]),
      proposal('move-1', [move('class-1', 'reorg-middle-child')])
    ],
    alternativeGroups: [],
    targetReviews: [{ targetId: 'class-1', disposition: 'move', destinationId: 'reorg-middle-child', reason: '' }]
  };
  const normalized = completeFixedReorganizationProposals(raw, structurePlan);

  const result = validateProposalResponse(normalized, {
    editor, referenceIds: ['top-1', 'old-middle', 'class-1'], changeIds: ['class-1'],
    allowedOperations: ['move_target_class', 'add_middle_class'], structureMode: 'design'
  });
  assert.equal(result.proposals.length, 1);
  assert.equal(result.blocked.length, 0);
  assert.deepEqual(calls[0].map((operation) => operation.type), ['addClass', 'addClass', 'moveClass']);
});

test('splits a safe multi-destination proposal and attaches each destination chain', () => {
  const structurePlan = { additions: [
    middle('reorg-middle-a', '分類A', 'top-1'),
    middle('reorg-middle-b', '分類B', 'top-1')
  ] };
  const input = { proposals: [proposal('combined', [
    add('reorg-middle-a', '分類A', 'top-1'),
    add('reorg-middle-b', '分類B', 'top-1'),
    move('class-1', 'reorg-middle-a'),
    move('class-2', 'reorg-middle-b')
  ])], alternativeGroups: [] };

  const result = completeFixedReorganizationProposals(input, structurePlan);
  assert.equal(result.proposals.length, 2);
  assert.deepEqual(result.proposals.map((item) => item.operations.map((operation) => operation.tempId || operation.type)), [
    ['reorg-middle-a', 'move_target_class'],
    ['reorg-middle-b', 'move_target_class']
  ]);
  assert.notEqual(result.proposals[0].id, result.proposals[1].id);
});

test('removes unused approved additions when a page chooses an existing destination', () => {
  const structurePlan = { additions: [middle('reorg-middle-unused', '未使用分類', 'top-1')] };
  const input = { proposals: [
    proposal('unused-add', [add('reorg-middle-unused', '未使用分類', 'top-1')]),
    proposal('existing-destination', [{
      ...move('class-1', 'middle-existing'),
      newParent: { kind: 'existing_class', classId: 'middle-existing', tempId: null }
    }])
  ], alternativeGroups: [] };

  const result = completeFixedReorganizationProposals(input, structurePlan);
  assert.deepEqual(result.proposals.map((item) => item.id), ['existing-destination']);
  assert.equal(result.proposals[0].operations.length, 1);
});

test('does not discard additions that differ from the approved structure', () => {
  const structurePlan = { additions: [middle('reorg-middle-approved', '確定名', 'top-1')] };
  const input = { proposals: [proposal('tampered', [add('reorg-middle-approved', '別名', 'top-1')])], alternativeGroups: [] };

  const result = completeFixedReorganizationProposals(input, structurePlan);
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].operations[0].label, '別名');
});

test('leaves additions outside the approved plan for the validator to reject', () => {
  const structurePlan = { additions: [middle('reorg-middle-approved', '確定名', 'top-1')] };
  const input = { proposals: [proposal('unplanned', [add('unplanned-middle', '未承認分類', 'top-1')])], alternativeGroups: [] };

  const result = completeFixedReorganizationProposals(input, structurePlan);
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].operations[0].tempId, 'unplanned-middle');
});
