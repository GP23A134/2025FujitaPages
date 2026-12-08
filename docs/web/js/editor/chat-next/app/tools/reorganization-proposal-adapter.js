function getFingerprint(work, workContext) {
  return workContext?.scopeSnapshot?.fingerprint
    || workContext?.expandedScopeSnapshot?.fingerprint
    || work?.scope?.stateSignature
    || work?.scope?.dataVersion
    || work?.checkpoint?.dataVersion
    || '';
}

function isReorganization(work, input, enabled) {
  return enabled && (work?.structureMode === 'design' || input?.plan?.structureMode === 'design'
    || work?.reorganizationStyle === 'rebuild_subclasses'
    || input?.plan?.reorganizationStyle === 'rebuild_subclasses');
}

function summarize(result, targetCount) {
  const reviews = Array.isArray(result?.targetReviews) ? result.targetReviews : [];
  const counts = {
    targets: targetCount,
    move: reviews.filter((item) => item?.disposition === 'move').length,
    unchanged: reviews.filter((item) => item?.disposition === 'unchanged').length,
    hold: reviews.filter((item) => item?.disposition === 'hold').length
  };
  counts.unprocessed = Math.max(0, targetCount - counts.move - counts.unchanged - counts.hold);
  const status = result?.status === 'stale' ? 'stale'
    : result?.status === 'proposal_review' && counts.unprocessed === 0 ? 'completed'
      : result?.status === 'proposal_review' && result?.partialReorganization ? 'partial'
      : result?.status === 'awaiting_user' || result?.status === 'needs_clarification' ? 'confirmation_required'
        : 'page_failed';
  return Object.freeze({
    tool: 'plan_reorganization', status,
    counts: Object.freeze(counts),
    ...(status === 'page_failed' ? { failurePage: 1 } : {})
  });
}

/** Application-owned wrapper for large structural reorganization work. */
export function createReorganizationProposalAdapter({ buildProposal, enabled = false, onToolSummary = null }) {
  if (typeof buildProposal !== 'function') throw new TypeError('既存の提案作成機能が必要です。');

  async function build(input) {
    const { work, plan, workContext } = input || {};
    if (!isReorganization(work, input, enabled)) return buildProposal(input);
    const requested = work?.requestedOperations || plan?.requestedOperations || [];
    const allowed = work?.effectiveOperations || plan?.effectiveOperations || [];
    const targetCount = workContext?.scopeSnapshot?.editableIds?.length ?? work?.scope?.editableIds?.length;
    const fingerprint = getFingerprint(work, workContext);
    if (!Number.isSafeInteger(targetCount) || targetCount < 1 || !fingerprint
      || !Array.isArray(requested) || requested.length === 0
      || !Array.isArray(allowed) || allowed.length === 0
      || requested.some((operation) => !CHANGE_OPERATIONS.includes(operation))
      || allowed.some((operation) => !CHANGE_OPERATIONS.includes(operation))
      || allowed.some((operation) => !requested.includes(operation))) {
      return {
        status: 'needs_clarification',
        message: '再編の対象範囲、データ状態、または許可された操作を確認できません。最新の対象を選び直してください。'
      };
    }
    if (workContext.scopeIsStale) {
      return { status: 'stale', message: '作業中に対象データが変わりました。最新状態から再編案を作成してください。' };
    }
    if (typeof workContext?.scopeSnapshot?.fingerprint === 'string'
      && workContext.scopeSnapshot.fingerprint !== fingerprint) {
      return { status: 'stale', message: '再編対象のデータ指紋が一致しません。最新状態から再編案を作成してください。' };
    }

    const result = await buildProposal(input);
    const toolSummary = summarize(result, targetCount);
    if (typeof onToolSummary === 'function') onToolSummary(toolSummary);
    if (result?.status === 'proposal_review' && toolSummary.counts.unprocessed > 0 && !result.partialReorganization) {
      return {
        status: 'failed',
        message: '再編対象の一部を判定できなかったため、変更案として確定しませんでした。対象を分けて再実行してください。',
        targetReviews: result.targetReviews || [],
        checkpoint: result.checkpoint,
        metrics: result.metrics,
        toolSummary
      };
    }
    return { ...result, toolSummary };
  }

  return Object.freeze({ build });
}
import { CHANGE_OPERATIONS } from '../../conversation/turn-plan.js?v=20261204-full-prompt-review-v1';

