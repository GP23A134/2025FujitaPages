const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/proposals/proposal-contract.js');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/export function /g, 'function ');
const { createProposalValidationFailure } = new Function(`${source}\nreturn { createProposalValidationFailure };`)();

test('an invalid AI proposal becomes a terminal error instead of a user question', () => {
  const result = createProposalValidationFailure({
    blocked: [{ reason: '提案の説明または操作がありません。' }],
    scopeRequests: []
  }, { editableIds: ['class-1'] });

  assert.equal(result.status, 'failed');
  assert.equal(result.errorCode, 'INVALID_PROPOSAL_RESPONSE');
  assert.match(result.message, /提案の説明または操作がありません/u);
  assert.equal('pendingInteraction' in result, false);
  assert.deepEqual(result.checkpoint.scope, { editableIds: ['class-1'] });
});

test('out-of-scope proposals are reported as scope blocks, not model-format errors', () => {
  const result = createProposalValidationFailure({
    blocked: [{ reason: '変更案に、まだ許可されていないクラス範囲が含まれています。' }],
    scopeRequests: [{ classId: 'class-2', needsChange: true }]
  });

  assert.equal(result.status, 'scope_blocked');
  assert.equal(result.errorCode, undefined);
  assert.equal('pendingInteraction' in result, false);
  assert.equal(result.scopeRequests[0].classId, 'class-2');
});
