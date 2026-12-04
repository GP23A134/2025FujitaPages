const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/proposals/alternative-groups.js');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/export function /g, 'function ');
const { connectAlternativeGroups } = new Function(`${source}\nreturn { connectAlternativeGroups };`)();
const contractPath = path.join(__dirname, '../web/js/editor/chat-next/proposals/proposal-contract.js');
const contractSource = fs.readFileSync(contractPath, 'utf8').replace(/export function /g, 'function ');
const { validateProposalResponse } = new Function(`${contractSource}\nreturn { validateProposalResponse };`)();

test('connects validated alternative groups to proposal items and preserves the groups for rendering', () => {
  const proposals = [
    { proposal: { id: 'move-a' }, status: 'pending' },
    { proposal: { id: 'move-b' }, status: 'pending' },
    { proposal: { id: 'rename-c' }, status: 'pending' }
  ];
  const groups = [{ id: 'conflict-1', proposalIds: ['move-a', 'move-b'] }];

  const result = connectAlternativeGroups(proposals, groups);

  assert.equal(result.proposals[0].alternativeGroupId, 'conflict-1');
  assert.equal(result.proposals[1].alternativeGroupId, 'conflict-1');
  assert.equal(Object.hasOwn(result.proposals[2], 'alternativeGroupId'), false);
  assert.deepEqual(result.alternativeGroups, groups);
  assert.equal(proposals[0].alternativeGroupId, undefined);
});

test('keeps proposals usable when no alternative groups were detected', () => {
  const proposals = [{ proposal: { id: 'move-a' }, status: 'pending' }];
  const result = connectAlternativeGroups(proposals, []);

  assert.deepEqual(result.proposals, proposals);
  assert.deepEqual(result.alternativeGroups, []);
});

test('connects automatically detected conflicting proposals to the same alternative group', () => {
  const classes = [
    { id: 'top-1', type: 'top', label: '分類' },
    { id: 'middle-1', type: 'middle', label: '移動先A' },
    { id: 'middle-2', type: 'middle', label: '移動先B' },
    { id: 'class-1', type: 'class', label: '対象' }
  ];
  const relations = [{ child: 'middle-1', parent: 'top-1' }, { child: 'middle-2', parent: 'top-1' }, { child: 'class-1', parent: 'middle-1' }];
  const editor = {
    getState: () => ({ classes, relations }),
    applyOperations: () => ({ classes, relations })
  };
  const existing = (classId) => ({ kind: 'existing_class', classId, tempId: null });
  const makeProposal = (id, destinationId) => ({
    id, title: id, summary: '対象を移動', reason: '分類を整理', uncertainties: [], questions: [],
    operations: [{
      type: 'move_target_class', target: existing('class-1'), newParent: existing(destinationId), tempId: null, label: null
    }]
  });
  const validated = validateProposalResponse({
    message: '移動案',
    proposals: [makeProposal('move-a', 'middle-1'), makeProposal('move-b', 'middle-2')],
    alternativeGroups: []
  }, { editor, referenceIds: ['top-1', 'middle-1', 'middle-2', 'class-1'], changeIds: ['class-1'] });
  const connected = connectAlternativeGroups(validated.proposals, validated.alternativeGroups);

  assert.equal(connected.proposals.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(connected.alternativeGroups)), [
    { id: 'conflict_1', proposalIds: ['move-a', 'move-b'] }
  ]);
  assert.equal(connected.proposals[0].alternativeGroupId, 'conflict_1');
  assert.equal(connected.proposals[1].alternativeGroupId, 'conflict_1');
});
