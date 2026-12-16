import { CHAT_RELEASE_KEY } from './build-info.js?v=20261216-kge-version-v23';

const SAFE_ROUTES = Object.freeze({
  'AIチャット 送信': 'send',
  'AIチャット 確認質問': 'follow_up',
  'AIチャット プレビュー': 'preview',
  'AIチャット API接続確認': 'connection_check',
  'AIチャット 初期化': 'startup'
});
const SAFE_TOOL_NAMES = Object.freeze(['search_classes_by_name', 'prepare_class_changes']);

function getErrorMessage(error) {
  if (typeof error?.message === 'string' && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return 'チャットでエラーが発生しました。';
}

function sanitizeToolSummary(summary) {
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)
    || !['classify_and_propose_moves', 'plan_reorganization', 'tool_orchestrator'].includes(summary.tool)
    || !['completed', 'partial', 'confirmation_required', 'page_failed', 'request_too_large', 'budget_exceeded', 'stale'].includes(summary.status)) return null;
  const safe = { tool: summary.tool, status: summary.status };
  if (summary.tool === 'tool_orchestrator' && Array.isArray(summary.calls)) {
    safe.calls = summary.calls.slice(0, SAFE_TOOL_NAMES.length).flatMap((item) =>
      SAFE_TOOL_NAMES.includes(item?.name) && Number.isSafeInteger(item.count) && item.count >= 0
        ? [{ name: item.name, count: item.count }] : []);
  }
  if (summary.counts && typeof summary.counts === 'object' && !Array.isArray(summary.counts)) {
    const keys = ['targets', 'move', 'unchanged', 'hold', 'unprocessed'];
    if (keys.every((key) => Number.isSafeInteger(summary.counts[key]) && summary.counts[key] >= 0)) {
      safe.counts = Object.fromEntries(keys.map((key) => [key, summary.counts[key]]));
    }
  }
  if (Number.isSafeInteger(summary.failurePage) && summary.failurePage > 0) safe.failurePage = summary.failurePage;
  return Object.freeze(safe);
}

function sanitizeFailureContext(context) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return null;
  if (context.failureKind === 'add_parent_not_allowed'
    && context.operationType === 'addClass'
    && ['existing', 'new_in_same_proposal', 'new_or_unresolved'].includes(context.destinationKind)
    && ['top', 'middle', 'class', 'unknown'].includes(context.destinationClassType)
    && context.destinationAllowed === false
    && typeof context.parentOperationInProposal === 'boolean') {
    return Object.freeze({
      failureKind: context.failureKind,
      operationType: context.operationType,
      destinationKind: context.destinationKind,
      destinationClassType: context.destinationClassType,
      destinationAllowed: false,
      parentOperationInProposal: context.parentOperationInProposal
    });
  }
  if (context.failureKind === 'invalid_move_source_or_destination'
    && typeof context.sourceExists === 'boolean'
    && ['top', 'middle', 'class', 'unknown'].includes(context.sourceType)
    && typeof context.destinationExists === 'boolean'
    && ['top', 'middle', 'class', 'unknown'].includes(context.destinationType)
    && typeof context.sameClass === 'boolean') {
    return Object.freeze({
      failureKind: context.failureKind,
      sourceExists: context.sourceExists,
      sourceType: context.sourceType,
      destinationExists: context.destinationExists,
      destinationType: context.destinationType,
      sameClass: context.sameClass
    });
  }
  return null;
}

function summarizeFailure(error, context) {
  const message = getErrorMessage(error);
  const previewKinds = [
    [/クラスの移動先または対象が不正/u, 'invalid_move_source_or_destination'],
    [/新しい中間クラスには上位または中間クラスの親が必要/u, 'invalid_middle_parent'],
    [/再開に必要な新設クラスのIDを確認できません/u, 'resumed_class_id_unresolved'],
    [/選択中または共有許可済みのクラスだけを移動先/u, 'destination_out_of_scope'],
    [/新設クラスの親にあたる提案を特定できません/u, 'parent_proposal_missing'],
    [/新設クラスの親クラスが変更案内で解決できません/u, 'new_class_parent_unresolved']
  ];
  const matched = previewKinds.find(([pattern]) => pattern.test(message));
  const kind = context === 'AIチャット プレビュー' ? (matched?.[1] || 'preview_error') : 'other_error';
  const safeName = ['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'DOMException']
    .includes(error?.name) ? error.name : 'Error';
  const safeCode = typeof error?.code === 'string'
    && /^[A-Z][A-Z0-9_]{0,79}$/.test(error.code) ? error.code : null;
  return Object.freeze({ kind, errorType: safeName, ...(safeCode ? { errorCode: safeCode } : {}) });
}

export function createErrorReporter({
  notice,
  messageElement,
  closeButton,
  copyButton,
  releaseKey = CHAT_RELEASE_KEY,
  getFeatureFlags = () => ({}),
  clipboard = globalThis.navigator?.clipboard,
  consoleImpl = console
}) {
  let latestDiagnostic = null;
  let latestToolSummary = null;

  function setToolSummary(summary) {
    latestToolSummary = sanitizeToolSummary(summary);
  }

  function clear() {
    if (!notice || !messageElement) return;
    notice.hidden = true;
    messageElement.textContent = '';
  }

  function report(error, context = 'AIチャット') {
    if (error?.name === 'AbortError') return false;
    const message = getErrorMessage(error);
    const failureContext = sanitizeFailureContext(error?.diagnosticContext);
    latestDiagnostic = Object.freeze({
      releaseKey,
      toolOrchestrationEnabled: getFeatureFlags()?.toolOrchestration === true,
      toolAdapterStage: ['off', 'small_moves', 'reorganization'].includes(getFeatureFlags()?.toolAdapterStage)
        ? getFeatureFlags().toolAdapterStage : 'off',
      route: SAFE_ROUTES[context] || 'other',
      failed: true,
      ...(context === 'AIチャット プレビュー' ? { failure: summarizeFailure(error, context) } : {}),
      ...(latestToolSummary ? { toolSummary: latestToolSummary } : {}),
      ...(failureContext ? { failureContext } : {}),
      occurredAt: new Date().toISOString()
    });
    consoleImpl.error(`[${context}] ${message}`, error);
    if (notice && messageElement) {
      messageElement.textContent = message;
      notice.hidden = false;
    }
    return true;
  }

  async function copyDiagnostics() {
    if (!latestDiagnostic || typeof clipboard?.writeText !== 'function') return false;
    await clipboard.writeText(JSON.stringify(latestDiagnostic, null, 2));
    return true;
  }

  closeButton?.addEventListener('click', clear);
  copyButton?.addEventListener('click', () => {
    void copyDiagnostics().then((copied) => {
      if (copied && messageElement) messageElement.textContent = '診断情報をコピーしました。';
      else if (messageElement) messageElement.textContent = '診断情報をコピーできません。ブラウザーのクリップボード権限を確認してください。';
    }).catch((error) => consoleImpl.warn('[AIチャット] 診断情報をコピーできませんでした。', error));
  });
  return Object.freeze({ report, clear, copyDiagnostics, getLatestDiagnostic: () => latestDiagnostic, setToolSummary });
}
