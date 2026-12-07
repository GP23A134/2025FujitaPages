export const MOVE_TOOL_CONSTRAINT_KINDS = Object.freeze(['existing_only']);
export const MOVE_TOOL_RESULT_STATUSES = Object.freeze([
  'completed', 'confirmation_required', 'page_failed', 'request_too_large', 'budget_exceeded', 'stale'
]);
export const MOVE_TOOL_NEXT_ACTIONS = Object.freeze([
  'preview', 'answer_question', 'ask_legacy_or_cancel', 'continue_after_confirmation',
  'retry_page', 'continue_legacy', 'refresh_data', 'none'
]);
export const MOVE_TOOL_CONFIRMATION_CHOICES = Object.freeze(['continue_legacy', 'narrow_scope', 'cancel']);
export const MOVE_TOOL_WORK_REF_FINALIZATION = Object.freeze({
  completed: 'consume',
  confirmation_required: 'consume',
  budget_exceeded: 'consume',
  stale: 'invalidate',
  cancelled: 'invalidate'
});
export const MOVE_TOOL_REASON_CODES = Object.freeze([
  'invalid_tool_arguments', 'unsupported_tool_arguments', 'purpose_invalid_or_too_long',
  'unsupported_constraint', 'execution_context_unavailable', 'invalid_work_ref',
  'operation_not_supported', 'scope_requires_legacy_flow', 'budget_limit_reached',
  'request_size_limit_reached', 'page_evaluation_failed', 'data_changed', 'result_incomplete'
]);
export const MAX_MOVE_TOOL_PURPOSE_LENGTH = 240;
export const MAX_MOVE_TOOL_TARGETS = 20;
export const MAX_MOVE_TOOL_RESULT_BYTES = 4096;
export const MAX_MOVE_TOOL_WORK_REF_LENGTH = 128;

const encoder = new TextEncoder();
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

function needsConfirmation(reasonCode, choices = ['continue_legacy', 'cancel']) {
  return Object.freeze({
    status: 'confirmation_required', reasonCode, nextAction: 'ask_legacy_or_cancel',
    choices: Object.freeze(choices)
  });
}

export function validateMoveToolInvocation({ input, executionContext } = {}) {
  if (!isRecord(input)) return needsConfirmation('invalid_tool_arguments');
  const inputKeys = Object.keys(input);
  if (inputKeys.some((key) => !['purpose', 'constraintKind'].includes(key))) {
    return needsConfirmation('unsupported_tool_arguments');
  }
  if (!isNonEmptyString(input.purpose) || Array.from(input.purpose).length > MAX_MOVE_TOOL_PURPOSE_LENGTH) {
    return needsConfirmation('purpose_invalid_or_too_long');
  }
  if (!MOVE_TOOL_CONSTRAINT_KINDS.includes(input.constraintKind)) return needsConfirmation('unsupported_constraint');
  if (!isRecord(executionContext)
    || !isNonEmptyString(executionContext.conversationId)
    || !isNonEmptyString(executionContext.workId)
    || !isNonEmptyString(executionContext.dataFingerprint)
    || !isNonEmptyString(executionContext.workRef)) return needsConfirmation('execution_context_unavailable');
  if (executionContext.workRef.length > MAX_MOVE_TOOL_WORK_REF_LENGTH) return needsConfirmation('invalid_work_ref');
  const { requestedOperations, allowedOperations, targetCount } = executionContext;
  if (!Array.isArray(requestedOperations) || requestedOperations.length !== 1
    || requestedOperations[0] !== 'move_target_class'
    || !Array.isArray(allowedOperations) || allowedOperations.length !== 1
    || allowedOperations[0] !== 'move_target_class') return needsConfirmation('operation_not_supported');
  if (!Number.isSafeInteger(targetCount) || targetCount < 1 || targetCount > MAX_MOVE_TOOL_TARGETS) {
    return needsConfirmation('scope_requires_legacy_flow', ['continue_legacy', 'narrow_scope', 'cancel']);
  }

  // purpose is for audit/display only; authorization is derived from app-owned context.
  return Object.freeze({
    status: 'ready',
    invocation: Object.freeze({
      purpose: input.purpose.trim(),
      constraintKind: 'existing_only',
      executionContext: Object.freeze({
        conversationId: executionContext.conversationId,
        workId: executionContext.workId,
        dataFingerprint: executionContext.dataFingerprint,
        workRef: executionContext.workRef,
        targetCount,
        requestedOperations: Object.freeze(['move_target_class']),
        allowedOperations: Object.freeze(['move_target_class'])
      })
    })
  });
}

export function createMoveToolWorkRefRegistry({
  tabSessionId, createId, now = () => Date.now(), ttlMs = 30 * 60 * 1000, maxRetries = 2
} = {}) {
  if (!isNonEmptyString(tabSessionId) || typeof createId !== 'function'
    || !Number.isSafeInteger(ttlMs) || ttlMs < 1
    || !Number.isSafeInteger(maxRetries) || maxRetries < 0) {
    throw new TypeError('タブ識別子、ID発行関数、有効期限、再試行上限が必要です。');
  }
  const records = new Map();

  function issue({ conversationId, workId, dataFingerprint } = {}) {
    if (![conversationId, workId, dataFingerprint].every(isNonEmptyString)) {
      throw new TypeError('作業参照には会話ID、作業ID、データ指紋が必要です。');
    }
    const id = createId();
    if (!isNonEmptyString(id)) throw new TypeError('作業参照IDを発行できませんでした。');
    const workRef = `wr_${id}`;
    if (workRef.length > MAX_MOVE_TOOL_WORK_REF_LENGTH || records.has(workRef)) {
      throw new Error('作業参照IDが無効または重複しています。');
    }
    records.set(workRef, {
      tabSessionId, conversationId, workId, dataFingerprint, expiresAt: now() + ttlMs,
      inProgress: false, retryCount: 0
    });
    return workRef;
  }

  function begin(workRef, expected = {}) {
    const record = records.get(workRef);
    if (!record) return Object.freeze({ valid: false, reason: 'unknown_or_reused' });
    if (record.expiresAt <= now()) {
      records.delete(workRef);
      return Object.freeze({ valid: false, reason: 'expired' });
    }
    if (record.tabSessionId !== tabSessionId || record.conversationId !== expected.conversationId
      || record.workId !== expected.workId) {
      return Object.freeze({ valid: false, reason: 'scope_mismatch' });
    }
    if (record.dataFingerprint !== expected.dataFingerprint) {
      records.delete(workRef);
      return Object.freeze({ valid: false, reason: 'stale_data' });
    }
    if (record.inProgress) return Object.freeze({ valid: false, reason: 'already_in_progress' });
    record.inProgress = true;
    let finalized = false;
    return Object.freeze({
      valid: true,
      context: Object.freeze({
        conversationId: record.conversationId, workId: record.workId, dataFingerprint: record.dataFingerprint
      }),
      finish(status) {
        if (finalized) return false;
        finalized = true;
        const action = MOVE_TOOL_WORK_REF_FINALIZATION[status] || 'release';
        if (action === 'consume' || action === 'invalidate') {
          records.delete(workRef);
        } else if (record.retryCount < maxRetries) {
          record.retryCount += 1;
          record.inProgress = false;
        } else {
          records.delete(workRef);
        }
        return true;
      }
    });
  }

  function invalidate(workRef) {
    return records.delete(workRef);
  }

  return Object.freeze({ issue, begin, invalidate });
}

export function validateMoveToolResult(result) {
  if (!isRecord(result) || !MOVE_TOOL_RESULT_STATUSES.includes(result.status)
    || !MOVE_TOOL_NEXT_ACTIONS.includes(result.nextAction)) return false;
  const allowedKeys = new Set(['status', 'nextAction', 'workRef', 'counts', 'reasonCode', 'choices', 'failurePage', 'usage']);
  if (Object.keys(result).some((key) => !allowedKeys.has(key))) return false;
  if (result.workRef !== undefined && (!isNonEmptyString(result.workRef)
    || result.workRef.length > MAX_MOVE_TOOL_WORK_REF_LENGTH)) return false;
  if (result.reasonCode !== undefined && !MOVE_TOOL_REASON_CODES.includes(result.reasonCode)) return false;
  if (!isRecord(result.counts)) return false;
  const countKeys = ['targets', 'move', 'unchanged', 'hold', 'unprocessed'];
  if (countKeys.some((key) => !Number.isSafeInteger(result.counts[key]) || result.counts[key] < 0)) return false;
  if (result.counts.targets !== result.counts.move + result.counts.unchanged
    + result.counts.hold + result.counts.unprocessed) return false;
  if (result.status === 'completed' && result.counts.unprocessed !== 0) return false;
  if (result.status === 'page_failed' && (!Number.isSafeInteger(result.failurePage) || result.failurePage < 1)) return false;
  if (result.status === 'confirmation_required' && (!Array.isArray(result.choices)
    || !result.choices.length
    || result.choices.some((choice) => !MOVE_TOOL_CONFIRMATION_CHOICES.includes(choice)))) return false;
  if (result.usage !== undefined && (!isRecord(result.usage)
    || !Number.isSafeInteger(result.usage.calls) || result.usage.calls < 0
    || !Number.isSafeInteger(result.usage.elapsedMs) || result.usage.elapsedMs < 0
    || !Number.isFinite(result.usage.estimatedUsd) || result.usage.estimatedUsd < 0
    || Object.keys(result.usage).some((key) => !['calls', 'elapsedMs', 'estimatedUsd'].includes(key)))) return false;
  return encoder.encode(JSON.stringify(result)).byteLength <= MAX_MOVE_TOOL_RESULT_BYTES;
}
