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
    structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
    proposals: [makeProposal('move-a', 'middle-1'), makeProposal('move-b', 'middle-2')],
    alternativeGroups: [],
    targetReviews: [{ targetId: 'class-1', disposition: 'move', reason: '' }]
  }, { editor, referenceIds: ['top-1', 'middle-1', 'middle-2', 'class-1'], changeIds: ['class-1'] });
  const connected = connectAlternativeGroups(validated.proposals, validated.alternativeGroups);

  assert.equal(connected.proposals.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(connected.alternativeGroups)), [
    { id: 'conflict_1', proposalIds: ['move-a', 'move-b'] }
  ]);
  assert.equal(connected.proposals[0].alternativeGroupId, 'conflict_1');
  assert.equal(connected.proposals[1].alternativeGroupId, 'conflict_1');
});

test('requires a disposition for every selected target in move-only work', () => {
  const classes = [
    { id: 'middle-1', type: 'middle', label: '移動先' },
    { id: 'class-1', type: 'class', label: '移動対象' },
    { id: 'class-2', type: 'class', label: '対象外にしないクラス' }
  ];
  const relations = [{ child: 'class-1', parent: 'middle-1' }, { child: 'class-2', parent: 'middle-1' }];
  const editor = {
    getState: () => ({ classes, relations }),
    applyOperations: () => ({ classes, relations })
  };
  const existing = (classId) => ({ kind: 'existing_class', classId, tempId: null });
  const incomplete = validateProposalResponse({
    message: '移動案',
    structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
    proposals: [{
      id: 'move-one', title: '移動', summary: '対象を移動', reason: '分類を整理', uncertainties: [], questions: [],
      operations: [{
        type: 'move_target_class', target: existing('class-1'), newParent: existing('middle-1'), tempId: null, label: null
      }]
    }],
    alternativeGroups: [],
    targetReviews: [{ targetId: 'class-1', disposition: 'unchanged', reason: '' }]
  }, {
    editor, referenceIds: ['middle-1', 'class-1', 'class-2'], changeIds: ['class-1', 'class-2'], requireTargetCoverage: true
  });

  assert.match(incomplete.blocked.map((item) => item.reason).join(' '), /class-2/u);
  assert.equal(incomplete.proposals.length, 0);
});

test('keeps a valid target proposal when another target has a contradictory review', () => {
  const classes = [
    { id: 'middle-1', type: 'middle', label: '移動先' },
    { id: 'class-1', type: 'class', label: '判定矛盾対象' },
    { id: 'class-2', type: 'class', label: '有効対象' }
  ];
  const relations = [{ child: 'class-1', parent: 'middle-1' }, { child: 'class-2', parent: 'middle-1' }];
  const editor = {
    getState: () => ({ classes, relations }),
    applyOperations: () => ({ classes, relations })
  };
  const existing = (classId) => ({ kind: 'existing_class', classId, tempId: null });
  const proposal = (id, targetId) => ({
    id, title: id, summary: '移動案', reason: '判断根拠', uncertainties: [], questions: [],
    operations: [{ type: 'move_target_class', target: existing(targetId), newParent: existing('middle-1'), tempId: null, label: null }]
  });
  const result = validateProposalResponse({
    message: '移動案',
    structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
    proposals: [proposal('invalid-one', 'class-1'), proposal('valid-two', 'class-2')],
    alternativeGroups: [],
    targetReviews: [
      { targetId: 'class-1', disposition: 'unchanged', reason: '現状維持' },
      { targetId: 'class-2', disposition: 'move', reason: '' }
    ]
  }, { editor, referenceIds: ['middle-1', 'class-1', 'class-2'], changeIds: ['class-1', 'class-2'], requireTargetCoverage: true });

  assert.deepEqual(result.proposals.map((item) => item.proposal.id), ['valid-two']);
  assert.ok(result.blocked.some((item) => item.proposalId === 'invalid-one'));
});

test('rejects one out-of-scope proposal while retaining other valid proposals', () => {
  const classes = [
    { id: 'middle-1', type: 'middle', label: '移動先' },
    { id: 'class-1', type: 'class', label: '許可対象' }
  ];
  const relations = [{ child: 'class-1', parent: 'middle-1' }];
  const editor = { getState: () => ({ classes, relations }), applyOperations: () => ({ classes, relations }) };
  const existing = (classId) => ({ kind: 'existing_class', classId, tempId: null });
  const proposal = (id, targetId) => ({
    id, title: id, summary: '移動案', reason: '判断根拠', uncertainties: [], questions: [],
    operations: [{ type: 'move_target_class', target: existing(targetId), newParent: existing('middle-1'), tempId: null, label: null }]
  });
  const result = validateProposalResponse({
    message: '移動案',
    structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
    proposals: [proposal('out-of-scope', 'outside-class'), proposal('valid', 'class-1')],
    alternativeGroups: [], targetReviews: []
  }, { editor, referenceIds: ['middle-1', 'class-1'], changeIds: ['class-1'] });

  assert.deepEqual(result.proposals.map((item) => item.proposal.id), ['valid']);
  assert.equal(result.scopeRequests.length, 1);
  assert.equal(result.scopeRequests[0].classId, 'outside-class');
  assert.equal(result.scopeRequests[0].needsChange, true);
});

test('accepts complete move, unchanged, and hold dispositions that match proposal operations', () => {
  const classes = [
    { id: 'middle-1', type: 'middle', label: '移動先' },
    { id: 'class-1', type: 'class', label: '移動対象' },
    { id: 'class-2', type: 'class', label: '移動不要対象' },
    { id: 'class-3', type: 'class', label: '保留対象' }
  ];
  const relations = [
    { child: 'class-1', parent: 'middle-1' },
    { child: 'class-2', parent: 'middle-1' },
    { child: 'class-3', parent: 'middle-1' }
  ];
  const editor = {
    getState: () => ({ classes, relations }),
    applyOperations: () => ({ classes, relations })
  };
  const existing = (classId) => ({ kind: 'existing_class', classId, tempId: null });
  const result = validateProposalResponse({
    message: '移動案',
    structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
    proposals: [{
      id: 'move-one', title: '移動', summary: '対象を移動', reason: '分類を整理', uncertainties: [], questions: [],
      operations: [{
        type: 'move_target_class', target: existing('class-1'), newParent: existing('middle-1'), tempId: null, label: null
      }]
    }],
    alternativeGroups: [],
    targetReviews: [
      { targetId: 'class-1', disposition: 'move', reason: '' },
      { targetId: 'class-2', disposition: 'unchanged', reason: '現在の分類先が適切' },
      { targetId: 'class-3', disposition: 'hold', reason: '用途を特定できない' }
    ]
  }, {
    editor,
    referenceIds: ['middle-1', 'class-1', 'class-2', 'class-3'],
    changeIds: ['class-1', 'class-2', 'class-3'],
    requireTargetCoverage: true
  });

  assert.deepEqual(result.blocked, []);
  assert.deepEqual(JSON.parse(JSON.stringify(result.targetReviews.map(({ targetLabel, disposition }) => ({ targetLabel, disposition })))), [
    { targetLabel: '移動対象', disposition: 'move' },
    { targetLabel: '移動不要対象', disposition: 'unchanged' },
    { targetLabel: '保留対象', disposition: 'hold' }
  ]);
  assert.equal(result.targetReviews[0].destinationLabel, '移動先');
  assert.equal(result.targetReviews[0].destinationId, 'middle-1');
});

test('requires a reason for held targets and returns readable labels for covered targets', () => {
  const classes = [
    { id: 'middle-1', type: 'middle', label: '移動先' },
    { id: 'class-1', type: 'class', label: '判断保留対象' }
  ];
  const relations = [{ child: 'class-1', parent: 'middle-1' }];
  const editor = {
    getState: () => ({ classes, relations }),
    applyOperations: () => ({ classes, relations })
  };
  const validate = (reason) => validateProposalResponse({
    message: '確認結果', proposals: [], alternativeGroups: [],
    structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
    targetReviews: [{ targetId: 'class-1', disposition: 'hold', reason }]
  }, { editor, referenceIds: ['middle-1', 'class-1'], changeIds: ['class-1'], requireTargetCoverage: true });

  const missingReason = validate('');
  assert.match(missingReason.blocked.map((item) => item.reason).join(' '), /理由がありません/u);
  const complete = validate('移動先を特定できない');
  assert.deepEqual(JSON.parse(JSON.stringify(complete.targetReviews)), [{
    targetId: 'class-1', targetLabel: '判断保留対象', disposition: 'hold', reason: '移動先を特定できない'
  }]);
});
