import {
  createMoveToolWorkRefRegistry,
  validateMoveToolInvocation
} from './move-proposal-contract.js?v=20261207-move-proposal-contract-v5';

function getFingerprint(work, workContext) {
  return workContext?.scopeSnapshot?.fingerprint
    || workContext?.expandedScopeSnapshot?.fingerprint
    || work?.scope?.stateSignature
    || work?.scope?.dataVersion
    || work?.checkpoint?.dataVersion
    || '';
}

function isPureMove(work, input, enabled) {
  const plan = input?.plan;
  const requested = plan?.requestedOperations || work?.requestedOperations || [];
  const allowed = plan?.effectiveOperations || work?.effectiveOperations || [];
  const count = input?.workContext?.scopeSnapshot?.editableIds?.length
    ?? work?.scope?.editableIds?.length;
  return enabled
    && work?.structureMode !== 'design'
    && plan?.structureMode !== 'design'
    && requested.length === 1 && requested[0] === 'move_target_class'
    && allowed.length === 1 && allowed[0] === 'move_target_class'
    && Number.isSafeInteger(count) && count > 0
    && Boolean(getFingerprint(work, input?.workContext));
}

function summarize(result, targetCount, workRef) {
  if (result?.status === 'proposal_review') {
    const reviews = Array.isArray(result.targetReviews) ? result.targetReviews : [];
    const move = reviews.filter((item) => item?.disposition === 'move').length;
    const unchanged = reviews.filter((item) => item?.disposition === 'unchanged').length;
    const hold = reviews.filter((item) => item?.disposition === 'hold').length;
    const unprocessed = Math.max(0, targetCount - move - unchanged - hold);
    return Object.freeze({
      tool: 'classify_and_propose_moves', status: unprocessed === 0 ? 'completed' : 'page_failed',
      workRef, counts: Object.freeze({ targets: targetCount, move, unchanged, hold, unprocessed }),
      ...(unprocessed ? { failurePage: 1 } : {})
    });
  }
  const status = result?.status === 'stale' ? 'stale'
    : result?.status === 'failed' ? 'page_failed'
      : result?.status === 'awaiting_user' ? 'confirmation_required' : 'page_failed';
  return Object.freeze({
    tool: 'classify_and_propose_moves', status, workRef,
    counts: Object.freeze({ targets: targetCount, move: 0, unchanged: 0, hold: 0, unprocessed: targetCount }),
    ...(status === 'confirmation_required' ? { nextAction: 'answer_question' } : { failurePage: 1 })
  });
}

/**
 * Application-owned adapter around the existing move engine. It does not expose
 * work scope or permissions as model arguments; those come from the saved work.
 */
export function createMoveProposalAdapter({ buildProposal, enabled = false, tabSessionId, createId, now, onToolSummary = null }) {
  if (typeof buildProposal !== 'function') throw new TypeError('既存の提案作成機能が必要です。');
  const registry = createMoveToolWorkRefRegistry({ tabSessionId, createId, ...(now ? { now } : {}) });
  const workRefs = new Map();
  const retriesByWork = new Map();
  const maxRetries = 2;

function retryPrompt(workRef, targetCount, retriesRemaining) {
    const summary = Object.freeze({
      tool: 'classify_and_propose_moves', status: 'confirmation_required', workRef,
      counts: Object.freeze({ targets: targetCount, move: 0, unchanged: 0, hold: 0, unprocessed: targetCount })
    });
    if (typeof onToolSummary === 'function') onToolSummary(summary);
    return {
      status: 'awaiting_user', toolSummary: summary,
      message: '処理に失敗しました。保存済みのチェックポイントから再試行できます。',
      pendingInteraction: {
        id: 'move-tool-retry',
        question: `処理に失敗しました。同じ作業をあと${retriesRemaining}回まで再試行できます。続けますか？`,
        options: ['同じ作業を再試行', 'キャンセル']
      }
    };
  }

  function cancel(workId) {
    const workRef = workRefs.get(workId);
    if (!workRef) return false;
    registry.invalidate(workRef);
    workRefs.delete(workId);
    retriesByWork.delete(workId);
    return true;
  }

  async function build(input) {
    const { work, workContext } = input || {};
    if (!isPureMove(work, input, enabled)) return buildProposal(input);

    const targetCount = workContext?.scopeSnapshot?.editableIds?.length ?? work?.scope?.editableIds?.length;
    const choseLegacy = typeof input?.message === 'string' && input.message.includes('従来経路で続行');
    if (targetCount > 20 && !choseLegacy) {
      const pendingInteraction = {
        id: 'move-tool-scope-limit',
        question: '対象が20件を超えています。従来経路で続行するか、いったん終了して対象を選び直してください。',
        options: ['従来経路で続行', 'キャンセルして範囲を選び直す']
      };
      return { status: 'awaiting_user', pendingInteraction, message: pendingInteraction.question };
    }
    if (targetCount > 20) return buildProposal(input);

    const fingerprint = getFingerprint(work, workContext);
    const retrying = work?.pendingInteraction?.id === 'move-tool-retry';
    let workRef = workRefs.get(work.id);
    if (!workRef && retrying) {
      return { status: 'stale', message: '再試行に必要な作業情報が失われました。最新状態で新しく依頼してください。' };
    }
    if (!workRef) {
      workRef = registry.issue({ conversationId: work.conversationId, workId: work.id, dataFingerprint: fingerprint });
      workRefs.set(work.id, workRef);
    }
    if (retrying) retriesByWork.set(work.id, (retriesByWork.get(work.id) || 0) + 1);
    const validation = validateMoveToolInvocation({
      input: { purpose: String(work.objective || work.policy || '既存分類先への移動案'), constraintKind: 'existing_only' },
      executionContext: {
        conversationId: work.conversationId, workId: work.id,
        dataFingerprint: fingerprint, workRef,
        requestedOperations: work.requestedOperations,
        allowedOperations: work.effectiveOperations,
        targetCount: workContext?.scopeSnapshot?.editableIds?.length ?? work.scope?.editableIds?.length
      }
    });
    if (validation.status !== 'ready') {
      cancel(work.id);
      return { status: 'needs_clarification', message: '移動ツールの入力条件を確認できませんでした。対象と許可を確認して再依頼してください。' };
    }

    const lease = registry.begin(workRef, {
      conversationId: work.conversationId, workId: work.id, dataFingerprint: fingerprint
    });
    if (!lease.valid) {
      if (lease.reason === 'stale_data') {
        workRefs.delete(work.id);
        retriesByWork.delete(work.id);
        return { status: 'stale', message: 'データが変更されたため、この作業参照を無効にしました。最新状態で再依頼してください。' };
      }
      if (lease.reason === 'already_in_progress') {
        return { status: 'awaiting_user', message: 'この作業はすでに処理中です。完了後に状態を確認してください。' };
      }
      workRefs.delete(work.id);
      retriesByWork.delete(work.id);
      return { status: 'stale', message: '作業参照が期限切れ、使用済み、または再試行上限に達しました。新しく依頼してください。' };
    }
    try {
      const result = await buildProposal(input);
      if (result?.status === 'failed') {
        const retriesUsed = retriesByWork.get(work.id) || 0;
        lease.finish('page_failed');
        if (retriesUsed < maxRetries) {
          return { ...result, ...retryPrompt(workRef, targetCount, maxRetries - retriesUsed) };
        }
        cancel(work.id);
        if (typeof onToolSummary === 'function') onToolSummary({
          tool: 'classify_and_propose_moves', status: 'page_failed',
          counts: { targets: targetCount, move: 0, unchanged: 0, hold: 0, unprocessed: targetCount }, failurePage: 1
        });
        return { ...result, message: '再試行上限に達しました。対象を確認して新しく依頼してください。' };
      }
      lease.finish(result?.status === 'stale' ? 'stale'
        : result?.status === 'proposal_review' ? 'completed'
          : result?.status === 'awaiting_user' ? 'confirmation_required' : 'page_failed');
      const toolSummary = summarize(result, validation.invocation.executionContext.targetCount, workRef);
      if (typeof onToolSummary === 'function') onToolSummary(toolSummary);
      if (['stale', 'proposal_review', 'completed', 'awaiting_user'].includes(result?.status)) cancel(work.id);
      return { ...result, toolSummary };
    } catch (error) {
      if (error?.name === 'AbortError') {
        cancel(work.id);
        try { error.moveToolCancelled = true; } catch { /* The coordinator can still fail closed. */ }
      }
      else {
        const errorCode = String(error?.code || '').toLowerCase();
        const requestTooLarge = ['request_too_large', 'context_length_exceeded', 'input_too_long'].includes(errorCode);
        const failureStatus = requestTooLarge ? 'request_too_large' : 'page_failed';
        lease.finish(failureStatus);
        const retriesUsed = retriesByWork.get(work.id) || 0;
        const retryable = error?.retryable === true
          || (!Number.isFinite(error?.status) && error?.name === 'TypeError');
        if (failureStatus === 'page_failed' && retryable && retriesUsed < maxRetries) {
          return retryPrompt(workRef, targetCount, maxRetries - retriesUsed);
        }
        if (failureStatus === 'page_failed' && retriesUsed >= maxRetries) {
          cancel(work.id);
          if (typeof onToolSummary === 'function') onToolSummary({
            tool: 'classify_and_propose_moves', status: 'page_failed',
            counts: { targets: targetCount, move: 0, unchanged: 0, hold: 0, unprocessed: targetCount }, failurePage: 1
          });
          return { status: 'failed', message: '再試行上限に達しました。対象を確認して新しく依頼してください。' };
        }
        cancel(work.id);
        if (typeof onToolSummary === 'function') onToolSummary({
          tool: 'classify_and_propose_moves', status: failureStatus,
          counts: { targets: targetCount, move: 0, unchanged: 0, hold: 0, unprocessed: targetCount }, failurePage: 1
        });
      }
      throw error;
    }
  }

  return Object.freeze({ build, cancel });
}
