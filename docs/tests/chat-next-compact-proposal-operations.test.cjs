const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/proposals/compact-proposal-operations.js');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/export function /g, 'function ');
const { expandCompactProposalOperations } = new Function(`${source}\nreturn { expandCompactProposalOperations };`)();
const snapshot = { context: { classes: [
  { id: 'C1', type: 'class', access: 'editable' }, { id: 'C2', type: 'middle', access: 'reference_only' },
  { id: 'C3', type: 'top', access: 'reference_only' }
] } };

test('expands compact move, promotion, delete, add, and rename tuples', () => {
  const result = expandCompactProposalOperations({ proposals: [{ operations: [
    ['m', 'C1', 'C2'], ['p', 'C2'], ['d', 'C3'], ['a', 'middle', 'T1', '新設', 'C3'],
    ['a', 'top', 'T2', '上位', '-'], ['r', 'C1', '改名'], ['m', 'C1', '@T1']
  ] }], targetReviews: { unchangedIds: [], holds: [] } }, snapshot, [
    'move_target_class', 'move_middle_class', 'promote_middle_class', 'delete_top_class',
    'add_middle_class', 'add_top_class', 'rename_target_class'
  ]);

  assert.deepEqual(result.proposals[0].operations.map((operation) => operation.type), [
    'move_target_class', 'promote_middle_class', 'delete_top_class', 'add_middle_class',
    'add_top_class', 'rename_target_class', 'move_target_class'
  ]);
  assert.deepEqual(result.proposals[0].operations[0].target, {
    kind: 'existing_class', classId: 'C1', tempId: null
  });
  assert.deepEqual(result.proposals[0].operations[3].newParent, {
    kind: 'existing_class', classId: 'C3', tempId: null
  });
  assert.deepEqual(result.proposals[0].operations[6].newParent, {
    kind: 'temporary_class', classId: null, tempId: 'T1'
  });
  assert.deepEqual(result.targetReviews, [{ targetId: 'C1', disposition: 'move', reason: '' }]);
});

test('converts omitted editable targets to safe holds', () => {
  const targetSnapshot = { context: { classes: [
    { id: 'C1', type: 'class', access: 'editable' },
    { id: 'C2', type: 'middle', access: 'reference_only' },
    { id: 'C4', type: 'class', access: 'editable' }
  ] } };
  const result = expandCompactProposalOperations({ proposals: [{ operations: [['m', 'C1', 'C2']] }],
    targetReviews: { unchangedIds: [], holds: [] } }, targetSnapshot, ['move_target_class']);
  assert.deepEqual(result.targetReviews, [
    { targetId: 'C1', disposition: 'move', reason: '' },
    { targetId: 'C4', disposition: 'hold', reason: 'AIの判定が返されなかったため、安全のため保留しました。' }
  ]);
});

test('marks malformed compact tuples and operations outside the allowed set for proposal validation', () => {
  const targetReviews = { unchangedIds: [], holds: [] };
  const malformed = expandCompactProposalOperations({ proposals: [{ operations: [['x', 'C1']] }], targetReviews }, snapshot, []);
  const forbidden = expandCompactProposalOperations({ proposals: [{ operations: [['m', 'C1', 'C2']] }], targetReviews }, snapshot, []);
  assert.equal(malformed.proposals[0].operations[0].type, 'invalid_compact_operation');
  assert.deepEqual(forbidden.proposals, []);
  assert.deepEqual(forbidden.targetReviews, [{
    targetId: 'C1', disposition: 'hold', reason: '計画で許可されていない操作が含まれていたため、この対象は保留しました。'
  }]);
});

test('does not convert missing target decisions into holds when full coverage is required', () => {
  const targetReviews = { unchangedIds: [], holds: [] };
  const result = expandCompactProposalOperations({ proposals: [], targetReviews }, snapshot, [], { requireTargetCoverage: true });
  assert.deepEqual(result.targetReviews, []);
});

test('uses compact arrays in the strict proposal response schema', () => {
  const schemaSourcePath = path.join(__dirname, '../web/js/editor/chat-next/proposals/proposal-schema.js');
  const schemaSource = fs.readFileSync(schemaSourcePath, 'utf8').replace(/export const /g, 'const ');
  const { PROPOSAL_RESPONSE_SCHEMA } = new Function(`${schemaSource}\nreturn { PROPOSAL_RESPONSE_SCHEMA };`)();
  const operationSchema = PROPOSAL_RESPONSE_SCHEMA.properties.proposals.items.properties.operations.items;
  assert.equal(operationSchema.type, 'array');
  assert.equal(operationSchema.items.type, 'string');
  assert.equal(PROPOSAL_RESPONSE_SCHEMA.properties.message.maxLength, 120);
  assert.equal(PROPOSAL_RESPONSE_SCHEMA.properties.targetReviews.type, 'object');
  assert.deepEqual(PROPOSAL_RESPONSE_SCHEMA.required.includes('structureAssessment'), true);
});
