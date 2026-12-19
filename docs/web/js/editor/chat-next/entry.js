import { createBrowserChatRuntime } from './app/create-browser-runtime.js?v=20261221-instance-preview-grouping-v2';
import { createBrowserIndexedDbKeyValueStore, getBrowserWorkStateStorageKey } from './adapters/storage/browser-key-value-store.js?v=20261207-indexeddb-work-checkpoints-v1';
import { createComposerController } from './ui/composer/composer-controller.js?v=20261207-prompt-buttons-order-v1';
import { DEFAULT_PROMPT_EXAMPLES, INSTANCE_STRUCTURE_PROMPT_EXAMPLES, INSTANCE_STRUCTURE_REVISION_PROMPT_EXAMPLES, INSTANCE_MOVE_PROMPT_EXAMPLES } from './ui/composer/prompt-examples.js?v=20261221-instance-preview-grouping-v2';
import { createEditorContext } from './adapters/editor/editor-context.js?v=20261207-descendant-scope-v1';
import { createAiCapabilities } from './app/ai-capabilities.js?v=20261221-instance-no-g-v1';
import { getClassAdditionPermissionOperations, normalizeReorganizationTargetPlan, resolveClassAdditionApproval } from './app/use-cases/move-request-policy.js?v=20261209-move-addition-confirmation-v1';
import { createPreviewHost } from './ui/proposal-review/create-preview-host.js?v=20261221-instance-top-class-terms-v1';
import { createProposalResponseView } from './ui/proposal-review/proposal-response-view.js?v=20261215-reorg-cleanup-v1';
import { createQuestionView } from './ui/interactions/question-view.js?v=20261207-compact-question-space-v1';
import { createUsageSummary } from './ui/usage-summary.js?v=20261203-core-controls-v1';
import { formatUnsupportedParts } from './conversation/unsupported-part-text.js?v=20261207-unsupported-parts-v1';
import { createErrorReporter } from './diagnostics/error-reporter.js?v=20261216-auto-output-partition-v1';
import { CHAT_RUNTIME_FEATURE_FLAGS, DEFAULT_CHAT_FEATURE_FLAGS } from './app/feature-flags.js?v=20261207-tool-rollout-stages-v2';
import { CHAT_DISPLAY_VERSION, CHAT_RELEASE_KEY } from './diagnostics/build-info.js?v=20261218-normal-move-destination-v1';
import { formatProposalResponse } from './ui/proposal-review/proposal-response-text.js?v=20261204-mixed-conversation-v1';
import { restoreConfirmedReorganizationScope } from './work/reorganization-scope-restoration.js?v=20261211-replan-scope-rebuild-v1';
import { recordReorganizationPerformanceValues, reportReorganizationMeasurement, startReorganizationMeasurement } from './work/reorganization-performance-metrics.js?v=20261209-dev3-reorganization-diagnostics-v2';
if (new URLSearchParams(globalThis.location?.search || '').get('dev') === '3') {
  const { installReorganizationPerformanceDiagnostics } = await import('./diagnostics/reorganization-performance-diagnostics.js?v=20261211-task-flow-chart-v1');
  installReorganizationPerformanceDiagnostics();
}
const $ = (selector) => document.querySelector(selector);
const messages = $('#ai-chat-messages');
const status = $('#ai-status');
const keyInput = $('#ai-api-key');
const modelSelect = $('#ai-model');
const maxInputCharactersInput = $('#ai-max-input-characters');
const releaseMarker = $('#chat-release-marker');
if (releaseMarker) {
  releaseMarker.textContent = CHAT_DISPLAY_VERSION;
  releaseMarker.title = `AIチャットの版キー：${CHAT_RELEASE_KEY}`;
}
const settingsDialog = $('#ai-chat-settings-dialog');
const currentModel = $('#ai-current-model');
const fullGraphScope = $('#ai-full-graph-scope');
const keyGuidance = $('#ai-key-guidance');
const settingsStatus = $('#ai-settings-status');
const modelDescription = $('#ai-model-description');
const testConnectionButton = $('#ai-test-connection');
const interactionDock = $('#assistant-interaction-dock');
let runtime;
const errorReporter = createErrorReporter({
  notice: $('#assistant-error-notice'),
  messageElement: $('#assistant-error-notice-message'),
  closeButton: $('#assistant-error-notice-close'),
  copyButton: $('#assistant-error-diagnostics-copy'),
  getFeatureFlags: () => runtime?.app?.featureFlags || DEFAULT_CHAT_FEATURE_FLAGS
});
let composer;
let conversation;
let pendingStructureNodeSelection = new Map();
let pendingStructureNodeSelectionWorkId = null;
let pendingStructureSelectionSourceIds = [];
let latestInstanceUpperClassStructure = null;
let latestInstanceUpperClassStructureArticle = null;
let pendingExcludedStructureNodeIds = new Set();
let configuredPromptExamples = DEFAULT_PROMPT_EXAMPLES;
let busy = false;
let activeController = null;
let activeRequestText = '';
let processingStatusText = '';
let processingStartedAt = 0;
let processingTimer = null;
const getMonotonicTime = () => globalThis.performance?.now?.() ?? Date.now();
const PROCESSING_STAGE_LABELS = Object.freeze({
  work_acknowledgement: '対象範囲の確認中',
  answer_generation: '回答の作成中',
  hierarchy_retrieval: '関連階層の取得中',
  hierarchy_ready: '取得情報の整理中',
  interim_report: '調査結果の整理中',
  proposal_generation: '変更案の作成中',
  proposal_research: '関連クラスの調査中',
  proposal_validation: '変更案の検証中',
  proposal_repair: '変更案の修正中',
  reorganization_structure: '再編後の中間クラスを設計中',
  structure_input_shrink: '構造案の入力を調整中',
  structure_input_partition: '構造案を分割して作成中',
  structure_input_consolidation: '分割した構造案を統合中',
  reorganization_page: '対象クラスを判定中',
  reorganization_page_complete: '判定ページを保存中',
  reorganization_revision: '再編構造を見直し中',
  batch_evaluation: '対象を分割して判定中',
  batch_complete: '判定結果を保存中',
  tool_call: '関連情報を調査中'
});
const INSTANCE_PROCESSING_STAGE_LABELS = Object.freeze({
  reorganization_structure: '上位・末端クラス構造案を作成中',
  structure_input_shrink: '構造案の入力を調整中',
  structure_input_partition: '構造案を分割して作成中',
  structure_input_consolidation: '分割した構造案を統合中',
  reorganization_page: '選択中インスタンスの分類先を判定中',
  reorganization_page_complete: 'インスタンスの判定結果を保存中',
  reorganization_revision: '上位・末端クラス構造案を見直し中'
});
const TOOL_PROGRESS_LABELS = Object.freeze({
  read_hierarchy_index: 'クラス階層を読み取り中',
  read_direct_children: '子クラスを確認中',
  search_classes_by_name: '関連クラスを検索中',
  read_class_details: 'クラス情報を確認中'
});
let editorContext;
let capabilities;
let previewHost;
let proposalResponseView;
let questionView;
let usageSummary;

const STRUCTURE_REVIEW_PROMPT_EXAMPLES = Object.freeze([
  { id: 'structure-review-continue', category: '構造案の確認', title: 'この構造案で続ける', prompt: 'この構造案で続ける', showWhen: { always: true } },
  { id: 'structure-review-replan', category: '構造案の確認', title: '編集したラベルで再計画', prompt: '編集したラベルで再計画', showWhen: { always: true } },
  { id: 'structure-review-cancel', category: '構造案の確認', title: '再編を中止する', prompt: '再編を中止する', showWhen: { always: true } }
]);

function setStructureReviewPromptExamples(enabled) {
  if (typeof composer?.setExamples !== 'function') return;
  composer.setExamples(enabled ? STRUCTURE_REVIEW_PROMPT_EXAMPLES : configuredPromptExamples);
}

function clearPendingStructureSelection() {
  pendingStructureNodeSelection.clear();
  pendingExcludedStructureNodeIds.clear();
  pendingStructureNodeSelectionWorkId = null;
  pendingStructureSelectionSourceIds = [];
}

function getCurrentSelectionRoots() {
  const selectedIds = window.classEditorAI?.selectedIds || [];
  return [...(window.classEditorAI?.getScopedState?.(selectedIds)?.selectionRoots || selectedIds)]
    .sort((left, right) => String(left).localeCompare(String(right)));
}

function serializeProposalCheckpoint(item) {
  return {
    type: item.type,
    proposal: item.proposal,
    status: item.status,
    stage: item.stage || null,
    structurePlanId: item.structurePlanId || null,
    reorganizationPairId: item.reorganizationPairId || null,
    structureDependencyId: item.structureDependencyId || null,
    structureGateIds: item.structureGateIds || [],
    structureGateGroups: item.structureGateGroups || [],
    failureReason: item.failureReason || '',
    dependencyFailureReason: item.dependencyFailureReason || '',
    alternativeGroupId: item.alternativeGroupId || null,
    choiceBundleId: item.choiceBundleId || null,
    choiceBundleRootId: item.choiceBundleRootId || null,
    choiceBundleMemberIds: item.choiceBundleMemberIds || [],
    resolvedTemporaryIds: item.resolvedTemporaryIds || {},
    alternativeGroupId: item.alternativeGroupId || null,
    excludedOperationIndexes: [...(item.excludedOperationIndexes || [])],
    selectedConflictChoices: item.selectedConflictChoices || {},
    operationPolicy: item.operationPolicy || null,
    baseFingerprint: item.baseFingerprint || '',
    baseDataHash: item.baseDataHash || '',
    executionJob: item.executionJob || null
  };
}

function areProposalChoicesApplied(proposals) {
  const alternativeGroups = new Map();
  for (const item of proposals) {
    // Linked split cards inherit completion from their choice root. An unchosen
    // bundle can be stale after another choice is applied and must not block work completion.
    if (item.choiceBundleRootId) continue;
    if (item.alternativeGroupId) {
      if (!alternativeGroups.has(item.alternativeGroupId)) alternativeGroups.set(item.alternativeGroupId, []);
      alternativeGroups.get(item.alternativeGroupId).push(item);
    } else if (item.status !== 'applied') return false;
  }
  return [...alternativeGroups.values()].every((group) => group.some((item) => item.status === 'applied')
    && group.every((item) => ['applied', 'alternative-rejected'].includes(item.status)));
}

function countInputCharacters(value) {
  return Array.from(String(value || '')).length;
}

const MOVE_OPERATION_TYPES = new Set(['move_target_class', 'move_middle_class', 'move_top_class']);

function moveTargetTypesFor(plan, work) {
  const operations = [
    ...(plan?.changeOperations || []),
    ...(plan?.requestedOperations || []),
    ...(plan?.effectiveOperations || []),
    ...(work?.requestedOperations || []),
    ...(work?.effectiveOperations || [])
  ];
  return operations.some((operation) => MOVE_OPERATION_TYPES.has(operation)) ? plan?.targetTypes : null;
}

function attachBatchCheckpoint(proposals, workId) {
  proposals.forEach((item) => {
    item.onBatchCheckpoint = async (executionJob) => {
      const work = await runtime.repositories.work.get({ conversationId: conversation.id, workId });
      if (!work) throw new Error('分割作業の保存先が見つかりません。');
      const savedProposals = proposals.map((proposal) => serializeProposalCheckpoint(proposal));
      const completedIds = [];
      const remainingIds = [];
      const bundledMemberIds = new Set();
      for (const root of proposals.filter((proposal) => proposal.choiceBundleMemberIds?.length)) {
        const completed = new Set(root.executionJob?.completedOperationIndexes || []);
        const members = root.choiceBundleMemberIds.map((id) => proposals.find((proposal) => proposal.proposal.id === id))
          .filter(Boolean);
        [root, ...members].forEach((proposal) => bundledMemberIds.add(proposal.proposal.id));
        let operationIndex = 0;
        for (const proposal of [root, ...members]) {
          (proposal.proposal.operations || []).forEach((_, index) => {
            const id = `${proposal.proposal.id}:operation-${index}`;
            if (root.status === 'applied' || completed.has(operationIndex)) completedIds.push(id);
            else remainingIds.push(id);
            operationIndex += 1;
          });
        }
      }
      for (const proposal of proposals) {
        if (bundledMemberIds.has(proposal.proposal.id)) continue;
        const completed = new Set(proposal.executionJob?.completedOperationIndexes || []);
        (proposal.proposal.operations || []).forEach((_, index) => {
          const id = `${proposal.proposal.id}:operation-${index}`;
          if (proposal.status === 'applied' || completed.has(index)) completedIds.push(id);
          else remainingIds.push(id);
        });
      }
      const isComplete = proposals.length > 0 && areProposalChoicesApplied(proposals);
      const waitingForStructure = proposals.some((proposal) => proposal.status === 'waiting_structure');
      const structureFirstPhase = ['reorganization_structure_application', 'reorganization_structure_applied']
        .includes(work.checkpoint?.stage);
      const updated = await runtime.repositories.work.update({ id: workId, patch: {
        status: isComplete && structureFirstPhase ? 'awaiting_user' : isComplete ? 'completed' : 'proposal_review',
        ...(isComplete && structureFirstPhase ? { pendingInteraction: {
          id: 'reorganization-structure-approval',
          question: '構造変更を適用しました。適用後の階層から移動案を作成しますか？',
          options: ['移動案を作成する', '再編を中止する']
        } } : {}),
        checkpoint: {
          ...(work.checkpoint || {}),
          stage: isComplete && structureFirstPhase ? 'reorganization_structure_applied'
            : isComplete ? 'completed' : waitingForStructure ? 'structure_review' : 'movement_review',
          cursor: completedIds.length,
          completedIds,
          remainingIds,
          dataVersion: work.scope?.dataVersion || '',
          proposals: savedProposals
        }
      } });
      if (!updated) console.error('[AIチャット] 分割作業のチェックポイントを保存できませんでした。');
    };
  });
}

function formatElapsedDuration(milliseconds) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${hours ? `${hours}h` : ''}${minutes ? `${minutes}m` : ''}${seconds}s`;
}

function appendMessage(role, text, elapsed = '') {
  const article = document.createElement('article');
  article.className = `ai-message${role === 'user' ? ' is-user' : ''}`;
  const body = document.createElement('p');
  body.textContent = text;
  const bodyContainer = document.createElement('div');
  bodyContainer.className = 'ai-message-body';
  bodyContainer.append(body);
  if (elapsed) {
    const duration = document.createElement('small');
    duration.className = 'ai-message-time';
    duration.textContent = `(${elapsed})`;
    body.append(document.createTextNode(' '), duration);
  }
  if (role === 'user') {
    const label = document.createElement('strong');
    label.textContent = 'あなた';
    article.append(label);
  }
  article.append(bodyContainer);
  messages.append(article);
  messages.scrollTop = messages.scrollHeight;
  return article;
}

function waitForParagraph(signal) {
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal?.removeEventListener('abort', abort);
      resolve();
    };
    const timer = setTimeout(finish, 500);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(signal.reason || Object.assign(new Error('表示を中止しました。'), { name: 'AbortError' }));
    };
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

async function appendParagraphsSequentially(container, text) {
  const paragraphs = String(text || '').split(/\n\s*\n/u).map((paragraph) => paragraph.trim()).filter(Boolean);
  let lastElement = null;
  for (const [index, content] of paragraphs.entries()) {
    if (index > 0) await waitForParagraph(activeController?.signal);
    const lines = content.split('\n').map((line) => line.trim()).filter(Boolean);
    const isBullet = (line) => /^(?:・|[-*])\s*/u.test(line);
    let list = null;
    for (const line of lines) {
      if (isBullet(line)) {
        if (!list) {
          list = document.createElement('ul');
          container.append(list);
        }
        const item = document.createElement('li');
        item.textContent = line.replace(/^(?:・|[-*])\s*/u, '');
        list.append(item);
        lastElement = item;
      } else {
        list = null;
        const paragraph = document.createElement('p');
        paragraph.textContent = line;
        container.append(paragraph);
        lastElement = paragraph;
      }
    }
    if (processingStatusText) messages.append(status);
    messages.scrollTop = messages.scrollHeight;
  }
  return lastElement;
}

async function appendAssistantMessage(text, elapsed = '') {
  const article = document.createElement('article');
  article.className = 'ai-message';
  const body = document.createElement('div');
  body.className = 'ai-message-body';
  article.append(body);
  messages.append(article);
  try {
    const lastElement = await appendParagraphsSequentially(body, text);
    if (elapsed && lastElement) {
      const duration = document.createElement('small');
      duration.className = 'ai-message-time';
      duration.textContent = `(${elapsed})`;
      lastElement.append(document.createTextNode(' '), duration);
    }
  } catch (error) {
    article.remove();
    throw error;
  }
  return article;
}

function createClassAuditDetails(audit) {
  if (!audit || !Array.isArray(audit.items)) return null;
  const details = document.createElement('details');
  details.className = 'ai-structure-audit';
  const summary = document.createElement('summary');
  const counts = audit.counts || {};
  summary.textContent = `調査対象 ${audit.items.length}件（候補 ${counts.suggested || 0}・保留 ${counts.hold || 0}・未判定 ${counts.pending || 0}）を確認`;
  const list = document.createElement('ul');
  list.className = 'ai-structure-audit-list';
  let renderedCount = 0;
  const moreButton = document.createElement('button');
  moreButton.type = 'button';
  moreButton.className = 'ai-structure-audit-more';
  moreButton.textContent = '次の100件を表示';
  const appendBatch = () => {
    const batch = audit.items.slice(renderedCount, renderedCount + 100);
    for (const record of batch) {
      const row = document.createElement('li');
      const path = document.createElement('span');
      path.textContent = (record.currentPath || []).map((part) => part.label).filter(Boolean).join(' › ');
      const label = document.createElement('strong');
      label.textContent = record.label || '名称未設定';
      const state = document.createElement('small');
      state.textContent = record.status === 'hold' ? `保留：${record.reason || '理由未記録'}`
        : record.status === 'suggested' ? `候補：${record.destinationLabel || '移動先未設定'}`
          : record.status === 'confirmed' ? '方針確認済み' : '未判定';
      row.append(path, document.createTextNode(' '), label, document.createTextNode(' '), state);
      list.append(row);
    }
    renderedCount += batch.length;
    moreButton.hidden = renderedCount >= audit.items.length;
  };
  details.addEventListener('toggle', () => {
    if (details.open && renderedCount === 0) appendBatch();
  });
  moreButton.addEventListener('click', appendBatch);
  details.append(summary, list, moreButton);
  return details;
}

function appendInstanceUpperClassStructureProposal(result) {
  const proposal = result?.instanceUpperClassStructureProposal;
  if (!proposal || !Array.isArray(proposal.upperClasses)) return;
  latestInstanceUpperClassStructure = {
    instanceCount: proposal.instanceCount,
    instanceLabels: Array.isArray(proposal.instanceLabels) ? [...proposal.instanceLabels] : [],
    instanceRecords: Array.isArray(proposal.instanceRecords) ? proposal.instanceRecords : [],
    existingHierarchy: Array.isArray(proposal.existingHierarchy) ? proposal.existingHierarchy : [],
    excludedStructure: Array.isArray(proposal.excludedStructure) ? proposal.excludedStructure : [],
    upperClasses: proposal.upperClasses
  };
  composer?.setExamples(INSTANCE_STRUCTURE_REVISION_PROMPT_EXAMPLES);
  const article = document.createElement('article');
  latestInstanceUpperClassStructureArticle = article;
  article.className = 'ai-message ai-structure-plan-message';
  article.setAttribute('aria-label', '上位クラスの構造案');
  const header = document.createElement('header');
  header.className = 'ai-structure-plan-header';
  const headingWrap = document.createElement('div');
  const eyebrow = document.createElement('span');
  eyebrow.className = 'ai-structure-plan-eyebrow';
  eyebrow.textContent = '上位クラス案';
  const heading = document.createElement('h3');
  heading.className = 'ai-structure-plan-heading';
  heading.textContent = '上位クラスの構造案';
  headingWrap.append(eyebrow, heading);
  const count = document.createElement('span');
  count.className = 'ai-structure-plan-count';
  const totalUpperCount = proposal.upperClasses.length;
  const totalTerminalCount = proposal.upperClasses.reduce((sum, upper) => sum + upper.terminalClasses.length, 0);
  const excludedUpperClasses = new Set();
  const excludedTerminalClasses = new Set();
  const exclusionControls = [];
  const updateExclusionState = () => {
    let includedUpperCount = 0;
    let includedTerminalCount = 0;
    for (const upper of proposal.upperClasses) {
      const upperExcluded = excludedUpperClasses.has(upper);
      if (!upperExcluded) includedUpperCount += 1;
      for (const terminal of upper.terminalClasses) {
        const terminalExcluded = upperExcluded || excludedTerminalClasses.has(terminal);
        if (!terminalExcluded) includedTerminalCount += 1;
      }
    }
    count.textContent = `上位 ${includedUpperCount}/${totalUpperCount}件 / 末端 ${includedTerminalCount}/${totalTerminalCount}件`;
    for (const control of exclusionControls) {
      const excluded = control.isEffectivelyExcluded();
      const blockedByParent = control.isBlockedByParent?.() === true;
      control.node.classList.toggle('is-excluded', excluded);
      control.button.disabled = blockedByParent;
      control.button.textContent = blockedByParent ? '親を先に復元' : excluded ? '構造案に戻す' : '構造案から削除';
      control.button.setAttribute('aria-pressed', String(excluded));
      control.button.setAttribute('aria-label', blockedByParent
        ? `上位クラス「${control.parentLabel}」を先に復元してください`
        : `「${control.label}」を構造案${excluded ? 'に戻す' : 'から除外'}`);
    }
    latestInstanceUpperClassStructure = {
      ...latestInstanceUpperClassStructure,
      excludedStructure: [
        ...proposal.upperClasses.filter((upper) => excludedUpperClasses.has(upper))
          .map((upper) => ({ type: 'upper', name: upper.name, criteria: upper.criteria })),
        ...proposal.upperClasses.filter((upper) => !excludedUpperClasses.has(upper)).flatMap((upper) =>
          upper.terminalClasses.filter((terminal) => excludedTerminalClasses.has(terminal))
            .map((terminal) => ({ type: 'terminal', upperClass: upper.name, name: terminal.name, criteria: terminal.criteria })))
      ],
      upperClasses: proposal.upperClasses.filter((upper) => !excludedUpperClasses.has(upper)).map((upper) => ({
        ...upper,
        terminalClasses: upper.terminalClasses.filter((terminal) => !excludedTerminalClasses.has(terminal))
      })).filter((upper) => upper.terminalClasses.length > 0)
    };
  };
  const attachExclusionButton = (node, label, isEffectivelyExcluded, toggleExclusion, parentUpper = null) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ai-structure-plan-exclude';
    button.setAttribute('aria-label', `「${label}」を構造案から除外`);
    button.addEventListener('click', () => {
      toggleExclusion();
      updateExclusionState();
    });
    exclusionControls.push({ node, button, label, isEffectivelyExcluded,
      ...(parentUpper ? { parentLabel: parentUpper.name, isBlockedByParent: () => excludedUpperClasses.has(parentUpper) } : {}) });
    return button;
  };
  header.append(headingWrap, count);
  const intro = document.createElement('p');
  intro.className = 'ai-structure-plan-intro';
  intro.textContent = `選択中インスタンス${proposal.instanceCount}件のラベルから作成した構造案です。「構造案から削除」で項目を除外し、「構造案に戻す」で復元できます。修正内容を入力すると、修正版を同じ形式で確認できます。決定する場合は「この案で決定」と送信してください。データの追加や移動は行っていません。`;
  article.append(header, intro);

  if (proposal.existingHierarchy?.length) {
    const references = document.createElement('details');
    references.className = 'ai-instance-structure-references';
    const summary = document.createElement('summary');
    summary.textContent = `参考にした既存階層 ${proposal.existingHierarchy.length}件`;
    const list = document.createElement('ul');
    for (const item of proposal.existingHierarchy) {
      const row = document.createElement('li');
      const top = document.createElement('strong');
      top.textContent = item.upperClass;
      row.append(top);
      if (item.terminalClasses?.length) {
        const children = document.createElement('ul');
        item.terminalClasses.forEach((label) => {
          const child = document.createElement('li');
          child.textContent = label;
          children.append(child);
        });
        row.append(children);
      }
      list.append(row);
    }
    references.append(summary, list);
    article.append(references);
  }

  const tree = document.createElement('ul');
  tree.className = 'ai-structure-plan-tree';
  tree.setAttribute('aria-label', '上位クラスと末端クラス');
  proposal.upperClasses.forEach((upper) => {
    const upperNode = document.createElement('li');
    upperNode.className = 'ai-structure-plan-node';
    const upperContent = document.createElement('div');
    upperContent.className = 'ai-structure-plan-node-content';
    const upperHeader = document.createElement('div');
    upperHeader.className = 'ai-structure-plan-item-header';
    const upperName = document.createElement('strong');
    upperName.className = 'ai-structure-plan-name';
    upperName.textContent = upper.name;
    const upperKind = document.createElement('span');
    upperKind.className = 'ai-structure-plan-kind';
    upperKind.textContent = '上位クラス';
    const upperExcludeButton = attachExclusionButton(upperNode, upper.name, () => excludedUpperClasses.has(upper), () => {
      if (excludedUpperClasses.has(upper)) excludedUpperClasses.delete(upper);
      else excludedUpperClasses.add(upper);
    });
    upperHeader.append(upperExcludeButton, upperName, upperKind);
    const upperCriteria = document.createElement('p');
    upperCriteria.className = 'ai-structure-plan-criteria-text';
    upperCriteria.textContent = upper.criteria;
    upperContent.append(upperHeader, upperCriteria);
    upperNode.append(upperContent);

    const terminalList = document.createElement('ul');
    terminalList.className = 'ai-structure-plan-children';
    upper.terminalClasses.forEach((terminal) => {
      const terminalNode = document.createElement('li');
      terminalNode.className = 'ai-structure-plan-node';
      const terminalContent = document.createElement('div');
      terminalContent.className = 'ai-structure-plan-node-content';
      const terminalHeader = document.createElement('div');
      terminalHeader.className = 'ai-structure-plan-item-header';
      const terminalName = document.createElement('strong');
      terminalName.className = 'ai-structure-plan-name';
      terminalName.textContent = terminal.name;
      const terminalKind = document.createElement('span');
      terminalKind.className = 'ai-structure-plan-kind';
      terminalKind.textContent = '末端クラス';
      const terminalExcludeButton = attachExclusionButton(terminalNode, terminal.name,
        () => excludedUpperClasses.has(upper) || excludedTerminalClasses.has(terminal), () => {
          if (excludedTerminalClasses.has(terminal)) excludedTerminalClasses.delete(terminal);
          else excludedTerminalClasses.add(terminal);
        }, upper);
      terminalHeader.append(terminalExcludeButton, terminalName, terminalKind);
      const terminalCriteria = document.createElement('p');
      terminalCriteria.className = 'ai-structure-plan-criteria-text';
      terminalCriteria.textContent = terminal.criteria;
      terminalContent.append(terminalHeader, terminalCriteria);
      terminalNode.append(terminalContent);
      terminalList.append(terminalNode);
    });
    upperNode.append(terminalList);
    tree.append(upperNode);
  });
  updateExclusionState();
  article.append(tree);
  const actions = document.createElement('div');
  actions.className = 'ai-structure-plan-actions';
  const decideButton = document.createElement('button');
  decideButton.type = 'button';
  decideButton.className = 'ai-structure-plan-decision';
  decideButton.textContent = 'この案で決定';
  decideButton.addEventListener('click', async () => {
    if (latestInstanceUpperClassStructureArticle !== article || !latestInstanceUpperClassStructure?.upperClasses?.length) return;
    decideButton.disabled = true;
    await sendMessage('この案で決定', { instanceUpperStructureAction: 'decide', proposalCard: article });
    if (latestInstanceUpperClassStructureArticle === article && latestInstanceUpperClassStructure) decideButton.disabled = false;
  });
  actions.append(decideButton);
  article.append(actions);
  messages.append(article);
  messages.scrollTop = messages.scrollHeight;
}

function appendInstanceUpperClassMoveProposal(result) {
  const proposal = result?.instanceUpperClassMoveProposal;
  if (!proposal || !Array.isArray(proposal.assignments)) return;
  const article = document.createElement('article');
  article.className = 'ai-message ai-structure-plan-message';
  article.setAttribute('aria-label', 'インスタンスの移動案');
  const header = document.createElement('header');
  header.className = 'ai-structure-plan-header';
  const headingWrap = document.createElement('div');
  const eyebrow = document.createElement('span');
  eyebrow.className = 'ai-structure-plan-eyebrow';
  eyebrow.textContent = '移動案';
  const heading = document.createElement('h3');
  heading.className = 'ai-structure-plan-heading';
  heading.textContent = '決定した構造に基づく移動先';
  headingWrap.append(eyebrow, heading);
  const count = document.createElement('span');
  count.className = 'ai-structure-plan-count';
  count.textContent = `移動候補 ${proposal.moveCount}件 / 保留 ${proposal.holdCount}件`;
  header.append(headingWrap, count);
  const intro = document.createElement('p');
  intro.className = 'ai-structure-plan-intro';
  intro.textContent = `決定済みの構造に基づき、インスタンス${proposal.instanceCount}件の移動案を作成しました（移動候補${proposal.moveCount}件・保留${proposal.holdCount}件）。内容確認用のプレビューで、データには適用していません。`;
  const list = document.createElement('ul');
  list.className = 'ai-structure-plan-tree';
  const groups = new Map();
  for (const assignment of proposal.assignments.filter((item) => item.decision === 'move')) {
    const key = JSON.stringify([assignment.upperClass, assignment.terminalClass]);
    if (!groups.has(key)) groups.set(key, { upperClass: assignment.upperClass, terminalClass: assignment.terminalClass, items: [] });
    groups.get(key).items.push(assignment);
  }
  for (const group of groups.values()) {
    const row = document.createElement('li');
    row.className = 'ai-structure-plan-node';
    const content = document.createElement('div');
    content.className = 'ai-structure-plan-node-content';
    const title = document.createElement('div');
    title.className = 'ai-structure-plan-item-header';
    const label = document.createElement('strong');
    label.className = 'ai-structure-plan-name';
    label.textContent = `${group.upperClass} › ${group.terminalClass}`;
    const itemCount = document.createElement('span');
    itemCount.className = 'ai-structure-plan-kind';
    itemCount.textContent = `${group.items.length}件`;
    title.append(label, itemCount);
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `対象インスタンス ${group.items.length}件を確認`;
    const names = document.createElement('ul');
    let shown = 0;
    const appendBatch = () => {
      const end = Math.min(shown + 100, group.items.length);
      for (; shown < end; shown += 1) {
        const name = document.createElement('li');
        name.textContent = group.items[shown].instanceLabel;
        names.append(name);
      }
      more.hidden = shown >= group.items.length;
    };
    const more = document.createElement('button');
    more.type = 'button';
    more.textContent = 'さらに100件表示';
    more.hidden = true;
    details.addEventListener('toggle', () => {
      if (details.open && shown === 0) appendBatch();
    });
    more.addEventListener('click', appendBatch);
    details.append(summary, names, more);
    content.append(title, details);
    row.append(content);
    list.append(row);
  }
  const held = proposal.assignments.filter((item) => item.decision === 'hold');
  if (held.length) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `移動先を保留したインスタンス ${held.length}件`;
    const heldList = document.createElement('ul');
    held.forEach((item) => {
      const row = document.createElement('li');
      row.textContent = `${item.instanceLabel} — ${item.reason}`;
      heldList.append(row);
    });
    details.append(summary, heldList);
    article.append(header, intro, list, details);
  } else article.append(header, intro, list);
  messages.append(article);
  messages.scrollTop = messages.scrollHeight;
}

async function buildInstanceUpperClassMoveReview(result) {
  const source = result?.instanceUpperClassMoveProposal;
  if (!source || !Array.isArray(source.assignments)) throw new Error('インスタンス移動案の内容を取得できません。');
  if (source.assignments.length !== source.instanceCount
    || source.assignments.filter((item) => item.decision === 'move').length !== source.moveCount
    || source.assignments.filter((item) => item.decision === 'hold').length !== source.holdCount
    || source.assignments.some((item) => !['move', 'hold'].includes(item.decision))) {
    throw new Error('インスタンス移動案の判定件数が一致しません。標準プレビューへの変換を中止しました。');
  }
  const editorState = window.classEditorAI?.getState?.();
  if (!editorState || !Array.isArray(editorState.classes) || !Array.isArray(editorState.relations)) {
    throw new Error('標準プレビュー用の編集データを取得できません。');
  }
  const classesById = new Map(editorState.classes.map((item) => [item.id, item]));
  const parentByChild = new Map(editorState.relations.map(({ child, parent }) => [child, parent]));
  const labelKey = (value) => String(value || '').normalize('NFKC').trim().toLocaleLowerCase('ja-JP');
  const proposalIdPrefix = `instance-move-${Date.now().toString(36)}`;
  const topRefs = new Map();
  const terminalRefs = new Map();
  const moveOperations = [];
  const additionTargets = new Set();
  let temporaryIndex = 0;

  const findUniqueClass = (type, label, parentId = null) => {
    const key = labelKey(label);
    const matches = editorState.classes.filter((item) => item.type === type
      && labelKey(item.label) === key
      && (type === 'top' ? !parentByChild.has(item.id) : parentByChild.get(item.id) === parentId));
    if (matches.length > 1) throw new Error(`同名の${type === 'top' ? 'トップ' : 'クラス'}が複数あるため、移動先を安全に特定できません: ${label}`);
    return matches[0] || null;
  };

  for (const assignment of source.assignments) {
    if (assignment.decision !== 'move') continue;
    const instance = classesById.get(assignment.instanceId);
    if (!instance || instance.type !== 'class'
      || labelKey(instance.label) !== labelKey(assignment.instanceLabel)) {
      throw new Error(`編集データ内でインスタンスを照合できません: ${assignment.instanceLabel || assignment.instanceId || 'ID不明'}`);
    }
    if (!String(assignment.upperClass || '').trim() || !String(assignment.terminalClass || '').trim()) {
      throw new Error(`移動先クラス名が不足しています: ${assignment.instanceLabel}`);
    }
    const topKey = labelKey(assignment.upperClass);
    let topRef = topRefs.get(topKey);
    if (!topRef) {
      const existingTop = assignment.upperClass === '未分類' ? null : findUniqueClass('top', assignment.upperClass);
      if (existingTop) topRef = { id: existingTop.id, temporary: false, label: assignment.upperClass };
      else {
        const temporaryId = `${proposalIdPrefix}/top-${++temporaryIndex}`;
        topRef = { id: temporaryId, temporary: true, label: assignment.upperClass,
          additionOperation: { type: 'addClass', classType: 'top', temporaryId, label: assignment.upperClass, parentId: null } };
      }
      topRefs.set(topKey, topRef);
    }
    const terminalKey = JSON.stringify([topKey, labelKey(assignment.terminalClass)]);
    let terminalRef = terminalRefs.get(terminalKey);
    if (!terminalRef) {
      const existingTerminal = topRef.temporary ? null
        : findUniqueClass('middle', assignment.terminalClass, topRef.id);
      if (existingTerminal) terminalRef = { id: existingTerminal.id, temporary: false,
        upperClass: assignment.upperClass, terminalClass: assignment.terminalClass };
      else {
        const temporaryId = `${proposalIdPrefix}/class-${++temporaryIndex}`;
        terminalRef = { id: temporaryId, temporary: true,
          upperClass: assignment.upperClass, terminalClass: assignment.terminalClass,
          additionOperation: { type: 'addClass', classType: 'middle', temporaryId, label: assignment.terminalClass, parentId: topRef.id } };
      }
      terminalRefs.set(terminalKey, terminalRef);
    }
    if (additionTargets.has(instance.id)) throw new Error(`同じインスタンスに複数の移動先があります: ${assignment.instanceLabel}`);
    additionTargets.add(instance.id);
    moveOperations.push({ type: 'moveClass', classId: instance.id, destinationId: terminalRef.id });
  }

  if (moveOperations.length !== source.moveCount) {
    throw new Error(`移動候補の件数が一致しません（案${source.moveCount}件・編集データ照合${moveOperations.length}件）。`);
  }

  const stableState = {
    classes: editorState.classes.map(({ id, type, label }) => ({ id, type, label })),
    relations: editorState.relations.map(({ child, parent }) => ({ child, parent }))
  };
  const baseFingerprint = JSON.stringify(stableState);
  const baseDataHash = await previewHost.getCurrentDataHash();
  const proposalItems = [];
  const structureProposalIds = [];
  const addProposal = (title, summary, operations, stage, dependencies = [], reorganizationPairId = null) => {
    const id = `${proposalIdPrefix}-${proposalItems.length + 1}`;
    const proposal = {
      id,
      title,
      summary,
      reason: '決定済みの上位クラス構造と、インスタンスのラベルに基づく移動案です。',
      uncertainties: [],
      questions: [],
      operations
    };
    const item = {
      type: 'proposal',
      proposal,
      status: dependencies.length ? 'waiting_structure' : 'pending',
      stage,
      baseFingerprint,
      baseDataHash,
      availableIds: [...classesById.keys()],
      ...(dependencies.length ? {
        structureDependencyId: dependencies[dependencies.length - 1],
        structureGateIds: dependencies
      } : {}),
      ...(reorganizationPairId ? { reorganizationPairId } : {})
    };
    proposalItems.push(item);
    return id;
  };

  const terminalRefById = new Map([...terminalRefs.values()].map((item) => [item.id, item]));
  const movesByDestination = new Map();
  for (const operation of moveOperations) {
    const destination = terminalRefById.get(operation.destinationId);
    if (!destination) throw new Error('移動先のクラス名を特定できません。標準プレビューへの変換を中止しました。');
    if (!movesByDestination.has(operation.destinationId)) movesByDestination.set(operation.destinationId, { destination, operations: [] });
    movesByDestination.get(operation.destinationId).operations.push(operation);
  }
  const orderedMoveGroups = [...movesByDestination.values()].sort((left, right) =>
    left.destination.upperClass.localeCompare(right.destination.upperClass, 'ja')
    || left.destination.terminalClass.localeCompare(right.destination.terminalClass, 'ja'));
  const structureProposalByTemporaryId = new Map();
  for (const [groupIndex, group] of orderedMoveGroups.entries()) {
    const topRef = topRefs.get(labelKey(group.destination.upperClass));
    const structureOperations = [];
    if (topRef?.temporary && !structureProposalByTemporaryId.has(topRef.id)) {
      structureOperations.push(topRef.additionOperation);
    }
    if (group.destination.temporary && !structureProposalByTemporaryId.has(group.destination.id)) {
      structureOperations.push(group.destination.additionOperation);
    }
    const localTemporaryIds = new Set(structureOperations.map((operation) => operation.temporaryId));
    const structureDependencies = new Set(structureOperations
      .map((operation) => structureProposalByTemporaryId.get(operation.parentId))
      .filter((id) => id && !localTemporaryIds.has(id)));
    const pairId = structureOperations.length ? `${proposalIdPrefix}-pair-${groupIndex + 1}` : null;
    let structureProposalId = null;
    if (structureOperations.length) {
      const title = `${group.destination.upperClass} › ${group.destination.terminalClass}`;
      structureProposalId = addProposal(`${title}（構造）`, `移動先のトップ・クラスを追加します（${structureOperations.length}件）。`,
        structureOperations, 'structure', [...structureDependencies], pairId);
      structureProposalIds.push(structureProposalId);
      structureOperations.forEach((operation) => structureProposalByTemporaryId.set(operation.temporaryId, structureProposalId));
    }
    const batchCount = Math.ceil(group.operations.length / 100);
    for (let start = 0; start < group.operations.length; start += 100) {
      const batch = group.operations.slice(start, start + 100);
      const batchNumber = Math.floor(start / 100) + 1;
      const suffix = batchCount > 1 ? ` ${batchNumber}/${batchCount}` : '';
      const dependencies = structureProposalId ? [structureProposalId] : [];
      const movementPairId = start === 0 ? pairId : null;
      addProposal(`${group.destination.upperClass} › ${group.destination.terminalClass}（移動）${suffix}`,
        `このクラスへインスタンス${batch.length}件を移動します。`, batch, 'movement', dependencies, movementPairId);
    }
  }

  const targetReviews = source.assignments.map((assignment) => ({
    targetId: assignment.instanceId,
    targetLabel: assignment.instanceLabel,
    disposition: assignment.decision === 'move' ? 'move' : 'hold',
    ...(assignment.decision === 'move'
      ? { destinationLabel: `${assignment.upperClass} › ${assignment.terminalClass}` }
      : { reason: assignment.reason || '移動先を特定できませんでした。' })
  }));
  return {
    status: 'proposal_review',
    message: result.message || `決定済みの構造に基づき、インスタンス${source.instanceCount}件の移動案を作成しました。データには適用していません。`,
    proposals: proposalItems,
    alternativeGroups: [],
    targetReviews
  };
}

function markInstanceUpperClassStructureDecided() {
  const article = latestInstanceUpperClassStructureArticle;
  if (article) {
    article.classList.add('is-decided');
    const count = article.querySelector('.ai-structure-plan-count');
    if (count) count.textContent = `${count.textContent}・決定済み`;
    const intro = article.querySelector('.ai-structure-plan-intro');
    if (intro) intro.textContent = 'この上位クラス構造案を決定しました。インスタンスの移動やデータ変更は行っていません。';
    article.querySelectorAll('.ai-structure-plan-exclude').forEach((button) => { button.hidden = true; });
    article.querySelectorAll('.ai-structure-plan-decision').forEach((button) => {
      button.disabled = true;
      button.textContent = '移動案を作成しました';
    });
  }
  latestInstanceUpperClassStructure = null;
  composer?.setExamples(INSTANCE_MOVE_PROMPT_EXAMPLES);
}

function appendReorganizationStructureCard(result) {
  const items = result?.pendingInteraction?.structureItems || [];
  clearPendingStructureSelection();
  pendingStructureNodeSelectionWorkId = result?.workId || null;
  pendingStructureSelectionSourceIds = getCurrentSelectionRoots();
  setStructureReviewPromptExamples(true);
  const itemByKey = new Map(items.filter((item) => item?.key).map((item) => [item.key, item]));
  const childrenByKey = new Map();
  const roots = [];
  for (const item of items) {
    const parent = item?.parentKey && itemByKey.has(item.parentKey) ? item.parentKey : null;
    if (!parent) {
      roots.push(item);
      continue;
    }
    if (!childrenByKey.has(parent)) childrenByKey.set(parent, []);
    childrenByKey.get(parent).push(item);
  }
  const article = document.createElement('article');
  article.className = 'ai-message ai-structure-plan-message';
  article.setAttribute('aria-label', '再編後のクラス構造案');
  const header = document.createElement('header');
  header.className = 'ai-structure-plan-header';
  const headingWrap = document.createElement('div');
  const eyebrow = document.createElement('span');
  eyebrow.className = 'ai-structure-plan-eyebrow';
  eyebrow.textContent = '構造案';
  const heading = document.createElement('h3');
  heading.className = 'ai-structure-plan-heading';
  heading.textContent = '再編後のクラス構造';
  headingWrap.append(eyebrow, heading);
  const count = document.createElement('span');
  count.className = 'ai-structure-plan-count';
  count.textContent = `${items.filter((item) => !item.readOnly).length}件`;
  header.append(headingWrap, count);
  const intro = document.createElement('p');
  intro.className = 'ai-structure-plan-intro';
  intro.textContent = '「構造案から削除」を押すと、その項目を構造案から除外します。除外した項目は「構造案に戻す」から復元できます。';
  const auditDetails = createClassAuditDetails(result?.checkpoint?.pagedReorganization?.classAudit);
  const list = document.createElement('ul');
  list.className = 'ai-structure-plan-tree';
  list.setAttribute('aria-label', '上位クラスと中間クラスの構造');
  const buildTreeNode = (item) => {
    const card = document.createElement('li');
    card.className = `ai-structure-plan-node${item.readOnly ? ' is-context' : ''}`;
    const itemHeader = document.createElement('div');
    itemHeader.className = 'ai-structure-plan-item-header';
    const name = document.createElement('strong');
    name.className = 'ai-structure-plan-name';
    name.textContent = item.label || '名称未設定';
    const originalLabel = String(item.label || '').trim();
    let labelInput = null;
    let editLabelButton = null;
    let labelValidation = null;
    if (!item.readOnly && String(item.kind || '').startsWith('新設')) {
      labelInput = document.createElement('input');
      labelInput.type = 'text';
      labelInput.className = 'ai-structure-plan-label-input';
      labelInput.value = item.label || '';
      labelInput.maxLength = 160;
      labelInput.hidden = true;
      labelInput.setAttribute('aria-label', `新設クラス「${item.label || '名称未設定'}」のラベル`);
      labelValidation = document.createElement('span');
      labelValidation.className = 'ai-structure-plan-label-validation';
      labelValidation.setAttribute('role', 'status');
      labelValidation.hidden = true;
      editLabelButton = document.createElement('button');
      editLabelButton.type = 'button';
      editLabelButton.className = 'ai-structure-plan-edit-label';
      editLabelButton.textContent = '名称を編集';
      editLabelButton.setAttribute('aria-label', `新設クラス「${item.label || '名称未設定'}」の名称を編集`);
      editLabelButton.addEventListener('click', () => {
        labelInput.hidden = false;
        editLabelButton.hidden = true;
        name.hidden = true;
        labelInput.focus();
        labelInput.select();
      });
      const commitLabel = () => {
        const label = labelInput.value.trim();
        if (!label) {
          labelValidation.textContent = '名称を入力してください。';
          labelValidation.hidden = false;
          labelInput.value = item.label || '';
          name.textContent = item.label || '名称未設定';
          name.hidden = false;
          labelInput.hidden = true;
          editLabelButton.hidden = false;
          return;
        }
        item.label = label;
        name.textContent = label;
        name.hidden = false;
        labelInput.hidden = true;
        editLabelButton.hidden = false;
        labelValidation.textContent = '名称を反映しました。';
        labelValidation.hidden = false;
      };
      labelInput.addEventListener('blur', commitLabel);
      labelInput.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        commitLabel();
      });
    }
    const kind = document.createElement('span');
    kind.className = `ai-structure-plan-kind${String(item.kind || '').startsWith('新設') ? ' is-new' : ''}`;
    kind.textContent = item.kind || '分類先';
    const children = childrenByKey.get(item.key) || [];
    let childList = null;
    let toggle = null;
    if (children.length) {
      toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'ai-structure-plan-toggle';
      toggle.textContent = '−';
      toggle.setAttribute('aria-label', `${item.label || '名称未設定'}の下位クラスを折りたたむ`);
      toggle.setAttribute('aria-expanded', 'true');
    }
    let excludeButton = null;
    if (!item.readOnly) {
      excludeButton = document.createElement('button');
      excludeButton.type = 'button';
      excludeButton.className = 'ai-structure-plan-exclude';
      const updateExcludedState = () => {
        const excluded = pendingExcludedStructureNodeIds.has(item.selectionId);
        card.classList.toggle('is-excluded', excluded);
        excludeButton.textContent = excluded ? '構造案に戻す' : '構造案から削除';
        excludeButton.setAttribute('aria-pressed', String(excluded));
      };
      excludeButton.addEventListener('click', () => {
        const excluded = pendingExcludedStructureNodeIds.has(item.selectionId);
        if (excluded) pendingExcludedStructureNodeIds.delete(item.selectionId);
        else pendingExcludedStructureNodeIds.add(item.selectionId);
        updateExcludedState();
      });
      updateExcludedState();
    }
    labelInput?.addEventListener('input', () => {
      const label = labelInput.value.trim();
      const edited = label !== originalLabel;
      name.textContent = label || '名称未設定';
      pendingStructureNodeSelection.set(item.key, {
        key: item.key, id: item.selectionId, label, kind: item.kind || '', criteria: item.criteria || '',
        ...(edited ? { directLabelOverride: true } : {})
      });
    });
    const childCount = document.createElement('span');
    childCount.className = 'ai-structure-plan-child-count';
    childCount.textContent = children.length ? `下位 ${children.length}件` : '';
    if (toggle) itemHeader.append(toggle);
    if (excludeButton) itemHeader.append(excludeButton);
    itemHeader.append(name);
    if (editLabelButton) itemHeader.append(editLabelButton);
    itemHeader.append(kind, childCount);
    const content = document.createElement('div');
    content.className = 'ai-structure-plan-node-content';
    content.append(itemHeader);
    if (labelInput) content.append(labelInput);
    if (labelValidation) content.append(labelValidation);
    if (item.criteria && (!item.readOnly || item.kind === '情報')) {
      const criteria = document.createElement('p');
      criteria.className = 'ai-structure-plan-criteria-text';
      criteria.textContent = item.criteria;
      content.append(criteria);
    }
    card.append(content);
    if (children.length) {
      childList = document.createElement('ul');
      childList.className = 'ai-structure-plan-children';
      childList.id = `structure-children-${encodeURIComponent(item.key)}`;
      toggle.setAttribute('aria-controls', childList.id);
      toggle.addEventListener('click', () => {
        const expanded = toggle.getAttribute('aria-expanded') === 'true';
        toggle.setAttribute('aria-expanded', String(!expanded));
        toggle.textContent = expanded ? '+' : '−';
        toggle.setAttribute('aria-label', `${item.label || '名称未設定'}の下位クラスを${expanded ? '展開' : '折りたたむ'}`);
        childList.hidden = expanded;
      });
      children.forEach((child) => childList.append(buildTreeNode(child)));
      card.append(childList);
    }
    return card;
  };
  roots.forEach((root) => list.append(buildTreeNode(root)));
  article.append(header, intro);
  if (auditDetails) article.append(auditDetails);
  article.append(list);
  composer.setPlaceholder('例：「この構造案で続ける」／「編集したラベルで再計画」');
  messages.append(article);
  messages.scrollTop = messages.scrollHeight;
  return article;
}

function renderProcessingStatus({ announce = false } = {}) {
  status.replaceChildren();
  status.setAttribute('aria-live', announce ? 'polite' : 'off');
  if (processingStatusText) {
    const spinner = document.createElement('span');
    spinner.className = 'ai-progress-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    const elapsed = formatElapsedDuration(getMonotonicTime() - processingStartedAt);
    label.textContent = `${processingStatusText.replace(/…+$/u, '')}… (${elapsed})`;
    status.append(spinner, label);
  }
  status.classList.toggle('is-progress-bubble', Boolean(processingStatusText));
  if (processingStatusText) {
    messages.append(status);
    messages.scrollTop = messages.scrollHeight;
  }
}

function showProcessingStage(type, plan, toolName) {
  const stageLabels = window.appMode === 'instance'
    ? { ...PROCESSING_STAGE_LABELS, ...INSTANCE_PROCESSING_STAGE_LABELS }
    : PROCESSING_STAGE_LABELS;
  const label = type === 'tool_call'
    ? TOOL_PROGRESS_LABELS[toolName] || stageLabels[type]
    : stageLabels[type];
  if (!label) return;
  processingStatusText = label;
  renderProcessingStatus({ announce: true });
}

async function handleProgressEvent({ type, plan, toolName, text } = {}) {
  if (type === 'work_introduction') {
    const introduction = String(text || plan?.reply || '').trim();
    if (introduction && introduction.length <= 600) {
      await appendAssistantMessage(introduction);
    }
    return;
  }
  showProcessingStage(type, plan, toolName);
}

function setStatusMessage(text) {
  status.textContent = text || '';
  status.setAttribute('aria-live', 'polite');
  if (text) messages.append(status);
}

function finishProgressIndicator() {
  processingStatusText = '';
  processingStartedAt = 0;
  if (processingTimer !== null) {
    clearInterval(processingTimer);
    processingTimer = null;
  }
  status.textContent = '';
  status.setAttribute('aria-live', 'polite');
  status.classList.remove('is-progress-bubble');
  messages.querySelectorAll('.ai-progress-message').forEach((message) => message.remove());
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && processingStatusText) renderProcessingStatus();
});

async function appendProposalMessage(result, elapsed = '') {
  const article = document.createElement('article');
  article.className = 'ai-message';
  const body = document.createElement('div');
  body.className = 'ai-message-body';
  article.append(body);
  messages.append(article);
  try {
    if (result.conversationReply) {
      await appendParagraphsSequentially(body, result.conversationReply);
    }
    const isPagedReorganization = Boolean(result?.checkpoint?.pagedReorganization);
    const renderMeasurement = isPagedReorganization ? startReorganizationMeasurement(conversation?.id) : null;
    await proposalResponseView.render(result, body, appendParagraphsSequentially);
    const auditDetails = createClassAuditDetails(result?.checkpoint?.pagedReorganization?.classAudit);
    if (auditDetails) body.append(auditDetails);
    if (renderMeasurement) {
      const nextFrame = () => new Promise((resolve) => {
        if (typeof globalThis.requestAnimationFrame === 'function') globalThis.requestAnimationFrame(() => resolve());
        else globalThis.setTimeout(resolve, 0);
      });
      await nextFrame();
      await nextFrame();
      reportReorganizationMeasurement('proposal_render_after_frame', renderMeasurement, {
        targetCount: result.targetReviews?.length || 0,
        proposalCount: result.proposals?.length || 0,
        renderedNodeCount: body.querySelectorAll('*').length
      });
    }
  } catch (error) {
    article.remove();
    throw error;
  }
  if (elapsed) {
    const duration = document.createElement('small');
    duration.className = 'ai-message-time';
    duration.textContent = `(${elapsed})`;
    body.append(duration);
  }
  messages.scrollTop = messages.scrollHeight;
  return article;
}

function showResult(result) {
  const includeConversationReply = (text) => [result?.conversationReply, text].filter(Boolean).join('\n\n');
  if (result?.status === 'responded') return result.message;
  if (result?.status === 'needs_clarification') return includeConversationReply(result.questions.map((item) => typeof item === 'string' ? item : item.text || item.question || JSON.stringify(item)).join('\n'));
  if (result?.status === 'unsupported') return includeConversationReply(formatUnsupportedParts(result.unsupportedParts, {
    heading: 'この依頼で対応できない内容'
  }) || 'この相談はまだ扱えません。対応可能な操作を指定してください。');
  if (result?.status === 'scope_blocked') return includeConversationReply('変更対象が選択範囲内に定まらないため、変更案を作成しませんでした。対象を選択し、選択範囲内で行う変更を依頼してください。');
  if (result?.status === 'completed') return includeConversationReply(result.message || '評価の結果、変更案はありません。');
  if (result?.status === 'awaiting_user') return includeConversationReply(
    result.pendingInteraction?.question || '変更案を作成できませんでした。対象や依頼を具体化してください。'
  );
  if (result?.status === 'proposal_review') return formatProposalResponse(result);
  if (result?.status === 'stale') return includeConversationReply(result.message || '依頼を処理している間に編集データが変わったため、変更案の作成を止めました。最新状態で依頼し直してください。');
  if (result?.status === 'invalid_turn_plan') return `AIの計画を検証できませんでした。${(result.errors || []).join(' ')}`;
  return result?.message || '応答を処理できませんでした。';
}

async function newConsultation() {
  if (busy) return;
  finishProgressIndicator();
  latestInstanceUpperClassStructure = null;
  latestInstanceUpperClassStructureArticle = null;
  composer?.setExamples(configuredPromptExamples);
  conversation = await runtime.repositories.conversation.create();
  messages.replaceChildren(status);
  composer.setAssistantReply(false);
  status.textContent = '';
  composer.focus();
}

async function clearSavedChatSession() {
  try {
    sessionStorage.removeItem('classEditorChatNextConversations-v1');
    sessionStorage.removeItem('classEditorChatNextWorkState-v1');
  } catch { /* Start with an empty chat even when session storage is unavailable. */ }
  const workStorage = createBrowserIndexedDbKeyValueStore();
  await workStorage.remove(getBrowserWorkStateStorageKey());
  await workStorage.remove('classEditorChatNextWorkState-v1');
}

function cancelRequest() {
  if (!busy || !activeController) return;
  const request = activeRequestText;
  activeController.abort();
  activeController = null;
  activeRequestText = '';
  clearPendingStructureSelection();
  setStructureReviewPromptExamples(false);
  composer.restoreInput(request);
  finishProgressIndicator();
  setStatusMessage('処理を中止しました。依頼文を入力欄に戻しました。');
  status.classList.remove('is-progress-bubble');
}

async function sendMessage(message, {
  showUserMessage = true,
  instanceUpperStructureAction = null,
  proposalCard = null
} = {}) {
  errorReporter.setToolSummary(null);
  const requestsInstanceUpperStructureDecision = window.appMode === 'instance'
    && instanceUpperStructureAction === 'decide'
    && proposalCard === latestInstanceUpperClassStructureArticle
    && Array.isArray(latestInstanceUpperClassStructure?.upperClasses)
    && latestInstanceUpperClassStructure.upperClasses.length > 0;
  const mentionsStructureDecision = window.appMode === 'instance'
    && /^(?:(?:この|その)?(?:上位クラス)?(?:構造)?案?を?)(?:で)?(?:決定|確定)(?:する|します|しました)?[。.!！]*$/u.test(message.normalize('NFKC').trim());
  const requestsInstanceUpperStructure = window.appMode === 'instance'
    && /上位クラス/u.test(message)
    && /(?:提案|案|作成|構造|まとめ|整理|移動先)/u.test(message);
  const selectedInstanceIds = window.classEditorAI?.selectionSnapshot?.instances || [];
  if (showUserMessage && requestsInstanceUpperStructure && selectedInstanceIds.length === 0
    && !latestInstanceUpperClassStructure?.upperClasses?.length
    && !requestsInstanceUpperStructureDecision && !mentionsStructureDecision) {
    appendMessage('user', message);
    appendMessage('assistant', '上位クラス構造案の対象となるインスタンスが選択されていません。階層ツリーで対象のインスタンス行をクリックし、選択件数が表示されたことを確認してから、もう一度依頼してください。');
    messages.scrollTop = messages.scrollHeight;
    return;
  }
  const structureDecision = /(?:この構造案で続ける|この案で進める|構造案を承認|このまま進める|移動案を作成する|はい、?進める|進めてください|再編を中止|中止する|キャンセル|やめる|いいえ、?中止)/u.test(message);
  const hasDirectLabelOverrides = [...pendingStructureNodeSelection.values()]
    .some((node) => node?.directLabelOverride === true && String(node.label || '').trim());
  const requestsStructureLabelRevision = /(?:ラベル|名称|名前).{0,40}(?:修正|直し|変更|変え|調整|見直し|別の名前|して|ください)|(?:修正|直し|変更|変え|調整|見直し).{0,40}(?:ラベル|名称|名前)/u.test(message);
  const directStructureLabelAction = hasDirectLabelOverrides
    ? (/(?:この構造案で続ける|この案で進める|構造案を承認|このまま進める|移動案を作成する)/u.test(message)
      ? 'continue'
      : (/(?:編集したラベル|ラベル).*(?:再計画|再編し直|作り直)|(?:再計画|再編し直|作り直).*(?:編集したラベル|ラベル)/u.test(message)
        || requestsStructureLabelRevision ? 'replan' : null))
    : (requestsStructureLabelRevision ? 'replan' : null);
  const directStructureLabelReplan = directStructureLabelAction !== null;
  const currentSelectionRoots = getCurrentSelectionRoots();
  if (pendingStructureNodeSelectionWorkId
    && JSON.stringify(currentSelectionRoots) !== JSON.stringify(pendingStructureSelectionSourceIds)) {
    clearPendingStructureSelection();
  }
  const selectedStructureNodes = structureDecision && !directStructureLabelReplan
    ? [] : [...pendingStructureNodeSelection.values()];
  const turnMessage = message;
  const maxInputCharacters = runtime?.apiPreferencesRepository.read().maxInputCharacters;
  const inputCharacters = countInputCharacters(turnMessage);
  if (maxInputCharacters && inputCharacters > maxInputCharacters) {
    setStatusMessage(`依頼文が設定上限を超えています（${inputCharacters}/${maxInputCharacters}文字）。短くするか、AIチャット設定の上限を調整してください。`);
    composer.focus();
    return;
  }
  if (!keyInput.value.trim()) {
    setStatusMessage('AIチャット設定からAPIキーを入力してください。');
    settingsDialog.showModal();
    keyInput.focus();
    return;
  }
  const requestStartedAt = getMonotonicTime();
  activeRequestText = message;
  activeController = new AbortController();
  const signal = activeController.signal;
  composer.setBusy(true);
  busy = true;
  status.classList.remove('is-error');
  status.classList.remove('is-progress-bubble');
  status.textContent = '';
  composer.clearInput();
  if (showUserMessage) appendMessage('user', message);
  processingStatusText = '依頼内容・対象範囲の確認中';
  processingStartedAt = getMonotonicTime();
  messages.append(status);
  renderProcessingStatus({ announce: true });
  processingTimer = setInterval(() => renderProcessingStatus(), 1000);
  let followupQuestions = null;
  let waitingStatusText = '';
  globalThis.__chatNextReorganizationPerformanceDiagnostics?.setConversationKey?.(conversation?.id);
  try {
    const referenceHierarchy = fullGraphScope.getAttribute('aria-checked') === 'true';
    const selectedIds = window.classEditorAI?.selectedIds || [];
    const selectedRoots = window.classEditorAI?.getScopedState?.(selectedIds)?.selectionRoots || selectedIds;
    const scopeSnapshot = editorContext.createSnapshot({
      message,
      referenceHierarchy: false,
      selectedIds: selectedRoots,
      explicitlySelectedIds: selectedIds
    });
    const expandedScopeSnapshot = referenceHierarchy
      ? editorContext.createSnapshot({
        message,
        referenceHierarchy: true,
        selectedIds: scopeSnapshot.selectedIds,
        explicitlySelectedIds: scopeSnapshot.scope.explicitlySelectedIds,
        additionalReferenceIds: scopeSnapshot.referenceIds
      })
      : null;
    const activeWork = (await runtime.repositories.work.list({ conversationId: conversation.id }))
      .find((work) => ['running', 'awaiting_user', 'interrupted', 'proposal_review'].includes(work.status));
    const activeWorkId = activeWork?.id || null;
    await runtime.repositories.conversation.appendMessage({
      conversationId: conversation.id, role: 'user', text: message, workId: activeWorkId
    });
    const result = await runtime.app.handleTurn({
        conversationId: conversation.id,
        message: turnMessage,
        signal,
        uiSnapshot: {
          selectedIds: scopeSnapshot.selectedIds,
          referenceParents: fullGraphScope.getAttribute('aria-checked') === 'true',
          referenceIntermediate: fullGraphScope.getAttribute('aria-checked') === 'true',
          scopeContext: scopeSnapshot.context,
          scopeSnapshot,
          expandedScopeSnapshot,
          selectedStructureNodes,
          instanceUpperClassStructureDecisionAction: requestsInstanceUpperStructureDecision,
          previousInstanceUpperClassStructure: latestInstanceUpperClassStructure?.upperClasses?.length
            ? latestInstanceUpperClassStructure : null,
          excludedStructureNodeIds: structureDecision ? [...pendingExcludedStructureNodeIds] : [],
          directStructureLabelReplan,
          directStructureLabelAction
        },
        onProgress: handleProgressEvent
      });
    if (result?.status === 'cancelled' || result?.status === 'completed' || result?.status === 'stale') {
      clearPendingStructureSelection();
      setStructureReviewPromptExamples(false);
    } else if (result?.status !== 'failed' && !result?.pendingWorkPreserved) {
      clearPendingStructureSelection();
    }
    if (result?.status === 'awaiting_user'
      && result.pendingInteraction?.id === 'reorganization-structure-approval') {
      setStructureReviewPromptExamples(true);
    } else if (result?.status !== 'failed' && !result?.pendingWorkPreserved) {
      setStructureReviewPromptExamples(false);
    }
    if (result?.status === 'awaiting_user') {
      waitingStatusText = result.pendingInteraction?.id === 'reorganization-structure-approval'
        ? '構造案の確認待ち：入力欄から修正内容、続行、または中止を指示してください。'
        : '確認待ち：回答を入力して作業を続けてください。';
    } else if (result?.status === 'proposal_review') {
      waitingStatusText = '変更案の確認待ち：プレビューで内容を確認してください。';
    }
    if (result?.persistenceWarning) {
      result.message = [result.message, result.persistenceWarning].filter(Boolean).join('\n\n');
    }
    if (result?.status === 'failed' || result?.status === 'invalid_turn_plan') {
      console.error('[AIチャットの処理エラー]', {
        status: result.status,
        code: result.errorCode || result.status,
        message: result.message || '',
        details: result.details || result.errors || undefined
      });
    }
    const answer = showResult(result);
    const elapsed = formatElapsedDuration(getMonotonicTime() - requestStartedAt);
    processingStatusText = '回答文を表示中';
    renderProcessingStatus({ announce: true });
    if (result?.status === 'proposal_review'
      || (result?.status === 'completed' && result.targetReviews?.length)) {
      await appendProposalMessage(result, elapsed);
    }
    else if (result?.instanceUpperClassStructureProposal) {
      appendInstanceUpperClassStructureProposal(result);
    } else if (result?.instanceUpperClassMoveProposal) {
      const proposalReview = await buildInstanceUpperClassMoveReview(result);
      if (result?.instanceUpperClassStructureDecision) markInstanceUpperClassStructureDecided();
      await appendProposalMessage(proposalReview, elapsed);
    } else if (result?.status === 'awaiting_user'
      && result.pendingInteraction?.id === 'reorganization-structure-approval') {
      appendReorganizationStructureCard(result);
    } else await appendAssistantMessage(answer, elapsed);
    finishProgressIndicator();
    if (result?.status === 'needs_clarification') {
      followupQuestions = (result.questions || []).map((question, index) => typeof question === 'string'
        ? { id: `clarification-${index + 1}`, text: question, options: [] }
        : {
          ...question,
          id: typeof question?.id === 'string' && question.id ? question.id : `clarification-${index + 1}`,
          text: String(question?.text || question?.question || ''),
          options: Array.isArray(question?.options) ? question.options : []
        });
    }
    if (result?.status === 'awaiting_user' && result.pendingInteraction?.question
      && result.pendingInteraction?.id !== 'reorganization-structure-approval') {
      const question = result.pendingInteraction.question;
      const wantsHierarchyReference = !fullGraphScope || fullGraphScope.getAttribute('aria-checked') !== 'true'
        ? /参照スイッチをON|選択範囲外のクラス参照/u.test(question) : false;
      followupQuestions = [{
        id: result.pendingInteraction.id || 'pending-answer',
        text: question,
        options: wantsHierarchyReference
          ? [{ id: 'enable-hierarchy-reference', label: '上位・中間クラスを参照して続ける（変更対象は広げません）' }]
          : (result.pendingInteraction.options || []).map((label, index) => ({ id: `pending-option-${index + 1}`, label }))
      }];
    }
    if (result?.status === 'proposal_review' && Array.isArray(result.proposals) && result.proposals.length) {
      if (result.workId) attachBatchCheckpoint(result.proposals, result.workId);
    }
    await runtime.repositories.conversation.appendMessage({
      conversationId: conversation.id, role: 'assistant', text: answer, workId: result?.workId || activeWorkId
    });
    composer.setAssistantReply(true);
    if (result?.status === 'awaiting_user'
      && result.pendingInteraction?.id === 'reorganization-structure-approval') {
      composer.setPlaceholder('例：選択したクラスを分けて。続ける場合は「この構造案で続ける」と入力');
    } else if (result?.instanceUpperClassStructureProposal) {
      composer.setPlaceholder('例：「この構造案の○○を二つに分けて」「この案で決定」');
    } else if (result?.instanceUpperClassStructureDecision) {
      composer.setPlaceholder('移動案を確認してください。ここではデータに適用されていません。');
    }
    status.textContent = '';
  } catch (error) {
    if (error?.name !== 'AbortError') {
      finishProgressIndicator();
      setStatusMessage(error?.message || 'AIへの送信に失敗しました。');
      status.classList.remove('is-progress-bubble');
      status.classList.add('is-error');
      errorReporter.report(error, 'AIチャット 送信');
    }
  } finally {
    globalThis.__chatNextReorganizationPerformanceDiagnostics?.setConversationKey?.(null);
    finishProgressIndicator();
    activeController = null;
    activeRequestText = '';
    busy = false;
    composer.setBusy(false);
    composer.focus();
    if (waitingStatusText) setStatusMessage(waitingStatusText);
  }
  if (followupQuestions?.length) {
    void questionView.ask(followupQuestions).then((answers) => {
      if (!answers?.length) return;
      const acceptsParentReference = answers.some((answer) => {
        const question = followupQuestions.find((item) => item.id === answer.questionId);
        return /親クラス|上位・中間クラス/u.test(question?.text || '') && /はい|参照する|含める/u.test(answer.text || '');
      });
      if (acceptsParentReference && fullGraphScope.getAttribute('aria-checked') !== 'true') fullGraphScope.click();
      if (answers.some((answer) => answer.optionId === 'enable-hierarchy-reference')
        && fullGraphScope.getAttribute('aria-checked') !== 'true') fullGraphScope.click();
      const answerText = answers.map((answer) => {
        const question = followupQuestions.find((item) => item.id === answer.questionId);
        return `${question?.text || '確認事項'}\n回答: ${answer.text}`;
      }).join('\n\n');
      void sendMessage(answerText, { showUserMessage: false });
    }).catch((error) => errorReporter.report(error, 'AIチャット 確認質問'));
  }
}

async function start() {
  await clearSavedChatSession();
  const configResponse = await fetch('web/data/config/ai-models.json', { cache: 'no-store' });
  if (!configResponse.ok) throw new Error('モデル設定ファイルを読み込めません。');
  const modelConfig = await configResponse.json();
  if (!Array.isArray(modelConfig.models) || !modelConfig.models.length) throw new Error('モデル設定ファイルの形式が正しくありません。');
  let examples = window.appMode === 'instance' ? INSTANCE_STRUCTURE_PROMPT_EXAMPLES : DEFAULT_PROMPT_EXAMPLES;
  try {
    const response = await fetch('web/data/config/ai-prompt-examples.json', { cache: 'no-store' });
    if (response.ok && window.appMode !== 'instance') {
      const configuredExamples = await response.json();
      if (Array.isArray(configuredExamples)) examples = configuredExamples;
    }
  } catch { /* Use the built-in examples when configuration cannot be loaded. */ }
  configuredPromptExamples = examples;
  let savedPreferences = {};
  try { savedPreferences = JSON.parse(localStorage.getItem('classEditorChatNextApiPreferences-v1') || '{}'); } catch { /* Use the configured model when browser storage is unavailable. */ }
  modelSelect.replaceChildren(...modelConfig.models.map((model) => {
    const option = document.createElement('option');
    option.value = model.id;
    option.textContent = model.label || model.id;
    option.title = model.description || '';
    return option;
  }));
  modelSelect.value = modelConfig.models.some((model) => model.id === savedPreferences.model) ? savedPreferences.model : modelConfig.defaultModel;
  if (Number.isSafeInteger(savedPreferences.maxInputCharacters) && savedPreferences.maxInputCharacters > 0) {
    maxInputCharactersInput.value = String(savedPreferences.maxInputCharacters);
  } else if (savedPreferences.maxInputCharacters === undefined) {
    maxInputCharactersInput.value = '1200';
  }
  const updateModelLabel = () => {
    const selected = modelConfig.models.find((model) => model.id === modelSelect.value);
    currentModel.textContent = selected ? `使用モデル：${selected.label || selected.id}` : 'モデル未選択';
    currentModel.title = selected?.description || '';
    modelDescription.textContent = selected?.description || '選択したモデルを次の依頼から使用します。';
  };
  updateModelLabel();
  const updateApiGuidance = () => {
    const hasKey = Boolean(keyInput.value.trim());
    keyGuidance.hidden = hasKey;
    testConnectionButton.disabled = !hasKey || !modelSelect.value;
    if (hasKey && settingsStatus.textContent.startsWith('APIキーを入力')) settingsStatus.textContent = '';
  };
  keyInput.addEventListener('input', updateApiGuidance);

  editorContext = createEditorContext();
  let runtimeReference;
  usageSummary = createUsageSummary({ element: $('#ai-usage-summary'), models: modelConfig.models });
  runtime = createBrowserChatRuntime({
    getApiKey: () => keyInput.value,
    featureFlags: CHAT_RUNTIME_FEATURE_FLAGS,
    discussionResponder: (input) => capabilities.respond(input),
    searchClasses: (input) => capabilities.searchClasses(input),
    pendingAnswerHandler: async ({ conversationState, message, plan, uiSnapshot, signal, onProgress }) => {
      const markWorkStale = async (messageText) => {
        const saved = await runtime.repositories.work.update({
          id: conversationState.activeWorkId,
          patch: { status: 'stale', pendingInteraction: null }
        });
        if (!saved) throw new Error('停止状態を作業記録へ保存できませんでした。');
        return { status: 'stale', workId: conversationState.activeWorkId, message: messageText };
      };
      let work = await runtime.repositories.work.get({
        conversationId: conversationState.id, workId: conversationState.activeWorkId
      }) || conversationState.activeWork;
      const savedScope = work?.scope;
      const pendingInteraction = conversationState.pendingInteraction || work?.pendingInteraction || null;
      if (!work || !conversationState.activeWorkId || !savedScope?.editableIds?.length) {
        return { status: 'responded', message: '継続できる変更作業が見つかりません。対象を選択して依頼し直してください。' };
      }
      if (pendingInteraction?.id === 'reorganization-structure-context-choice') {
        const normalizedAnswer = String(message || '').normalize('NFKC');
        const structureContextMode = /現在の構成を参考にして整理する|現在の構成/u.test(normalizedAnswer)
          ? 'use_existing_structure' : 'selected_targets_only';
        const saved = await runtime.repositories.work.update({
          id: conversationState.activeWorkId,
          patch: {
            status: 'running', pendingInteraction: null, structureContextMode,
            conversationMemo: conversationState.conversationMemo || work.conversationMemo || null
          }
        });
        if (!saved) throw new Error('構造案の参考方針を保存できませんでした。');
        work = {
          ...work, status: 'running', pendingInteraction: null, structureContextMode,
          conversationMemo: conversationState.conversationMemo || work.conversationMemo || null
        };
      }
      if (pendingInteraction?.id === 'move-structure-addition-approval') {
        const approval = resolveClassAdditionApproval(message);
        if (!approval) {
          return {
            status: 'awaiting_user', workId: conversationState.activeWorkId,
            pendingInteraction,
            message: pendingInteraction.question
          };
        }
        const permittedAdditions = getClassAdditionPermissionOperations(approval);
        const requestedOperations = [...new Set([...(work.requestedOperations || []), ...permittedAdditions])];
        const effectiveOperations = [...new Set([...(work.effectiveOperations || []), ...permittedAdditions])];
        const structureMode = 'existing';
        const reorganizationStyle = 'targeted_adjustment';
        const saved = await runtime.repositories.work.update({
          id: conversationState.activeWorkId,
          patch: {
            status: 'running', pendingInteraction: null,
            requestedOperations, effectiveOperations, structureMode, reorganizationStyle
          }
        });
        if (!saved) throw new Error('構造追加の許可を作業状態に保存できませんでした。');
        work = {
          ...work, status: 'running', pendingInteraction: null,
          requestedOperations, effectiveOperations, structureMode, reorganizationStyle
        };
      }
      if (pendingInteraction?.id === 'move-tool-retry') {
        if (message.includes('キャンセル')) {
          await runtimeReference.cancelMoveWorkRef?.(conversationState.activeWorkId);
          const saved = await runtime.repositories.work.update({
            id: conversationState.activeWorkId,
            patch: { status: 'cancelled', pendingInteraction: null }
          });
          if (!saved) throw new Error('再試行待ち作業を終了できませんでした。');
          return { status: 'responded', message: '再試行を取り消しました。作業状態は保存されています。' };
        }
        if (!message.includes('同じ作業を再試行')) {
          return {
            status: 'awaiting_user', workId: conversationState.activeWorkId,
            pendingInteraction,
            message: pendingInteraction.question
          };
        }
      }
      const isStructureApproval = ['reorganization-structure-approval', 'reorganization-scope-mismatch']
        .includes(pendingInteraction?.id) && work.reorganizationStyle === 'rebuild_subclasses';
      const isScopeMismatchReplan = pendingInteraction?.id === 'reorganization-scope-mismatch'
        && /現在の対象範囲で構造案を作り直す/u.test(String(message || '').normalize('NFKC'));
      const savedStructure = isStructureApproval
        ? work.checkpoint?.pagedReorganization?.structurePlan : null;
      const structureReply = String(message || '').normalize('NFKC').trim();
      const approvesSavedStructure = /(?:この構造案で続ける|この案で進める|構造案を承認|このまま進める|移動案を作成する|はい、?進める|進めてください)/u.test(structureReply)
        || uiSnapshot?.directStructureLabelReplan === true;
      const cancelsSavedStructure = /(?:再編を中止|中止する|キャンセル|やめる|いいえ、?中止)/u.test(structureReply);
      const isStructureReplanRequest = isStructureApproval && !approvesSavedStructure && !cancelsSavedStructure;
      if (isStructureApproval) recordReorganizationPerformanceValues({
        phase: 'reorganization_flow',
        flowStage: isStructureReplanRequest ? 'structure_revision_requested' : 'structure_approval_received'
      }, conversationState.id);
      const structureTargetTypes = Array.isArray(savedStructure?.targetTypes) && savedStructure.targetTypes.length
        ? savedStructure.targetTypes : Array.isArray(work.targetTypes) ? work.targetTypes : [];
      const referenceHierarchy = isStructureApproval
        ? savedScope.referenceHierarchy === true
          || (savedScope.referenceHierarchy === null && savedScope.referenceIds?.some((id) => !savedScope.editableIds.includes(id)) === true)
        : fullGraphScope.getAttribute('aria-checked') === 'true'
          || savedScope.referenceHierarchy === true
          || (savedScope.referenceHierarchy === null && savedScope.referenceIds?.some((id) => !savedScope.editableIds.includes(id)) === true);
      let scopeSnapshot;
      let restoredScopeDiffersFromConfirmedStructure = false;
      if (isStructureApproval) {
        const restored = restoreConfirmedReorganizationScope({
          editorContext, savedScope, savedStructure,
          targetTypes: structureTargetTypes, referenceHierarchy,
          reorganizationStyle: work.reorganizationStyle,
          replan: isStructureReplanRequest
        });
        if (restored.status === 'scope_mismatch' || restored.status === 'replan') {
          scopeSnapshot = restored.scopeSnapshot;
          restoredScopeDiffersFromConfirmedStructure = restored.status === 'scope_mismatch';
        } else if (restored.status !== 'restored') {
          return markWorkStale(restored.reason === 'fingerprint_changed'
            ? '構造案の確認後にクラス階層が変わったため、確認済みの対象範囲を使えません。最新の階層で再編を依頼してください。'
            : restored.reason === 'missing_descendant_targets'
              ? '選択範囲の配下に再編対象となる末端クラスがありません。対象クラスを確認してください。'
              : '確認済み構造案の対象クラスを現在の階層から復元できませんでした。最新の選択範囲で再編を依頼してください。');
        } else {
          scopeSnapshot = restored.scopeSnapshot;
        }
      } else {
        scopeSnapshot = editorContext.createSnapshot({
          message, selectedIds: savedScope.editableIds,
          explicitlySelectedIds: savedScope.explicitlySelectedIds,
          targetTypes: moveTargetTypesFor(plan, work),
          additionalReferenceIds: savedScope.referenceIds,
          referenceHierarchy,
          includeDescendants: plan.dataNeeds?.hierarchyIndex === true || plan.dataNeeds?.selectedClassDetails === true
        });
      }
      if ((!isStructureReplanRequest && savedScope.dataVersion && scopeSnapshot.dataVersion !== savedScope.dataVersion)
        || (!isStructureApproval && savedScope.stateSignature
          && scopeSnapshot.scope.stateSignature !== savedScope.stateSignature)) {
        if (pendingInteraction?.id === 'move-tool-retry') {
          await runtimeReference.cancelMoveWorkRef?.(conversationState.activeWorkId);
          await runtime.repositories.work.update({
            id: conversationState.activeWorkId,
            patch: { status: 'stale', pendingInteraction: null }
          });
        }
        return markWorkStale('作業中に編集データが変わったため、確認回答を反映できません。最新状態で依頼し直してください。');
      }
      if (restoredScopeDiffersFromConfirmedStructure) {
        if (!isScopeMismatchReplan) {
          const approvedCount = savedStructure?.targetIds?.length || 0;
          const currentCount = scopeSnapshot.editableIds.length;
          const pendingInteraction = {
            id: 'reorganization-scope-mismatch',
            question: `確認済み構造案の対象（${approvedCount}件）と現在の対象（${currentCount}件）が一致しません。現在の対象範囲で構造案を作り直しますか？`,
            options: ['現在の対象範囲で構造案を作り直す', '再編を中止する']
          };
          const saved = await runtime.repositories.work.update({
            id: conversationState.activeWorkId,
            patch: { status: 'awaiting_user', pendingInteraction }
          });
          if (!saved) throw new Error('対象範囲の確認を作業状態へ保存できませんでした。');
          return {
            status: 'awaiting_user', workId: conversationState.activeWorkId,
            pendingInteraction, message: pendingInteraction.question
          };
        }
        const revisionCount = Number.isSafeInteger(work.checkpoint?.scopeRestorationRevisionCount)
          ? work.checkpoint.scopeRestorationRevisionCount : 0;
        if (revisionCount >= 2) {
          return markWorkStale(`対象範囲の不一致が${revisionCount}回続いたため、構造案の作り直しを停止しました。現在の選択範囲から再編を依頼してください。`);
        }
        const approvalAfterReplan = {
          id: 'reorganization-structure-approval',
          question: '現在の対象範囲で構造案を作り直します。案を確認してから続行してください。',
          options: ['この構造案で続ける', '再編を中止する']
        };
        const saved = await runtime.repositories.work.update({
          id: conversationState.activeWorkId,
          patch: {
            status: 'running', pendingInteraction: approvalAfterReplan,
            checkpoint: {
              ...(work.checkpoint || {}),
              scopeRestorationRevisionCount: revisionCount + 1,
              scopeRestorationNotice: {
                previousTargetCount: savedStructure?.targetIds?.length || 0,
                currentTargetCount: scopeSnapshot.editableIds.length
              }
            }
          }
        });
        if (!saved) throw new Error('再編対象範囲の復元結果を保存できませんでした。');
      }
      const requestsAnotherDestination = /(?:別|ほか|他)の既存クラスを移動先にしたい/u.test(message);
      const namesKnownClass = (scopeSnapshot.context?.classes || []).some((item) =>
        typeof item.label === 'string' && item.label.trim().length > 0 && message.includes(item.label.trim()))
        || /\bC\d+\b/u.test(message);
      if (requestsAnotherDestination && !namesKnownClass) {
        const pendingInteraction = {
          id: work.pendingInteraction?.id || conversationState.pendingInteraction?.id || 'move-destination',
          question: '移動先にしたい既存クラス名を教えてください。',
          options: []
        };
        const saved = await runtime.repositories.work.update({
          id: conversationState.activeWorkId,
          patch: { status: 'awaiting_user', pendingInteraction }
        });
        if (!saved) throw new Error('移動先の確認を保存できませんでした。');
        return { status: 'awaiting_user', pendingInteraction, workId: conversationState.activeWorkId, plan };
      }
      const expandedScopeSnapshot = scopeSnapshot.context.referenceHierarchy ? scopeSnapshot : null;
      const executablePlan = normalizeReorganizationTargetPlan({
        ...plan,
        structureMode: work.structureMode || plan.structureMode,
        reorganizationStyle: work.reorganizationStyle || plan.reorganizationStyle,
        targetTypes: work.targetTypes || plan.targetTypes,
        requestedOperations: work.requestedOperations || [],
        effectiveOperations: work.effectiveOperations || [],
        blockedOperations: []
      });
      await onProgress?.({ type: 'proposal_generation', plan: { ...executablePlan, structureMode: work.structureMode } });
      return runtimeReference.workCoordinator.continueWork({
        conversationId: conversationState.id,
        workId: conversationState.activeWorkId,
        message: restoredScopeDiffersFromConfirmedStructure ? work.objective : message,
        plan: executablePlan,
        workContext: {
          conversationId: conversationState.id,
          scope: scopeSnapshot.scope,
          scopeSnapshot,
          expandedScopeSnapshot,
          ...(isStructureApproval ? {
            selectedStructureNodes: Array.isArray(uiSnapshot?.selectedStructureNodes)
              ? uiSnapshot.selectedStructureNodes : [],
            directStructureLabelReplan: uiSnapshot?.directStructureLabelReplan === true,
            directStructureLabelAction: uiSnapshot?.directStructureLabelAction || null
          } : {}),
          clarificationHistory: (conversationState.relevantMessages || [])
            .filter((item) => !(item.role === 'user' && item.text?.trim() === message.trim()))
            .slice(-12),
          retrievalVerification: {
            status: 'verified',
            stages: scopeSnapshot.retrieval.stages,
            classCount: scopeSnapshot.context.classes.length,
            truncated: scopeSnapshot.retrieval.truncated,
            fingerprint: scopeSnapshot.fingerprint
          }
        },
        signal,
        onProgress
      });
    },
    buildProposal: (input) => capabilities.buildProposal(input),
    onToolSummary: (summary) => errorReporter.setToolSummary(summary),
    authorizeRequestedOperations: async ({ conversationState, requestedOperations, plan, uiSnapshot }) => {
      let scopeSnapshot = uiSnapshot?.scopeSnapshot || null;
      const savedScope = conversationState.activeWork?.scope;
      if (plan.turnDisposition === 'continue_work' && savedScope?.editableIds?.length) {
        scopeSnapshot = editorContext.createSnapshot({
          selectedIds: savedScope.editableIds,
          explicitlySelectedIds: savedScope.explicitlySelectedIds,
          targetTypes: moveTargetTypesFor(plan, conversationState.activeWork),
          additionalReferenceIds: savedScope.referenceIds,
          referenceHierarchy: fullGraphScope.getAttribute('aria-checked') === 'true'
            || savedScope.referenceHierarchy === true
            || (savedScope.referenceHierarchy === null && savedScope.referenceIds?.some((id) => !savedScope.editableIds.includes(id)) === true),
          includeDescendants: plan.dataNeeds?.hierarchyIndex === true || plan.dataNeeds?.selectedClassDetails === true
        });
      }
      if (!scopeSnapshot?.editableIds?.length || plan.scopeNeeds?.changeBeyondSelection) return [];
      const supported = new Set(['move_target_class', 'move_middle_class', 'move_top_class', 'promote_middle_class', 'delete_middle_class', 'delete_top_class', 'add_top_class', 'add_middle_class', 'rename_top_class', 'rename_middle_class', 'rename_target_class']);
      return requestedOperations.filter((operation) => supported.has(operation));
    },
    retrieveContextForPlan: (input) => editorContext.retrieveForPlan(input),
    expandReorganizationScope: ({ uiSnapshot, targetTypes }) => {
      const base = uiSnapshot?.scopeSnapshot;
      if (!base?.selectedIds?.length) return uiSnapshot;
      const scopeSnapshot = editorContext.createSnapshot({
        message: '',
        selectedIds: base.selectedIds,
        explicitlySelectedIds: base.scope.explicitlySelectedIds,
        targetTypes,
        referenceHierarchy: uiSnapshot.referenceParents === true || uiSnapshot.referenceIntermediate === true,
        includeDescendantTargets: true,
        additionalReferenceIds: base.referenceIds
      });
      return {
        ...uiSnapshot,
        selectedIds: scopeSnapshot.selectedIds,
        scopeContext: scopeSnapshot.context,
        scopeSnapshot,
        expandedScopeSnapshot: scopeSnapshot.context.referenceHierarchy ? scopeSnapshot : null
      };
    },
    createWorkContext: async ({ conversationState, uiSnapshot, plan }) => ({
      ...(() => {
        const savedScope = conversationState.activeWork?.scope;
        if (plan.turnDisposition === 'continue_work' && savedScope && savedScope.editableIds?.length) {
          const recreatedScopeSnapshot = editorContext.createSnapshot({
            selectedIds: savedScope.editableIds,
            explicitlySelectedIds: savedScope.explicitlySelectedIds,
            targetTypes: moveTargetTypesFor(plan, conversationState.activeWork),
            additionalReferenceIds: savedScope.referenceIds,
            referenceHierarchy: fullGraphScope.getAttribute('aria-checked') === 'true'
              || savedScope.referenceHierarchy === true
            || (savedScope.referenceHierarchy === null && savedScope.referenceIds?.some((id) => !savedScope.editableIds.includes(id)) === true),
          includeDescendants: plan.dataNeeds?.hierarchyIndex === true || plan.dataNeeds?.selectedClassDetails === true
          });
          const currentClassIds = new Set(editorContext.editor.getState().classes.map((item) => item.id));
          const savedRootIds = (savedScope.rootIds || []).filter((id) => currentClassIds.has(id));
          const scopeSnapshot = savedRootIds.length ? {
            ...recreatedScopeSnapshot,
            scope: { ...recreatedScopeSnapshot.scope, rootIds: savedRootIds }
          } : recreatedScopeSnapshot;
          return {
            conversationId: conversationState.id,
            excludedStructureNodeIds: uiSnapshot?.excludedStructureNodeIds || [],
            scope: scopeSnapshot.scope,
            scopeSnapshot,
            expandedScopeSnapshot: scopeSnapshot.context.referenceHierarchy ? scopeSnapshot : null,
            retrievalVerification: {
              status: 'verified',
              stages: scopeSnapshot.retrieval.stages,
              classCount: scopeSnapshot.context.classes.length,
              truncated: scopeSnapshot.retrieval.truncated,
              fingerprint: scopeSnapshot.fingerprint
            },
            scopeIsStale: Boolean((savedScope.dataVersion && scopeSnapshot.dataVersion !== savedScope.dataVersion)
              || (savedScope.stateSignature && scopeSnapshot.scope.stateSignature !== savedScope.stateSignature))
          };
        }
        return {
          conversationId: conversationState.id,
          excludedStructureNodeIds: uiSnapshot?.excludedStructureNodeIds || [],
          scope: uiSnapshot?.expandedScopeSnapshot?.scope || uiSnapshot?.scopeSnapshot?.scope || null,
          scopeSnapshot: uiSnapshot?.scopeSnapshot || null,
          expandedScopeSnapshot: uiSnapshot?.expandedScopeSnapshot || null,
          retrievalVerification: uiSnapshot?.retrievalVerification || { status: 'not_required' },
          scopeIsStale: false
        };
      })()
    }),
    onUsage: (detail) => window.dispatchEvent(new CustomEvent('assistant-api-usage', { detail }))
  });
  runtimeReference = runtime;
  previewHost = await createPreviewHost({
    editor: editorContext.editor,
    setStatus: setStatusMessage,
    onApplied: async ({ currentProposal } = {}) => {
      if (currentProposal?.status === 'applied') proposalResponseView?.markApplied(currentProposal?.proposal?.id);
      else proposalResponseView?.refresh?.();
      if (!conversation?.id) return;
      const works = await runtimeReference.repositories.work.list({ conversationId: conversation.id });
      const work = works.find((item) => ['proposal_review', 'running'].includes(item.status)
        || (item.status === 'awaiting_user' && item.checkpoint?.stage === 'reorganization_structure_applied')
        || (item.status === 'completed' && item.checkpoint?.partialReorganization));
      if (!work) return;
      const partial = work.checkpoint?.partialReorganization;
      if (partial) {
        followupQuestions = null;
        questionView?.cancel?.();
      }
      const liveProposals = new Map((proposalResponseView?.getProposals?.() || [])
        .map((item) => [item.proposal?.id, item]));
      const savedProposals = (work.checkpoint?.proposals || []).map((item) => {
        const live = liveProposals.get(item.proposal?.id);
        return live ? serializeProposalCheckpoint(live) : item;
      });
      const allApplied = savedProposals.length > 0 && areProposalChoicesApplied(savedProposals);
      const structureFirstPhase = ['reorganization_structure_application', 'reorganization_structure_applied']
        .includes(work.checkpoint?.stage);
      if (allApplied && structureFirstPhase) {
        const temporaryToReal = new Map(savedProposals.flatMap((item) =>
          Object.entries(item.resolvedTemporaryIds || {})));
        const stateAfterStructure = editorContext.editor.getState();
        const parentByChildAfterStructure = new Map((stateAfterStructure.relations || [])
          .map(({ child, parent }) => [child, parent]));
        const unresolvedAdditions = [...(work.checkpoint?.pagedReorganization?.structurePlan?.additions || [])];
        while (unresolvedAdditions.length) {
          let resolvedOne = false;
          for (let index = unresolvedAdditions.length - 1; index >= 0; index -= 1) {
            const addition = unresolvedAdditions[index];
            if (temporaryToReal.has(addition.temporaryId)) {
              unresolvedAdditions.splice(index, 1);
              resolvedOne = true;
              continue;
            }
            const parentId = temporaryToReal.get(addition.parentId) || addition.parentId;
            const label = String(addition.label || '').normalize('NFKC').trim();
            const reused = (stateAfterStructure.classes || []).find((item) => item.type === addition.classType
              && String(item.label || '').normalize('NFKC').trim() === label
              && (addition.classType === 'top' || parentByChildAfterStructure.get(item.id) === parentId));
            if (!reused) continue;
            temporaryToReal.set(addition.temporaryId, reused.id);
            unresolvedAdditions.splice(index, 1);
            resolvedOne = true;
          }
          if (!resolvedOne) break;
        }
        const plannedStructure = work.checkpoint?.pagedReorganization?.structurePlan || {};
        const currentStructureIds = new Set((stateAfterStructure.classes || []).map((item) => item.id));
        const unresolvedCategories = (plannedStructure.categories || []).filter((item) =>
          item.kind === 'new_middle'
          && (!temporaryToReal.has(item.tempId) || !currentStructureIds.has(temporaryToReal.get(item.tempId))));
        if (unresolvedCategories.length) {
          throw new Error(`適用した構造案のクラスIDを解決できませんでした（${unresolvedCategories.map((item) => item.label).join('、')}）。移動案を停止しました。`);
        }
        const resolveStructureId = (id) => temporaryToReal.get(id) || id;
        const previousPlan = plannedStructure;
        const appliedClassIds = [...new Set([
          ...(previousPlan.appliedClassIds || []), ...temporaryToReal.values()
        ])];
        const structurePlan = {
          ...previousPlan,
          structureApplied: true,
          appliedClassIds,
          additions: [],
          moves: [],
          cleanupMoves: [],
          categories: (previousPlan.categories || []).map((item) => {
            const classId = item.classId || resolveStructureId(item.tempId);
            const parentId = resolveStructureId(item.parentId);
            return item.kind === 'new_middle' || item.kind === 'new_top'
              ? { ...item, kind: item.kind === 'new_top' ? 'existing_top' : 'existing_middle',
                classId, tempId: null, parentId }
              : { ...item, classId, parentId };
          })
        };
        const latestSnapshot = editorContext.createSnapshot({
          message: work.objective,
          selectedIds: work.scope?.editableIds || [],
          explicitlySelectedIds: work.scope?.explicitlySelectedIds || [],
          targetTypes: moveTargetTypesFor({ targetTypes: work.targetTypes }, work),
          additionalReferenceIds: [...new Set([...(work.scope?.referenceIds || []), ...appliedClassIds])],
          referenceHierarchy: work.scope?.referenceHierarchy === true
        });
        structurePlan.sourceFingerprint = latestSnapshot.fingerprint;
        structurePlan.sourceStateSignature = latestSnapshot.scope?.stateSignature || '';
        const question = '構造変更を適用しました。適用後の階層から移動案を作成しますか？';
        const structureAppliedCheckpointSaved = await runtimeReference.repositories.work.update({ id: work.id, patch: {
          status: 'awaiting_user',
          pendingInteraction: {
            id: 'reorganization-structure-approval', question,
            options: ['移動案を作成する', '再編を中止する']
          },
          scope: latestSnapshot.scope,
          checkpoint: {
            ...(work.checkpoint || {}),
            stage: 'reorganization_structure_applied',
            proposals: savedProposals,
            pagedReorganization: {
              ...(work.checkpoint?.pagedReorganization || {}),
              sourceFingerprint: latestSnapshot.fingerprint,
              sourceStateSignature: latestSnapshot.scope?.stateSignature || '',
              structurePlan, structureApproval: 'approved', structurePlanState: 'ready'
            }
          }
        } });
        if (!structureAppliedCheckpointSaved) {
          throw new Error('構造適用後の移動案作成チェックポイントを保存できませんでした。');
        }
        clearPendingStructureSelection();
        setStructureReviewPromptExamples(false);
        void sendMessage('移動案を作成する', { showUserMessage: false });
        return '構造変更を適用しました。適用後の階層から移動案を作成しています。';
      }
      await runtimeReference.repositories.work.update({ id: work.id, patch: {
        status: allApplied ? 'completed' : 'proposal_review',
        ...(allApplied ? { pendingInteraction: null } : {}),
        checkpoint: {
          ...(work.checkpoint || {}),
          stage: allApplied ? (partial ? 'partial_reorganization_applied' : 'completed') : 'proposal_review',
          cursor: work.checkpoint?.cursor || 0,
          remainingIds: partial?.remainingIds || work.checkpoint?.remainingIds || [],
          proposals: savedProposals
        }
      } });
      if (allApplied) {
        clearPendingStructureSelection();
        setStructureReviewPromptExamples(false);
      }
      if (allApplied && partial?.remainingIds?.length) {
        const remainingIds = partial.remainingIds;
        const latestSnapshot = editorContext.createSnapshot({
          message: work.objective,
          selectedIds: remainingIds,
          explicitlySelectedIds: work.scope?.explicitlySelectedIds || [],
          targetTypes: ['class'],
          referenceHierarchy: work.scope?.referenceHierarchy === true,
          additionalReferenceIds: work.scope?.referenceIds || []
        });
        const remainingCount = latestSnapshot.editableIds.length;
        if (remainingCount) {
          const referenceSnapshot = latestSnapshot.context.referenceHierarchy ? latestSnapshot : null;
          const nextMessage = `前の再編で保留・未処理になった残り${remainingCount}件を、新しい作業として再編します。`;
          const nextResult = await runtimeReference.app.handleTurn({
            conversationId: conversation.id,
            message: nextMessage,
            skipToolOrchestration: true,
            toolSelectedPlan: {
              structureMode: 'design', targetTypes: ['class'],
              changeOperations: work.effectiveOperations || work.requestedOperations || [],
              questions: [], unsupportedParts: []
            },
            uiSnapshot: {
              selectedIds: latestSnapshot.selectedIds,
              referenceParents: latestSnapshot.context.referenceHierarchy,
              referenceIntermediate: latestSnapshot.context.referenceHierarchy,
              scopeContext: latestSnapshot.context,
              scopeSnapshot: latestSnapshot,
              expandedScopeSnapshot: referenceSnapshot
            },
            onProgress: handleProgressEvent
          });
          const nextText = nextResult.message || showResult(nextResult);
          await appendAssistantMessage(nextText);
          await runtimeReference.repositories.conversation.appendMessage({
            conversationId: conversation.id, role: 'assistant', text: nextText, workId: nextResult.workId || null
          });
          if (nextResult.status === 'awaiting_user' && nextResult.pendingInteraction?.question) {
            const questions = [{
              id: nextResult.pendingInteraction.id || 'pending-answer',
              text: nextResult.pendingInteraction.question,
              options: (nextResult.pendingInteraction.options || []).map((label, index) => ({ id: `pending-option-${index + 1}`, label }))
            }];
            void questionView.ask(questions).then((answers) => {
              if (!answers?.length) return;
              const answerText = answers.map((answer) => `${questions.find((item) => item.id === answer.questionId)?.text || '確認事項'}\n回答: ${answer.text}`).join('\n\n');
              void sendMessage(answerText, { showUserMessage: false });
            }).catch((error) => errorReporter.report(error, 'AIチャット 確認質問'));
          }
          return `確定分を適用しました。残り${remainingCount}件を適用後の階層から取り直し、新しい再編作業を作成しました。`;
        }
        return '確定分を適用しました。残りの対象はすでに存在しないため、新しい作業は作成しませんでした。';
      }
      return '';
    }
  });
  proposalResponseView = createProposalResponseView({
    onPreview: (items, selectedItem) => previewHost.show(items, selectedItem),
    onError: (error) => {
      setStatusMessage(error.message || 'プレビューを開けませんでした。');
      errorReporter.report(error, 'AIチャット プレビュー');
    }
  });
  capabilities = createAiCapabilities({
    client: runtimeReference.client,
    getApiRequestConfig: runtimeReference.getApiRequestConfig,
    editorContext,
    getCurrentDataHash: previewHost.getCurrentDataHash
  });
  composer = createComposerController({
    form: $('#ai-chat-form'),
    input: $('#ai-chat-input'),
    sendButton: $('#ai-send'),
    promptExamplesList: $('#ai-prompt-examples-list'),
    scopeToggle: fullGraphScope,
    keyInput,
    keyVisibilityButton: $('#ai-toggle-key-visibility'),
    examples,
    onSubmit: sendMessage,
    onCancel: cancelRequest
  });
  questionView = createQuestionView(null, { dock: interactionDock, messages });
  modelSelect.addEventListener('change', () => {
    updateModelLabel();
    saveApiPreferences();
    updateApiGuidance();
  });
  function saveApiPreferences() {
    const rawInputCharacters = maxInputCharactersInput.value.trim();
    const maxInputCharacters = rawInputCharacters ? Number(rawInputCharacters) : null;
    if (rawInputCharacters && (!Number.isSafeInteger(maxInputCharacters) || maxInputCharacters < 1)) {
      settingsStatus.textContent = '入力上限には1以上の整数を入力してください。';
      return false;
    }
    runtime.apiPreferencesRepository.save({
      provider: 'openai', model: modelSelect.value,
      maxInputCharacters
    });
    settingsStatus.textContent = '';
    return true;
  }
  maxInputCharactersInput.addEventListener('change', saveApiPreferences);
  const openSettings = () => { settingsDialog.showModal(); keyInput.focus(); };
  $('#ai-open-settings').addEventListener('click', openSettings);
  $('#ai-chat-settings').addEventListener('click', openSettings);
  $('#close-ai-chat-settings').addEventListener('click', () => settingsDialog.close());
  settingsDialog.addEventListener('click', (event) => { if (event.target === settingsDialog) settingsDialog.close(); });
  testConnectionButton.addEventListener('click', async () => {
    if (!keyInput.value.trim()) {
      settingsStatus.textContent = 'OpenAI APIキーを入力してください。';
      keyInput.focus();
      return;
    }
    testConnectionButton.disabled = true;
    settingsStatus.classList.remove('is-error');
    settingsStatus.textContent = '選択中のモデルへ接続しています…';
    try {
      const config = runtime.getApiRequestConfig();
      await runtime.client.request({
        apiKey: config.apiKey,
        model: config.model,
        diagnosticTaskLabel: 'API接続確認',
        input: [{ role: 'user', content: 'Reply with OK.' }]
      });
      settingsStatus.textContent = `接続を確認しました（${config.model}）。短いテスト依頼を送信しました。`;
    } catch (error) {
      settingsStatus.textContent = `接続を確認できませんでした: ${(error?.message || '通信エラー').slice(0, 300)}`;
      settingsStatus.classList.add('is-error');
      errorReporter.report(error, 'AIチャット API接続確認');
    } finally {
      updateApiGuidance();
    }
  });
  updateApiGuidance();
  $('#ai-new-consultation').addEventListener('click', () => { void newConsultation().catch(showError); });
  await newConsultation();
}

function showError(error) {
  setStatusMessage(error?.message || 'チャットを初期化できませんでした。');
  status.classList.add('is-error');
  errorReporter.report(error, 'AIチャット 初期化');
}

start().catch(showError);
