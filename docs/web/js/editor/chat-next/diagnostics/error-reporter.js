import { CHAT_RELEASE_KEY } from './build-info.js?v=20261207-diagnostics-v2';

const SAFE_ROUTES = Object.freeze({
  'AIチャット 送信': 'send',
  'AIチャット 確認質問': 'follow_up',
  'AIチャット プレビュー': 'preview',
  'AIチャット API接続確認': 'connection_check',
  'AIチャット 初期化': 'startup'
});

function getErrorMessage(error) {
  if (typeof error?.message === 'string' && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return 'チャットでエラーが発生しました。';
}

function sanitizeToolSummary(summary) {
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)
    || !['classify_and_propose_moves', 'plan_reorganization'].includes(summary.tool)
    || !['completed', 'confirmation_required', 'page_failed', 'request_too_large', 'budget_exceeded', 'stale'].includes(summary.status)) return null;
  const safe = { tool: summary.tool, status: summary.status };
  if (summary.counts && typeof summary.counts === 'object' && !Array.isArray(summary.counts)) {
    const keys = ['targets', 'move', 'unchanged', 'hold', 'unprocessed'];
    if (keys.every((key) => Number.isSafeInteger(summary.counts[key]) && summary.counts[key] >= 0)) {
      safe.counts = Object.fromEntries(keys.map((key) => [key, summary.counts[key]]));
    }
  }
  if (Number.isSafeInteger(summary.failurePage) && summary.failurePage > 0) safe.failurePage = summary.failurePage;
  return Object.freeze(safe);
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
    latestDiagnostic = Object.freeze({
      releaseKey,
      toolOrchestrationEnabled: getFeatureFlags()?.toolOrchestration === true,
      route: SAFE_ROUTES[context] || 'other',
      failed: true,
      ...(latestToolSummary ? { toolSummary: latestToolSummary } : {}),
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
