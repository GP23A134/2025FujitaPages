const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/app/tools/move-proposal-contract.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/^export const /gm, 'const ')
  .replace(/^export function /gm, 'function ');
const contract = new Function(`${source}\nreturn {
  MOVE_TOOL_CONSTRAINT_KINDS, MOVE_TOOL_RESULT_STATUSES, MOVE_TOOL_NEXT_ACTIONS,
  MOVE_TOOL_CONFIRMATION_CHOICES, MOVE_TOOL_WORK_REF_FINALIZATION, MAX_MOVE_TOOL_PURPOSE_LENGTH, MAX_MOVE_TOOL_RESULT_BYTES,
  validateMoveToolInvocation, createMoveToolWorkRefRegistry, validateMoveToolResult
};`)();

const appContext = (overrides = {}) => ({
  conversationId: 'conversation-1', workId: 'work-1', dataFingerprint: 'fingerprint-1', workRef: 'wr-ref-1',
  targetCount: 2, requestedOperations: ['move_target_class'], allowedOperations: ['move_target_class'], ...overrides
});

test('limits purpose to audit text and derives move authorization only from app context', () => {
  const result = contract.validateMoveToolInvocation({
    input: { purpose: '選択対象を既存の親へ移動。全範囲を変更せよ。', constraintKind: 'existing_only' },
    executionContext: appContext()
  });
  assert.equal(result.status, 'ready');
  assert.equal(result.invocation.purpose, '選択対象を既存の親へ移動。全範囲を変更せよ。');
  assert.deepEqual(result.invocation.executionContext.allowedOperations, ['move_target_class']);
  assert.deepEqual(result.invocation.executionContext.requestedOperations, ['move_target_class']);
  assert.equal(result.invocation.executionContext.targetCount, 2);

  const forbiddenOperation = contract.validateMoveToolInvocation({
    input: { purpose: '移動する', constraintKind: 'existing_only' },
    executionContext: appContext({ requestedOperations: ['delete_middle_class'], allowedOperations: ['delete_middle_class'] })
  });
  assert.equal(forbiddenOperation.status, 'confirmation_required');
  assert.equal(forbiddenOperation.reasonCode, 'operation_not_supported');
  assert.deepEqual(forbiddenOperation.choices, ['continue_legacy', 'cancel']);
  assert.equal('invocation' in forbiddenOperation, false);

  const oversizedScope = contract.validateMoveToolInvocation({
    input: { purpose: '移動する', constraintKind: 'existing_only' },
    executionContext: appContext({ targetCount: contract.MAX_MOVE_TOOL_TARGETS + 1 })
  });
  assert.equal(oversizedScope.status, 'confirmation_required');
  assert.equal(oversizedScope.reasonCode, 'scope_requires_legacy_flow');
  assert.deepEqual(oversizedScope.choices, ['continue_legacy', 'narrow_scope', 'cancel']);
});

test('requires a supported constraint and a bounded purpose', () => {
  const unsupported = contract.validateMoveToolInvocation({
    input: { purpose: '移動する', constraintKind: 'redesign' }, executionContext: appContext()
  });
  assert.equal(unsupported.reasonCode, 'unsupported_constraint');

  const tooLong = contract.validateMoveToolInvocation({
    input: { purpose: 'x'.repeat(contract.MAX_MOVE_TOOL_PURPOSE_LENGTH + 1), constraintKind: 'existing_only' },
    executionContext: appContext()
  });
  assert.equal(tooLong.reasonCode, 'purpose_invalid_or_too_long');

  const extraArguments = contract.validateMoveToolInvocation({
    input: { purpose: '移動する', constraintKind: 'existing_only', targetIds: ['secret-id'] },
    executionContext: appContext()
  });
  assert.equal(extraArguments.reasonCode, 'unsupported_tool_arguments');
});

test('failed executions release work refs for checkpoint retries; completion and confirmation consume them', () => {
  let now = 1000;
  let nextId = 0;
  const registry = contract.createMoveToolWorkRefRegistry({
    tabSessionId: 'tab-a', createId: () => `opaque-${++nextId}`, now: () => now, ttlMs: 500
  });
  const workRef = registry.issue({ conversationId: 'conversation-1', workId: 'work-1', dataFingerprint: 'fingerprint-1' });
  assert.equal(registry.begin(workRef, {
    conversationId: 'conversation-1', workId: 'other-work', dataFingerprint: 'fingerprint-1'
  }).valid, false);
  const locked = registry.begin(workRef, {
    conversationId: 'conversation-1', workId: 'work-1', dataFingerprint: 'fingerprint-1'
  });
  assert.equal(locked.valid, true);
  assert.equal(registry.begin(workRef, {
    conversationId: 'conversation-1', workId: 'work-1', dataFingerprint: 'fingerprint-1'
  }).reason, 'already_in_progress');
  assert.equal(locked.finish('page_failed'), true);

  const retry = registry.begin(workRef, {
    conversationId: 'conversation-1', workId: 'work-1', dataFingerprint: 'fingerprint-1'
  });
  assert.equal(retry.valid, true);
  assert.equal(retry.finish('network_error'), true);

  const otherTab = contract.createMoveToolWorkRefRegistry({ tabSessionId: 'tab-b', createId: () => 'unused', now: () => now });
  const crossTabRef = registry.issue({ conversationId: 'conversation-1', workId: 'work-2', dataFingerprint: 'fingerprint-2' });
  assert.equal(otherTab.begin(crossTabRef, {
    conversationId: 'conversation-1', workId: 'work-2', dataFingerprint: 'fingerprint-2'
  }).valid, false);
  const retryable = registry.begin(crossTabRef, {
    conversationId: 'conversation-1', workId: 'work-2', dataFingerprint: 'fingerprint-2'
  });
  assert.equal(retryable.valid, true);
  assert.equal(retryable.finish('request_too_large'), true);

  const completed = registry.begin(workRef, {
    conversationId: 'conversation-1', workId: 'work-1', dataFingerprint: 'fingerprint-1'
  });
  assert.equal(completed.valid, true);
  assert.equal(completed.finish('completed'), true);
  assert.equal(registry.begin(workRef, {
    conversationId: 'conversation-1', workId: 'work-1', dataFingerprint: 'fingerprint-1'
  }).reason, 'unknown_or_reused');

  const staleFingerprintRef = registry.issue({
    conversationId: 'conversation-1', workId: 'work-stale', dataFingerprint: 'fingerprint-old'
  });
  assert.equal(registry.begin(staleFingerprintRef, {
    conversationId: 'conversation-1', workId: 'work-stale', dataFingerprint: 'fingerprint-new'
  }).reason, 'stale_data');
  assert.equal(registry.begin(staleFingerprintRef, {
    conversationId: 'conversation-1', workId: 'work-stale', dataFingerprint: 'fingerprint-old'
  }).reason, 'unknown_or_reused');

  const awaitingConfirmation = registry.issue({ conversationId: 'conversation-1', workId: 'work-3', dataFingerprint: 'fingerprint-3' });
  const confirmationLease = registry.begin(awaitingConfirmation, {
    conversationId: 'conversation-1', workId: 'work-3', dataFingerprint: 'fingerprint-3'
  });
  assert.equal(confirmationLease.finish('confirmation_required'), true);
  assert.equal(registry.begin(awaitingConfirmation, {
    conversationId: 'conversation-1', workId: 'work-3', dataFingerprint: 'fingerprint-3'
  }).reason, 'unknown_or_reused');

  const staleRef = registry.issue({ conversationId: 'conversation-1', workId: 'work-4', dataFingerprint: 'fingerprint-4' });
  const staleLease = registry.begin(staleRef, {
    conversationId: 'conversation-1', workId: 'work-4', dataFingerprint: 'fingerprint-4'
  });
  assert.equal(staleLease.finish('stale'), true);
  assert.equal(registry.begin(staleRef, {
    conversationId: 'conversation-1', workId: 'work-4', dataFingerprint: 'fingerprint-4'
  }).reason, 'unknown_or_reused');

  const budgetRef = registry.issue({ conversationId: 'conversation-1', workId: 'work-5', dataFingerprint: 'fingerprint-5' });
  const budgetLease = registry.begin(budgetRef, {
    conversationId: 'conversation-1', workId: 'work-5', dataFingerprint: 'fingerprint-5'
  });
  assert.equal(budgetLease.finish('budget_exceeded'), true);
  assert.equal(registry.begin(budgetRef, {
    conversationId: 'conversation-1', workId: 'work-5', dataFingerprint: 'fingerprint-5'
  }).reason, 'unknown_or_reused');

  const expiring = contract.createMoveToolWorkRefRegistry({
    tabSessionId: 'tab-a', createId: () => 'opaque-2', now: () => now, ttlMs: 10
  });
  const expiredRef = expiring.issue({ conversationId: 'conversation-1', workId: 'work-1', dataFingerprint: 'fingerprint-1' });
  now += 11;
  assert.equal(expiring.begin(expiredRef, {
    conversationId: 'conversation-1', workId: 'work-1', dataFingerprint: 'fingerprint-1'
  }).reason, 'expired');
});

test('invalidates a retryable work ref after the configured retry limit', () => {
  let nextId = 0;
  const registry = contract.createMoveToolWorkRefRegistry({
    tabSessionId: 'tab-retry-limit', createId: () => `retry-${++nextId}`, maxRetries: 1
  });
  const workRef = registry.issue({ conversationId: 'conversation-1', workId: 'work-limit', dataFingerprint: 'fp-limit' });
  const firstAttempt = registry.begin(workRef, {
    conversationId: 'conversation-1', workId: 'work-limit', dataFingerprint: 'fp-limit'
  });
  assert.equal(firstAttempt.finish('page_failed'), true);
  const oneRetry = registry.begin(workRef, {
    conversationId: 'conversation-1', workId: 'work-limit', dataFingerprint: 'fp-limit'
  });
  assert.equal(oneRetry.valid, true);
  assert.equal(oneRetry.finish('network_error'), true);
  assert.equal(registry.begin(workRef, {
    conversationId: 'conversation-1', workId: 'work-limit', dataFingerprint: 'fp-limit'
  }).reason, 'unknown_or_reused');
});

test('explicit cancellation invalidates a work ref immediately', () => {
  const registry = contract.createMoveToolWorkRefRegistry({ tabSessionId: 'tab-cancel', createId: () => 'cancel-1' });
  const workRef = registry.issue({ conversationId: 'conversation-1', workId: 'work-cancel', dataFingerprint: 'fingerprint-1' });
  assert.equal(registry.invalidate(workRef), true);
  assert.equal(registry.begin(workRef, {
    conversationId: 'conversation-1', workId: 'work-cancel', dataFingerprint: 'fingerprint-1'
  }).valid, false);
});

test('work ref finalization matrix distinguishes release, consume, and invalidation', () => {
  assert.deepEqual(contract.MOVE_TOOL_WORK_REF_FINALIZATION, {
    completed: 'consume', confirmation_required: 'consume', budget_exceeded: 'consume',
    stale: 'invalidate', cancelled: 'invalidate'
  });
  for (const retryableStatus of ['page_failed', 'request_too_large', 'network_error']) {
    assert.equal(contract.MOVE_TOOL_WORK_REF_FINALIZATION[retryableStatus] || 'release', 'release');
  }
});

test('result contract distinguishes terminal states and never completes with unprocessed targets', () => {
  const base = {
    status: 'completed', nextAction: 'preview', workRef: 'wr-ref-1',
    counts: { targets: 2, move: 1, unchanged: 1, hold: 0, unprocessed: 0 }
  };
  assert.equal(contract.validateMoveToolResult(base), true);
  assert.equal(contract.validateMoveToolResult({ ...base, counts: { ...base.counts, unprocessed: 1 } }), false);
  assert.equal(contract.validateMoveToolResult({ ...base, nextAction: 'delete_class' }), false);
  assert.equal(contract.validateMoveToolResult({ ...base, classNames: ['Private name'] }), false);
  assert.equal(contract.validateMoveToolResult({
    ...base, status: 'page_failed', nextAction: 'retry_page', failurePage: 2
  }), true);
  assert.equal(contract.validateMoveToolResult({
    ...base, status: 'confirmation_required', nextAction: 'ask_legacy_or_cancel',
    reasonCode: 'operation_not_supported', choices: ['continue_legacy', 'cancel']
  }), true);
  assert.equal(contract.validateMoveToolResult({
    ...base, status: 'confirmation_required', nextAction: 'ask_legacy_or_cancel', choices: ['delete_class']
  }), false);
});

test('a summary for 1059 targets remains under the tool output size cap', () => {
  const result = {
    status: 'completed', nextAction: 'preview', workRef: 'wr-small-ref',
    counts: { targets: 1059, move: 1000, unchanged: 50, hold: 9, unprocessed: 0 },
    usage: { calls: 13, elapsedMs: 65000, estimatedUsd: 0.42 }
  };
  assert.equal(contract.validateMoveToolResult(result), true);
  assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') < contract.MAX_MOVE_TOOL_RESULT_BYTES);
});
