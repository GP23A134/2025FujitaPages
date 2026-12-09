const ALLOWED_PHASES = new Set([
  'ai_request', 'ai_response', 'ai_client_request', 'ai_client_request_failed', 'page_processing', 'page_processing_failed', 'page_checkpoint_save',
  'repository_save', 'checkpoint_build', 'post_batch_assembly', 'proposal_render_after_frame'
]);
const NUMERIC_FIELDS = new Set([
  'conversationNumber', 'elapsedMs', 'heapBeforeBytes', 'heapAfterBytes', 'heapDeltaBytes', 'pageNumber', 'requestNumber',
  'targetCount', 'apiCalls', 'aiRequestElapsedMs', 'nonAiElapsedMs', 'completedPages', 'totalPages',
  'completedTargets', 'remainingTargets', 'checkpointBuildMs', 'heapUsedBytes', 'heapLimitBytes',
  'proposalCount', 'revisionCount', 'readAndNormalizeMs', 'writeNormalizeMs', 'jsonStringifyMs',
  'indexedDbWriteMs', 'jsonCharacters', 'recordCount', 'writeAttempts', 'inputTokens', 'outputTokens',
  'totalTokens', 'retries', 'requestBytes', 'largestRequestBytes', 'moveCount', 'holdCount',
  'unchangedCount', 'unprocessedCount', 'addClassOperationCount', 'moveOperationCount', 'renderedNodeCount',
  'evaluationPass', 'explicitHoldCount', 'proposalOperationCount', 'pageProposalCount',
  'pageBaseFingerprintCount', 'pageBaseFingerprintCharacters', 'pageBaseFingerprintUniqueCount',
  'pageBaseFingerprintUniqueCharacters', 'pageBaseFingerprintLargestCharacters', 'reviewProposalCount',
  'reviewBaseFingerprintCount', 'reviewBaseFingerprintCharacters', 'reviewBaseFingerprintUniqueCount',
  'reviewBaseFingerprintUniqueCharacters', 'reviewBaseFingerprintLargestCharacters',
  'pagedSourceFingerprintCharacters', 'structureSourceFingerprintCharacters'
]);

function numericRecord(input) {
  const output = { phase: ALLOWED_PHASES.has(input?.phase) ? input.phase : 'unknown' };
  for (const key of NUMERIC_FIELDS) {
    const value = input?.[key];
    output[key] = Number.isFinite(value) ? Math.round(value) : null;
  }
  return output;
}

export function installReorganizationPerformanceDiagnostics() {
  const headerActions = document.querySelector('.page-header-actions');
  if (!headerActions) return () => {};
  const style = document.createElement('style');
  style.textContent = `
    .reorganization-performance-dialog { width: min(96rem, calc(100vw - 2rem)); max-width: none; max-height: min(90dvh, 60rem); overflow: hidden; padding: 1rem; border: 1px solid #cbd5e1; border-radius: 14px; color: #172033; background: #f5f7fa; box-shadow: 0 20px 60px rgba(15,23,42,.28); font: 13px/1.45 system-ui, sans-serif; }
    .reorganization-performance-dialog::backdrop { background: rgba(15,23,42,.48); }
    .reorganization-performance-dialog header { display: flex; align-items: center; gap: 10px; padding: 4px 0 12px; border-bottom: 1px solid #d5dce5; }
    .reorganization-performance-dialog header h2 { margin: 0 auto 0 0; font-size: 18px; }
    .reorganization-performance-dialog select { padding: 7px 10px; }
    .reorganization-performance-dialog button { padding: 7px 12px; }
    .reorganization-performance-dialog .description { margin: 0; padding: 10px 0; color: #46556a; }
    .reorganization-performance-dialog .table-wrap { max-height: 65dvh; overflow: auto; }
    .reorganization-performance-dialog table { width: 100%; border-collapse: collapse; background: #fff; font-variant-numeric: tabular-nums; }
    .reorganization-performance-dialog th, .reorganization-performance-dialog td { padding: 8px 10px; border: 1px solid #d5dce5; text-align: right; white-space: nowrap; }
    .reorganization-performance-dialog th { position: sticky; top: 0; background: #eaf0f6; }
    .reorganization-performance-dialog th:nth-child(2), .reorganization-performance-dialog td:nth-child(2) { text-align: left; }
    .reorganization-performance-dialog .empty { padding: 28px; color: #65748a; text-align: center; }
    .reorganization-performance-dialog [hidden] { display: none !important; }
  `;
  document.head.append(style);

  const openButton = document.createElement('button');
  openButton.type = 'button';
  openButton.className = 'page-link-button';
  openButton.textContent = 'AI計測';
  openButton.setAttribute('aria-haspopup', 'dialog');
  headerActions.insertBefore(openButton, document.getElementById('browse-link'));

  const screen = document.createElement('dialog');
  screen.className = 'reorganization-performance-dialog';
  screen.setAttribute('aria-labelledby', 'reorganization-performance-title');
  const header = document.createElement('header');
  const title = document.createElement('h2');
  title.id = 'reorganization-performance-title';
  title.textContent = 'AI処理の性能計測';
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.textContent = '閉じる';
  const copyButton = document.createElement('button');
  copyButton.type = 'button';
  copyButton.textContent = '表示分をJSONコピー';
  const clearButton = document.createElement('button');
  clearButton.type = 'button';
  clearButton.textContent = '消去';
  const conversationFilter = document.createElement('select');
  conversationFilter.setAttribute('aria-label', '会話ごとに計測結果を絞り込む');
  const allConversations = document.createElement('option');
  allConversations.value = 'all';
  allConversations.textContent = '全会話';
  conversationFilter.append(allConversations);
  header.append(title, conversationFilter, copyButton, clearButton, closeButton);
  const description = document.createElement('p');
  description.className = 'description';
  description.textContent = 'AIを使う全処理のAPI呼び出しと、再編の工程別時間・ヒープ値を記録します。入力文やAIの返答本文は記録しません。ヒープが取得できない場合は「—」で表示します。';
  const tableWrap = document.createElement('div');
  tableWrap.className = 'table-wrap';
  const table = document.createElement('table');
  const head = document.createElement('thead');
  const headerRow = document.createElement('tr');
  for (const label of ['#', '会話', '工程', 'ページ', '要求#', '評価回', '対象件数', 'API回数', '入力token', '出力token', '合計token', '再試行', '要求byte', '最大要求byte', '追加クラス', '移動操作', '移動判定', '維持', '保留', '明示保留', '未処理', '提案件数', '描画node', '完了ページ', '総ページ', '時間(ms)', 'AI待ち(ms)', '処理(ms)', '読込(ms)', '正規化(ms)', 'JSON化(ms)', 'DB書込(ms)', 'JSON文字数', '記録数', '書込回数', 'ページ提案数', 'ページ指紋数', 'ページ指紋文字数', 'ページ指紋種類数', 'ページ指紋重複除外文字数', '最大ページ指紋文字数', '確認提案数', '確認指紋数', '確認指紋文字数', '確認指紋種類数', '確認指紋重複除外文字数', '最大確認指紋文字数', 'ページ元指紋文字数', '構造元指紋文字数', 'ヒープ差(B)', '処理前(B)', '処理後(B)', 'ヒープ上限(B)']) {
    const cell = document.createElement('th');
    cell.textContent = label;
    headerRow.append(cell);
  }
  head.append(headerRow);
  const body = document.createElement('tbody');
  table.append(head, body);
  tableWrap.append(table);
  const empty = document.createElement('p');
  empty.className = 'empty';
  empty.textContent = '計測待ちです。再編を実行すると結果が表示されます。';
  screen.append(header, description, empty, tableWrap);
  document.body.append(screen);

  const records = [];
  const conversationNumbers = new Map();
  const conversationKeysByNumber = new Map();
  let nextConversationNumber = 1;
  const conversationNumberFor = (key) => {
    if (key === null || key === undefined || key === '') return null;
    const normalizedKey = String(key);
    if (!conversationNumbers.has(normalizedKey)) {
      conversationNumbers.set(normalizedKey, nextConversationNumber++);
      const option = document.createElement('option');
      option.value = String(conversationNumbers.get(normalizedKey));
      option.textContent = `会話 ${option.value}`;
      conversationFilter.append(option);
      conversationKeysByNumber.set(Number(option.value), normalizedKey);
    }
    return conversationNumbers.get(normalizedKey);
  };
  const format = (value) => Number.isFinite(value) ? String(Math.round(value)) : '—';
  const appendRecord = (record, index) => {
    const row = document.createElement('tr');
    const heapValue = record.heapUsedBytes;
    const values = [index + 1, record.conversationNumber, record.phase, record.pageNumber, record.requestNumber, record.evaluationPass,
      record.targetCount, record.apiCalls, record.inputTokens, record.outputTokens, record.totalTokens, record.retries,
      record.requestBytes, record.largestRequestBytes, record.addClassOperationCount, record.moveOperationCount, record.moveCount,
      record.unchangedCount, record.holdCount, record.explicitHoldCount, record.unprocessedCount,
      record.proposalCount ?? record.proposalOperationCount, record.renderedNodeCount,
      record.completedPages, record.totalPages, record.elapsedMs ?? record.checkpointBuildMs,
      record.aiRequestElapsedMs, record.nonAiElapsedMs, record.readAndNormalizeMs, record.writeNormalizeMs,
      record.jsonStringifyMs, record.indexedDbWriteMs, record.jsonCharacters, record.recordCount, record.writeAttempts,
      record.pageProposalCount, record.pageBaseFingerprintCount, record.pageBaseFingerprintCharacters,
      record.pageBaseFingerprintUniqueCount, record.pageBaseFingerprintUniqueCharacters,
      record.pageBaseFingerprintLargestCharacters, record.reviewProposalCount, record.reviewBaseFingerprintCount,
      record.reviewBaseFingerprintCharacters, record.reviewBaseFingerprintUniqueCount,
      record.reviewBaseFingerprintUniqueCharacters, record.reviewBaseFingerprintLargestCharacters,
      record.pagedSourceFingerprintCharacters, record.structureSourceFingerprintCharacters,
      record.heapDeltaBytes,
      record.heapBeforeBytes ?? heapValue, record.heapAfterBytes ?? heapValue, record.heapLimitBytes];
    values.forEach((value, columnIndex) => {
      const cell = document.createElement('td');
      cell.textContent = columnIndex === 2 ? String(value) : format(value);
      row.append(cell);
    });
    body.append(row);
  };
  const renderRows = () => {
    const filter = conversationFilter.value;
    body.replaceChildren();
    const visible = records.filter((record) => filter === 'all' || String(record.conversationNumber) === filter);
    visible.forEach(appendRecord);
    empty.hidden = visible.length > 0;
    if (!visible.length) empty.textContent = records.length ? 'この会話の計測結果はありません。' : '計測待ちです。再編を実行すると結果が表示されます。';
  };
  let renderScheduled = false;
  const scheduleRenderRows = () => {
    if (renderScheduled) return;
    renderScheduled = true;
    globalThis.requestAnimationFrame?.(() => {
      renderScheduled = false;
      renderRows();
    });
    if (typeof globalThis.requestAnimationFrame !== 'function') {
      globalThis.setTimeout(() => {
        renderScheduled = false;
        renderRows();
      }, 0);
    }
  };
  const diagnostics = {
    currentConversationKey: null,
    setConversationKey(key) { this.currentConversationKey = key ?? null; },
    getConversationKey() { return this.currentConversationKey; },
    record(input) {
      const { conversationKey, ...safeValues } = input || {};
      const record = { ...numericRecord(safeValues), conversationNumber: conversationNumberFor(conversationKey) };
      records.push(record);
      if (records.length > 300) {
        const removed = records.shift();
        if (removed.conversationNumber !== null
          && !records.some((item) => item.conversationNumber === removed.conversationNumber)) {
          const key = conversationKeysByNumber.get(removed.conversationNumber);
          if (key !== undefined) conversationNumbers.delete(key);
          conversationKeysByNumber.delete(removed.conversationNumber);
          conversationFilter.querySelector(`option[value="${removed.conversationNumber}"]`)?.remove();
          if (conversationFilter.value === String(removed.conversationNumber)) conversationFilter.value = 'all';
        }
      }
      if (screen.open) scheduleRenderRows();
    }
  };
  globalThis.__chatNextReorganizationPerformanceDiagnostics = diagnostics;
  conversationFilter.addEventListener('change', renderRows);
  openButton.addEventListener('click', () => {
    renderRows();
    screen.showModal();
  });
  closeButton.addEventListener('click', () => screen.close());
  screen.addEventListener('click', (event) => {
    if (event.target === screen) screen.close();
  });
  copyButton.addEventListener('click', async () => {
    const filter = conversationFilter.value;
    const visible = records.filter((record) => filter === 'all' || String(record.conversationNumber) === filter);
    try {
      await navigator.clipboard.writeText(JSON.stringify(visible, null, 2));
      description.textContent = `${visible.length}件の計測結果をコピーしました。`;
    }
    catch { description.textContent = 'クリップボードへコピーできませんでした。'; }
  });
  clearButton.addEventListener('click', () => {
    records.length = 0;
    conversationNumbers.clear();
    conversationKeysByNumber.clear();
    nextConversationNumber = 1;
    conversationFilter.replaceChildren(allConversations);
    renderRows();
  });
  return () => {
    if (globalThis.__chatNextReorganizationPerformanceDiagnostics === diagnostics) {
      delete globalThis.__chatNextReorganizationPerformanceDiagnostics;
    }
    openButton.remove();
    screen.remove();
    style.remove();
  };
}
