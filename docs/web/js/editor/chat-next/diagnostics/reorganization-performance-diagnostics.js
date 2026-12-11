const DIAGNOSTICS_SLOT = '__chatNextReorganizationPerformanceDiagnostics';
const ALLOWED_PHASES = new Set([
  'ai_request', 'ai_response', 'ai_client_request', 'ai_client_request_failed', 'page_processing', 'page_processing_failed', 'page_processing_terminal', 'page_checkpoint_save',
  'repository_save', 'checkpoint_build', 'post_batch_assembly', 'proposal_render_after_frame', 'reorganization_flow'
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
const PHASE_LABELS = {
  ai_request: 'AI要求', ai_response: 'AI応答の処理',
  ai_client_request: 'API通信', ai_client_request_failed: 'API通信失敗', reorganization_flow: '再編フロー遷移',
  page_processing: 'ページ処理完了', page_processing_failed: 'ページ処理失敗',
  page_processing_terminal: 'ページ処理の終了状態',
  page_checkpoint_save: 'ページ保存', repository_save: '作業保存', checkpoint_build: 'チェックポイント作成',
  post_batch_assembly: '提案の統合', proposal_render_after_frame: 'プレビュー描画'
};
const TASK_LABELS = new Set([
  '初回判定', '保留再判定', '新設移動再判定', '構造見直し', '統合エラー修復', '再判定', 'ページ判定',
  '中間クラス構造案作成', '変更案作成', '相談への回答', '再編理由の作成', '変更結果の要約',
  '依頼内容の整理', '依頼の振り分け', 'API接続確認'
]);
const RESULT_STATUSES = new Set(['awaiting_user', 'needs_clarification', 'scope_blocked', 'failed', 'stale', 'unsupported', 'interrupted', 'completed', 'proposal_review']);
const FLOW_STAGES = new Set([
  'structure_approval_received', 'structure_revision_requested', 'structure_reuse_decided',
  'structure_generation_started', 'structure_awaiting_approval', 'structure_deferred_to_preview',
  'move_judgment_started'
]);
const FLOW_OUTCOMES = new Set(['reused', 'regenerated', 'blocked', 'applied', 'skipped']);
const FLOW_STAGE_LABELS = {
  structure_approval_received: '構造案の承認を受信',
  structure_revision_requested: '構造案の修正依頼を受信',
  structure_reuse_decided: '保存済み構造案を確認',
  structure_generation_started: '中間クラスの構造案を作成',
  structure_awaiting_approval: '構造案の確認待ち',
  structure_deferred_to_preview: '構造変更を最終プレビューまで保留',
  move_judgment_started: '対象クラスの移動先を判定'
};
const FLOW_OUTCOME_LABELS = { reused: '再利用', regenerated: '再作成', blocked: '停止', applied: '適用', skipped: '適用不要' };

function numericRecord(input) {
  const output = { phase: ALLOWED_PHASES.has(input?.phase) ? input.phase : 'unknown' };
  for (const key of NUMERIC_FIELDS) {
    const value = input?.[key];
    output[key] = Number.isFinite(value) ? Math.round(value) : null;
  }
  output.taskLabel = TASK_LABELS.has(input?.taskLabel) ? input.taskLabel : null;
  output.resultStatus = RESULT_STATUSES.has(input?.resultStatus) ? input.resultStatus : null;
  output.flowStage = FLOW_STAGES.has(input?.flowStage) ? input.flowStage : null;
  output.flowOutcome = FLOW_OUTCOMES.has(input?.flowOutcome) ? input.flowOutcome : null;
  return output;
}

export function installReorganizationPerformanceDiagnostics() {
  const headerActions = document.querySelector('.page-header-actions');
  if (!headerActions) return () => {};
  const style = document.createElement('style');
  style.textContent = `
    .reorganization-performance-dialog { width: min(96rem, calc(100vw - 2rem)); max-width: none; max-height: min(90dvh, 64rem); overflow: hidden; padding: 1rem; border: 1px solid #cbd5e1; border-radius: 14px; color: #172033; background: #f5f7fa; box-shadow: 0 20px 60px rgba(15,23,42,.28); font: 13px/1.45 system-ui, sans-serif; }
    .reorganization-performance-dialog::backdrop { background: rgba(15,23,42,.48); }
    .reorganization-performance-dialog header { display: flex; align-items: center; gap: 10px; padding: 4px 0 12px; border-bottom: 1px solid #d5dce5; }
    .reorganization-performance-dialog header h2 { margin: 0 auto 0 0; font-size: 18px; }
    .reorganization-performance-dialog select, .reorganization-performance-dialog button { padding: 7px 10px; }
    .reorganization-performance-dialog .description { margin: 0; padding: 10px 0; color: #46556a; }
    .reorganization-performance-dialog .summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap: 10px; margin: 8px 0 14px; }
    .reorganization-performance-dialog .metric { padding: 10px 12px; border: 1px solid #d5dce5; border-radius: 9px; background: #fff; }
    .reorganization-performance-dialog .metric span { display:block; color:#65748a; font-size:12px; }
    .reorganization-performance-dialog .metric strong { display:block; margin-top:3px; font-size:clamp(13px, 1.3vw, 19px); font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
    .reorganization-performance-dialog .table-wrap { max-height: 59dvh; overflow: auto; margin: 8px 0 14px; }
    .reorganization-performance-dialog table { width: 100%; border-collapse: collapse; background: #fff; font-variant-numeric: tabular-nums; }
    .reorganization-performance-dialog th, .reorganization-performance-dialog td { padding: 7px 9px; border: 1px solid #d5dce5; text-align: right; white-space: nowrap; }
    .reorganization-performance-dialog th { position: sticky; top: 0; background: #eaf0f6; }
    .reorganization-performance-dialog th:first-child, .reorganization-performance-dialog td:first-child,
    .reorganization-performance-dialog th:nth-child(2), .reorganization-performance-dialog td:nth-child(2) { text-align: left; }
    .reorganization-performance-dialog .section-title { margin: 12px 0 4px; font-size: 15px; }
    .reorganization-performance-dialog .chart-wrap { margin: 8px 0 14px; padding: 10px; border: 1px solid #d5dce5; border-radius: 8px; background: #fff; }
    .reorganization-performance-dialog .timeline-chart { display: block; width: 100%; min-height: 220px; }
    .reorganization-performance-dialog .chart-legend { display: flex; flex-wrap: wrap; gap: 14px; padding: 4px 10px; color: #46556a; }
    .reorganization-performance-dialog .chart-legend span { display: inline-flex; align-items: center; gap: 6px; }
    .reorganization-performance-dialog .chart-legend i { width: 16px; height: 3px; border-radius: 2px; }
    .reorganization-performance-dialog .event-log { max-height: 66dvh; overflow: auto; margin: 8px 0 0; padding: 8px 12px; border: 1px solid #d5dce5; border-radius: 8px; background: #fff; list-style: none; }
    .reorganization-performance-dialog .event-log li { padding: 7px 4px; border-bottom: 1px solid #edf0f4; font: 12px/1.5 ui-monospace, Consolas, monospace; overflow-wrap: anywhere; }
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
  title.textContent = '再編処理のタスク状況';
  const conversationFilter = document.createElement('select');
  conversationFilter.setAttribute('aria-label', '会話ごとに計測結果を絞り込む');
  const allConversations = document.createElement('option');
  allConversations.value = 'all';
  allConversations.textContent = '全会話';
  conversationFilter.append(allConversations);
  const viewFilter = document.createElement('select');
  viewFilter.setAttribute('aria-label', '計測表示');
  for (const [value, label] of [['table', '表'], ['log', 'ログ']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    viewFilter.append(option);
  }
  const copyButton = document.createElement('button');
  copyButton.type = 'button';
  copyButton.textContent = '表示分をJSONコピー';
  const clearButton = document.createElement('button');
  clearButton.type = 'button';
  clearButton.textContent = '消去';
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.textContent = '閉じる';
  header.append(title, conversationFilter, viewFilter, copyButton, clearButton, closeButton);

  const description = document.createElement('p');
  description.className = 'description';
  description.textContent = '直近の作業名とページごとの時間推移を表示します。工程表の対象件数・時間は各実行の累計です。再判定は同じ対象を再処理するため、対象数を足しても一意な対象数にはなりません。API通信とAI要求は計測階層が異なるため、時間を合算しないでください。';
  const summary = document.createElement('section');
  summary.className = 'summary';
  const empty = document.createElement('p');
  empty.className = 'empty';
  empty.textContent = '計測待ちです。再編を実行すると結果が表示されます。';
  const overview = document.createElement('section');
  const overviewTitle = document.createElement('h3');
  overviewTitle.className = 'section-title';
  overviewTitle.textContent = 'ページ処理';
  const overviewWrap = document.createElement('div');
  overviewWrap.className = 'table-wrap';
  const overviewTable = document.createElement('table');
  const overviewHead = document.createElement('thead');
  const overviewBody = document.createElement('tbody');
  overviewTable.append(overviewHead, overviewBody);
  overviewWrap.append(overviewTable);
  const phaseTitle = document.createElement('h3');
  phaseTitle.className = 'section-title';
  phaseTitle.textContent = '工程別集計';
  const phaseWrap = document.createElement('div');
  phaseWrap.className = 'table-wrap';
  const phaseTable = document.createElement('table');
  const phaseHead = document.createElement('thead');
  const phaseBody = document.createElement('tbody');
  phaseTable.append(phaseHead, phaseBody);
  phaseWrap.append(phaseTable);
  overview.append(overviewTitle, overviewWrap, phaseTitle, phaseWrap);

  const chartTitle = document.createElement('h3');
  chartTitle.className = 'section-title';
  chartTitle.textContent = 'ページごとの処理時間';
  const chartWrap = document.createElement('div');
  chartWrap.className = 'chart-wrap';
  const timelineChart = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  timelineChart.classList.add('timeline-chart');
  timelineChart.setAttribute('viewBox', '0 0 960 260');
  timelineChart.setAttribute('role', 'img');
  timelineChart.setAttribute('aria-label', 'ページごとの総処理時間、AI待ち時間、その他の処理時間');
  const chartLegend = document.createElement('div');
  chartLegend.className = 'chart-legend';
  for (const [label, color] of [['総処理時間', '#2563eb'], ['AI待ち', '#dc2626'], ['その他', '#059669']]) {
    const entry = document.createElement('span');
    const swatch = document.createElement('i');
    swatch.style.background = color;
    entry.append(swatch, document.createTextNode(label));
    chartLegend.append(entry);
  }
  chartWrap.append(timelineChart, chartLegend);
  overview.insertBefore(chartTitle, overviewTitle);
  overview.insertBefore(chartWrap, overviewTitle);

  const eventLog = document.createElement('ol');
  eventLog.className = 'event-log';
  screen.append(header, description, summary, empty, overview, eventLog);
  document.body.append(screen);

  const records = [];
  const conversationNumbers = new Map();
  const conversationKeysByNumber = new Map();
  let nextConversationNumber = 1;
  let nextEventNumber = 1;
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
  const format = (value) => Number.isFinite(value) ? Math.round(value).toLocaleString('ja-JP') : '—';
  const seconds = (value) => Number.isFinite(value) ? `${(value / 1000).toFixed(1)} 秒` : '—';
  const appendRow = (body, values) => {
    const row = document.createElement('tr');
    for (const [index, value] of values.entries()) {
      const cell = document.createElement('td');
      cell.textContent = String(value ?? '—');
      if (index === 0) cell.style.textAlign = 'right';
      row.append(cell);
    }
    body.append(row);
  };
  const renderTimelineChart = (pageRuns) => {
    const namespace = 'http://www.w3.org/2000/svg';
    timelineChart.replaceChildren();
    const width = 960;
    const height = 260;
    const margin = { top: 16, right: 20, bottom: 42, left: 58 };
    const plotWidth = width - margin.left - margin.right;
    const plotHeight = height - margin.top - margin.bottom;
    const series = [
      { field: 'elapsedMs', color: '#2563eb' },
      { field: 'aiRequestElapsedMs', color: '#dc2626' },
      { field: 'nonAiElapsedMs', color: '#059669' }
    ];
    const values = pageRuns.flatMap((record) => series
      .map(({ field }) => record[field]).filter(Number.isFinite));
    const maxValue = Math.max(1000, ...values);
    const maxIndex = Math.max(1, pageRuns.length - 1);
    const x = (index) => margin.left + (index / maxIndex) * plotWidth;
    const y = (value) => margin.top + plotHeight - (value / maxValue) * plotHeight;
    const addSvg = (tag, attributes, content = null) => {
      const element = document.createElementNS(namespace, tag);
      for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
      if (content !== null) element.textContent = content;
      timelineChart.append(element);
      return element;
    };
    for (const fraction of [0, 0.5, 1]) {
      const yPos = margin.top + plotHeight * (1 - fraction);
      addSvg('line', { x1: margin.left, y1: yPos, x2: width - margin.right, y2: yPos, stroke: '#e2e8f0', 'stroke-width': 1 });
      addSvg('text', { x: margin.left - 9, y: yPos + 4, fill: '#64748b', 'font-size': 12, 'text-anchor': 'end' }, `${(maxValue * fraction / 1000).toFixed(1)}s`);
    }
    if (!pageRuns.length) {
      addSvg('text', { x: width / 2, y: height / 2, fill: '#64748b', 'font-size': 15, 'text-anchor': 'middle' }, 'ページ処理の記録がありません');
      return;
    }
    const tickIndexes = [...new Set([0, Math.floor((pageRuns.length - 1) / 2), pageRuns.length - 1])];
    tickIndexes.forEach((index) => {
      const record = pageRuns[index];
      const xPos = x(index);
      addSvg('line', { x1: xPos, y1: margin.top, x2: xPos, y2: margin.top + plotHeight, stroke: '#f1f5f9', 'stroke-width': 1 });
      addSvg('text', { x: xPos, y: height - 12, fill: '#64748b', 'font-size': 12, 'text-anchor': 'middle' },
        `${record.taskLabel || 'ページ判定'} ${record.pageNumber ?? index + 1}`);
    });
    series.forEach(({ field, color }) => {
      const points = pageRuns.map((record, index) => Number.isFinite(record[field])
        ? { x: x(index), y: y(record[field]), index, value: record[field] } : null).filter(Boolean);
      if (!points.length) return;
      addSvg('path', {
        d: points.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' '),
        fill: 'none', stroke: color, 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round'
      });
      points.forEach((point) => {
        const circle = addSvg('circle', { cx: point.x, cy: point.y, r: 4, fill: color, stroke: '#fff', 'stroke-width': 1.5 });
        const titleNode = document.createElementNS(namespace, 'title');
        titleNode.textContent = `${pageRuns[point.index].taskLabel || 'ページ判定'} ${pageRuns[point.index].pageNumber ?? point.index + 1}: ${(point.value / 1000).toFixed(2)}秒`;
        circle.append(titleNode);
      });
    });
  };
  const setHead = (head, labels) => {
    head.replaceChildren();
    const row = document.createElement('tr');
    for (const label of labels) {
      const cell = document.createElement('th');
      cell.textContent = label;
      row.append(cell);
    }
    head.append(row);
  };
  const selectedRecords = () => records.filter((record) =>
    conversationFilter.value === 'all' || String(record.conversationNumber) === conversationFilter.value);
  const renderRows = () => {
    const visible = selectedRecords();
    summary.replaceChildren();
    const metric = (label, value) => {
      const card = document.createElement('div');
      card.className = 'metric';
      const caption = document.createElement('span');
      caption.textContent = label;
      const strong = document.createElement('strong');
      strong.textContent = value;
      card.append(caption, strong);
      summary.append(card);
    };
    const pageRuns = visible.filter((record) => ['page_processing', 'page_processing_failed', 'page_processing_terminal'].includes(record.phase));
    renderTimelineChart(pageRuns);
    const apiEvents = visible.filter((record) => ['ai_client_request', 'ai_client_request_failed'].includes(record.phase));
    const totalApiCalls = apiEvents.reduce((sum, record) => sum + (record.apiCalls || 0), 0);
    const aiMs = apiEvents.reduce((sum, record) => sum + (record.elapsedMs || 0), 0);
    const failedPages = pageRuns.filter((record) => record.phase === 'page_processing_failed').length;
    const latestTask = [...visible].reverse().find((record) => record.flowStage || record.taskLabel);
    const latestTaskName = latestTask?.flowStage
      ? `${FLOW_STAGE_LABELS[latestTask.flowStage]}${latestTask.flowOutcome ? `（${FLOW_OUTCOME_LABELS[latestTask.flowOutcome]}）` : ''}`
      : latestTask?.taskLabel || '—';
    metric('直近の作業', latestTaskName);
    metric('ページ実行', `${pageRuns.length}`);
    metric('対象評価の延べ数', format(pageRuns.reduce((sum, record) => sum + (record.targetCount || 0), 0)));
    metric('API呼び出し', format(totalApiCalls));
    metric('AI通信時間の累計', seconds(aiMs));
    metric('失敗ページ', format(failedPages));

    const isTable = viewFilter.value === 'table';
    overview.hidden = !isTable;
    eventLog.hidden = isTable;
    empty.hidden = visible.length > 0;
    if (!visible.length) empty.textContent = records.length ? 'この会話の計測結果はありません。' : '計測待ちです。再編を実行すると結果が表示されます。';
    setHead(overviewHead, ['#', '処理', 'ページ', '状態', '対象', '所要時間', 'AI待ち', 'その他', 'API回数', 'token', '移動', '維持', '保留', '未処理']);
    overviewBody.replaceChildren();
    pageRuns.forEach((record, index) => appendRow(overviewBody, [
      index + 1, record.taskLabel || 'ページ判定', record.pageNumber,
      record.phase === 'page_processing' ? '完了'
        : record.phase === 'page_processing_failed' ? '失敗' : `終了: ${record.resultStatus || '不明'}`,
      format(record.targetCount), seconds(record.elapsedMs), seconds(record.aiRequestElapsedMs), seconds(record.nonAiElapsedMs),
      format(record.apiCalls), format(record.totalTokens),
      format(record.moveCount), format(record.unchangedCount), format(record.holdCount), format(record.unprocessedCount)
    ]));

    const phaseGroups = new Map();
    for (const record of visible) {
      const key = `${record.phase}|${record.taskLabel || ''}`;
      const group = phaseGroups.get(key) || { phase: record.phase, taskLabel: record.taskLabel, count: 0, elapsed: 0, targets: 0, calls: 0, tokens: 0, failed: 0 };
      group.count += 1;
      group.elapsed += record.elapsedMs || 0;
      group.targets += record.targetCount || 0;
      group.calls += record.apiCalls || 0;
      group.tokens += record.totalTokens || 0;
      if (record.phase.endsWith('_failed')) group.failed += 1;
      phaseGroups.set(key, group);
    }
    setHead(phaseHead, ['#', '工程', '処理名', '記録数', '対象延べ数', 'API呼出', 'token', '時間累計', '失敗']);
    phaseBody.replaceChildren();
    [...phaseGroups.values()].forEach((group, index) => appendRow(phaseBody, [
      index + 1, PHASE_LABELS[group.phase] || group.phase, group.taskLabel || '—', format(group.count),
      format(group.targets), format(group.calls), format(group.tokens), seconds(group.elapsed), format(group.failed)
    ]));

    eventLog.replaceChildren();
    visible.forEach((record) => {
      const line = document.createElement('li');
      const parts = [`${record.recordedAt || '--:--:--'}`, PHASE_LABELS[record.phase] || record.phase];
      if (record.taskLabel) parts.push(record.taskLabel);
      if (Number.isFinite(record.pageNumber)) parts.push(`ページ${record.pageNumber}`);
      if (record.resultStatus) parts.push(`結果 ${record.resultStatus}`);
      if (record.flowStage) parts.push(FLOW_STAGE_LABELS[record.flowStage] || record.flowStage);
      if (record.flowOutcome) parts.push(`結果 ${FLOW_OUTCOME_LABELS[record.flowOutcome] || record.flowOutcome}`);
      if (Number.isFinite(record.evaluationPass)) parts.push(`評価${record.evaluationPass}回目`);
      if (Number.isFinite(record.requestNumber)) parts.push(`要求${record.requestNumber}`);
      const details = [];
      if (Number.isFinite(record.targetCount)) details.push(`対象${format(record.targetCount)}件`);
      if (Number.isFinite(record.elapsedMs)) details.push(`${seconds(record.elapsedMs)}`);
      if (Number.isFinite(record.aiRequestElapsedMs)) details.push(`AI待ち${seconds(record.aiRequestElapsedMs)}`);
      if (Number.isFinite(record.nonAiElapsedMs)) details.push(`その他${seconds(record.nonAiElapsedMs)}`);
      if (Number.isFinite(record.apiCalls)) details.push(`API ${format(record.apiCalls)}回`);
      if (Number.isFinite(record.totalTokens)) details.push(`${format(record.totalTokens)} token`);
      if (Number.isFinite(record.moveCount)) details.push(`移動${format(record.moveCount)}`);
      if (Number.isFinite(record.unchangedCount)) details.push(`維持${format(record.unchangedCount)}`);
      if (Number.isFinite(record.holdCount ?? record.explicitHoldCount)) details.push(`保留${format(record.holdCount ?? record.explicitHoldCount)}`);
      if (Number.isFinite(record.unprocessedCount)) details.push(`未処理${format(record.unprocessedCount)}`);
      if (Number.isFinite(record.completedPages) && Number.isFinite(record.totalPages)) details.push(`ページ${record.completedPages}/${record.totalPages}完了`);
      if (Number.isFinite(record.remainingTargets)) details.push(`残り${format(record.remainingTargets)}件`);
      if (Number.isFinite(record.jsonCharacters)) details.push(`JSON ${format(record.jsonCharacters)}文字`);
      if (record.phase.endsWith('_failed')) details.push('失敗');
      line.textContent = `${parts.join(' · ')}${details.length ? ` | ${details.join(' · ')}` : ''}`;
      eventLog.append(line);
    });
  };
  let renderScheduled = false;
  const scheduleRender = () => {
    if (renderScheduled) return;
    renderScheduled = true;
    const render = () => { renderScheduled = false; if (screen.open) renderRows(); };
    if (typeof globalThis.requestAnimationFrame === 'function') globalThis.requestAnimationFrame(render);
    else globalThis.setTimeout(render, 0);
  };
  const diagnostics = {
    currentConversationKey: null,
    setConversationKey(key) { this.currentConversationKey = key ?? null; },
    getConversationKey() { return this.currentConversationKey; },
    record(input) {
      const { conversationKey, ...safeValues } = input || {};
      records.push({ ...numericRecord(safeValues), recordedAt: new Date().toLocaleTimeString('ja-JP', { hour12: false }), conversationNumber: conversationNumberFor(conversationKey) });
      if (records.length > 500) {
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
      if (screen.open) scheduleRender();
    }
  };
  globalThis[DIAGNOSTICS_SLOT] = diagnostics;
  conversationFilter.addEventListener('change', renderRows);
  viewFilter.addEventListener('change', renderRows);
  openButton.addEventListener('click', () => { renderRows(); screen.showModal(); });
  closeButton.addEventListener('click', () => screen.close());
  screen.addEventListener('click', (event) => { if (event.target === screen) screen.close(); });
  copyButton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(selectedRecords(), null, 2));
      description.textContent = `${selectedRecords().length}件の計測結果をJSON形式でコピーしました。`;
    } catch { description.textContent = 'クリップボードへコピーできませんでした。'; }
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
    if (globalThis[DIAGNOSTICS_SLOT] === diagnostics) delete globalThis[DIAGNOSTICS_SLOT];
    openButton.remove();
    screen.remove();
    style.remove();
  };
}
