import { createBrowserChatRuntime } from './app/create-browser-runtime.js';

const $ = (selector) => document.querySelector(selector);
const form = $('#ai-chat-form');
const messages = $('#ai-chat-messages');
const input = $('#ai-chat-input');
const status = $('#ai-status');
const keyInput = $('#ai-api-key');
const modelSelect = $('#ai-model');
const settingsDialog = $('#ai-chat-settings-dialog');
const currentModel = $('#ai-current-model');
const fullGraphScope = $('#ai-full-graph-scope');
let runtime;
let conversation;
let busy = false;
let activeController = null;
let activeRequestText = '';
let hasAssistantReply = false;
let promptExamples = [
  { id: 'common-summary', category: '相談を始める', title: '選択範囲を要約', prompt: '選択範囲のクラス構成と分類の特徴を、入力にある情報に基づいて要約してください。', showWhen: { always: true } },
  { id: 'selected-target-move-proposal', category: '相談を始める', title: '対象クラスの移動案を出す', prompt: '選択中の対象クラスについて、現在の親子関係を踏まえた移動案を移動先ごとに理由付きで示してください。判断できないクラスは保留し、選択範囲外は含めず、変更案はプレビューにとどめてください。', showWhen: { always: true } },
  { id: 'hierarchy-evaluate-conversation', category: '相談を始める', title: '選択範囲を評価', prompt: '選択範囲の役割分担・重複・分類漏れを、クラス名と親子関係を根拠に評価してください。変更案は作らず、判断できない点は質問してください。', showWhen: { always: true } },
  { id: 'common-classification-check', category: '相談を始める', title: '分類先を見直す', prompt: '選択範囲の分類先を見直し、移動案・現状維持・保留に分けて理由を示してください。提案はプレビュー用とし、編集データは変更しないでください。', showWhen: { always: true } },
  { id: 'common-similar-classes', category: '相談を始める', title: '似た役割のクラスを探す', prompt: '選択範囲から役割が似ているクラスを挙げ、親子関係を踏まえた共通点と違いを説明してください。', showWhen: { always: true } },
  { id: 'common-next-review', category: '相談を始める', title: '次に見直す点を整理', prompt: '選択範囲から分かったことと未確認の点を整理し、次に確認する論点を優先順に示してください。編集案は作らないでください。', showWhen: { always: true } }
];
const promptExamplesById = new Map();

function appendMessage(role, text) {
  const article = document.createElement('article');
  article.className = `ai-message${role === 'user' ? ' is-user' : ''}`;
  const label = document.createElement('strong');
  label.textContent = role === 'user' ? 'あなた' : 'AI';
  const body = document.createElement('p');
  body.textContent = text;
  const bodyContainer = document.createElement('div');
  bodyContainer.className = 'ai-message-body';
  bodyContainer.append(body);
  article.append(label, bodyContainer);
  messages.append(article);
  messages.scrollTop = messages.scrollHeight;
}

function showResult(result) {
  if (result?.status === 'responded') return result.message;
  if (result?.status === 'needs_clarification') return result.questions.map((item) => typeof item === 'string' ? item : item.question || JSON.stringify(item)).join('\n');
  if (result?.status === 'unsupported') return `この相談はまだ扱えません。${(result.unsupportedParts || []).join('、')}`;
  if (result?.status === 'scope_blocked') return '依頼内容は変更作業として整理されました。新しいチャットの変更提案・プレビュー接続は未完了のため、編集操作は実行していません。';
  if (result?.status === 'invalid_turn_plan') return `AIの計画を検証できませんでした。${(result.errors || []).join(' ')}`;
  return result?.message || '応答を処理できませんでした。';
}

async function newConsultation() {
  if (busy) return;
  conversation = await runtime.repositories.conversation.create();
  messages.replaceChildren();
  appendMessage('assistant', '新しい相談を始めます。依頼内容を入力してください。');
  hasAssistantReply = false;
  renderPromptExamples();
  status.textContent = '';
  input.focus();
}

function setBusy(value) {
  busy = value;
  const send = $('#ai-send');
  form.setAttribute('aria-busy', String(value));
  send.classList.toggle('is-cancel', value);
  send.textContent = value ? '■' : '↑';
  send.setAttribute('aria-label', value ? '処理を中止' : '送信');
  send.title = value ? '処理を中止' : '送信';
  window.dispatchEvent(new CustomEvent('ai-request-state-change', { detail: { running: value } }));
}

function getInputContext() {
  const editor = window.classEditorAI;
  const state = editor?.getState?.();
  const selectedIds = editor?.selectedIds || [];
  const scoped = state && editor?.getScopedState?.(selectedIds, state);
  const roots = scoped?.selectionRoots || selectedIds;
  const classes = state?.classes || [];
  const classById = new Map(classes.map((item) => [item.id, item]));
  const parentByChild = new Map((state?.relations || []).map(({ child, parent }) => [child, parent]));
  const selectedClasses = roots.map((id) => classById.get(id)).filter(Boolean);
  const selectedTypes = new Set(selectedClasses.map((item) => item.type === 'class' ? 'target' : item.type));
  const selectedParents = new Set(roots.map((id) => parentByChild.get(id) ?? null));
  const unclassifiedId = classes.find((item) => item.type === 'top' && item.label === '未分類')?.id;
  const belongsToUnclassified = (id) => {
    const seen = new Set();
    let currentId = id;
    while (currentId && !seen.has(currentId)) {
      if (currentId === unclassifiedId) return true;
      seen.add(currentId);
      currentId = parentByChild.get(currentId);
    }
    return false;
  };
  const isolatedParentWithMultipleChildren = (() => {
    if (roots.length !== 1 || !['top', 'middle'].includes(selectedClasses[0]?.type)
      || selectedClasses[0]?.label === '未分類') return false;
    const selected = selectedClasses[0];
    const parent = parentByChild.get(selected.id) ?? null;
    const hasPeer = classes.some((item) => item.type === selected.type && item.id !== selected.id
      && item.label !== '未分類' && (parentByChild.get(item.id) ?? null) === parent);
    const childType = selected.type === 'top' ? 'middle' : 'class';
    const childCount = (state?.relations || []).filter(({ child, parent: parentId }) => parentId === selected.id
      && classById.get(child)?.type === childType).length;
    return !hasPeer && childCount >= 2;
  })();
  return {
    selectedIds,
    selectedCount: roots.length,
    selectedTypes,
    differentParents: selectedParents.size > 1,
    unclassifiedSelected: Boolean(unclassifiedId && roots.some(belongsToUnclassified)),
    fullGraph: fullGraphScope.getAttribute('aria-checked') === 'true',
    priorAssistantReply: hasAssistantReply,
    isolatedParentWithMultipleChildren
  };
}

function renderPromptExamples() {
  const list = $('#ai-prompt-examples-list');
  if (!list) return;
  const context = getInputContext();
  const visible = promptExamples.filter((example) => {
    const condition = example?.showWhen;
    if (!condition || condition.always) return true;
    if (condition.unclassified && !context.unclassifiedSelected) return false;
    if (condition.fullGraph && !context.fullGraph) return false;
    if (condition.priorAssistantReply && !context.priorAssistantReply) return false;
    if (condition.isolatedParentWithMultipleChildren && !context.isolatedParentWithMultipleChildren) return false;
    if (Number.isFinite(condition.minSelected) && context.selectedCount < condition.minSelected) return false;
    if (condition.selectionTypes?.some((type) => !context.selectedTypes.has(type))) return false;
    if (condition.differentParents && !context.differentParents) return false;
    return true;
  });
  promptExamplesById.clear();
  const groups = new Map();
  visible.forEach((example) => {
    if (!example?.id || !example?.title || !example?.prompt) return;
    const category = example.category || 'その他';
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(example);
    promptExamplesById.set(example.id, example.prompt);
  });
  const fragment = document.createDocumentFragment();
  groups.forEach((examples, category) => {
    const group = document.createElement('div');
    group.className = 'ai-prompt-example-group';
    const label = document.createElement('span');
    label.className = 'ai-prompt-example-category';
    label.textContent = category;
    group.append(label);
    examples.forEach((example) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ai-prompt-example';
      button.dataset.promptExample = example.id;
      button.textContent = example.title;
      group.append(button);
    });
    fragment.append(group);
  });
  list.replaceChildren(fragment);
  input.placeholder = context.fullGraph
    ? '全上位・中間クラスの構造について相談'
    : '保持欄で選択したクラスについて相談';
}

function resizeInput() {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
  input.style.overflowY = input.scrollHeight > 160 ? 'auto' : 'hidden';
}

function restoreCancelledRequest(request) {
  const draft = input.value.trim();
  input.value = draft ? `${request}\n\n${draft}` : request;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
}

function cancelRequest() {
  if (!busy || !activeController) return;
  const request = activeRequestText;
  activeController.abort();
  activeController = null;
  activeRequestText = '';
  restoreCancelledRequest(request);
  status.textContent = '処理を中止しました。依頼文を入力欄に戻しました。';
}

async function start() {
  const configResponse = await fetch('web/data/config/ai-models.json', { cache: 'no-store' });
  if (!configResponse.ok) throw new Error('モデル設定ファイルを読み込めません。');
  const modelConfig = await configResponse.json();
  if (!Array.isArray(modelConfig.models) || !modelConfig.models.length) throw new Error('モデル設定ファイルの形式が正しくありません。');
  try {
    const examplesResponse = await fetch('web/data/config/ai-prompt-examples.json', { cache: 'no-store' });
    if (examplesResponse.ok) {
      const examples = await examplesResponse.json();
      if (Array.isArray(examples)) promptExamples = examples;
    }
  } catch { /* Prompt examples are optional; the free-form input remains available. */ }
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
  const updateModelLabel = () => {
    const selected = modelConfig.models.find((model) => model.id === modelSelect.value);
    currentModel.textContent = selected ? `使用モデル：${selected.label || selected.id}` : 'モデル未選択';
    currentModel.title = selected?.description || '';
  };
  updateModelLabel();

  runtime = createBrowserChatRuntime({
    getApiKey: () => keyInput.value,
    discussionResponder: async ({ plan }) => ({
      status: 'responded',
      message: plan.dataNeeds?.hierarchyIndex || plan.dataNeeds?.selectedClassDetails
        || plan.dataNeeds?.parentContext !== 'none' || plan.dataNeeds?.instanceContext !== 'none'
        ? 'クラス情報の取得機能は新しいチャットに未接続です。クラスの内容を調べた回答はまだできません。'
        : plan.reply?.trim() || '相談内容を受け取りました。もう少し具体的に教えてください。'
    }),
    pendingAnswerHandler: async () => ({ status: 'responded', message: '確認事項の回答フローは新しいチャットに未接続です。依頼を改めて入力してください。' }),
    buildProposal: async () => ({ status: 'awaiting_user', pendingInteraction: { question: '変更提案の画面連携は未接続です。', options: [] } }),
    authorizeRequestedOperations: async () => [],
    createWorkContext: async ({ conversationState }) => ({ conversationId: conversationState.id })
  });
  modelSelect.addEventListener('change', () => {
    updateModelLabel();
    runtime.apiPreferencesRepository.save({ provider: 'openai', model: modelSelect.value });
  });

  $('#ai-open-settings').addEventListener('click', () => settingsDialog.showModal());
  $('#ai-chat-settings').addEventListener('click', () => settingsDialog.showModal());
  $('#close-ai-chat-settings').addEventListener('click', () => settingsDialog.close());
  settingsDialog.addEventListener('click', (event) => { if (event.target === settingsDialog) settingsDialog.close(); });
  $('#ai-new-consultation').addEventListener('click', () => { void newConsultation().catch(showError); });
  $('#ai-toggle-key-visibility').addEventListener('click', (event) => {
    const button = event.currentTarget;
    const visible = keyInput.type === 'password';
    keyInput.type = visible ? 'text' : 'password';
    button.textContent = visible ? '伏せ字' : '表示';
    button.setAttribute('aria-pressed', String(visible));
  });
  $('#ai-prompt-examples-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-prompt-example]');
    const prompt = promptExamplesById.get(button?.dataset.promptExample);
    if (!prompt) return;
    input.value = prompt;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  });
  input.addEventListener('input', resizeInput);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !event.repeat) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  document.querySelector('#edit-tree')?.addEventListener('click', (event) => {
    if (event.target.closest('[data-selection-id]')) queueMicrotask(renderPromptExamples);
  });
  fullGraphScope.addEventListener('click', () => {
    const enabled = fullGraphScope.getAttribute('aria-checked') === 'true';
    fullGraphScope.setAttribute('aria-checked', String(!enabled));
    renderPromptExamples();
  });
  renderPromptExamples();
  resizeInput();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) {
      cancelRequest();
      return;
    }
    const message = input.value.trim();
    if (!message) return;
    if (!keyInput.value.trim()) {
      status.textContent = 'AIチャット設定からAPIキーを入力してください。';
      settingsDialog.showModal();
      keyInput.focus();
      return;
    }
    activeRequestText = message;
    activeController = new AbortController();
    const signal = activeController.signal;
    setBusy(true);
    status.textContent = '依頼内容を整理しています…';
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    appendMessage('user', message);
    try {
      await runtime.repositories.conversation.appendMessage({ conversationId: conversation.id, role: 'user', text: message });
      const selectedIds = [...document.querySelectorAll('#edit-tree [data-selection-id]:checked')].map((item) => item.dataset.selectionId);
      const result = await runtime.app.handleTurn({
        conversationId: conversation.id,
        message,
        signal,
        uiSnapshot: {
          selectedIds: selectedIds.length ? selectedIds : getInputContext().selectedIds,
          referenceParents: fullGraphScope.getAttribute('aria-checked') === 'true',
          referenceIntermediate: fullGraphScope.getAttribute('aria-checked') === 'true'
        }
      });
      const answer = showResult(result);
      appendMessage('assistant', answer);
      await runtime.repositories.conversation.appendMessage({ conversationId: conversation.id, role: 'assistant', text: answer });
      hasAssistantReply = true;
      renderPromptExamples();
      status.textContent = '';
    } catch (error) {
      if (error?.name !== 'AbortError') status.textContent = error?.message || 'AIへの送信に失敗しました。';
    } finally {
      activeController = null;
      activeRequestText = '';
      setBusy(false);
      input.focus();
    }
  });
  await newConsultation();
  status.textContent = '新しいチャットの相談ルートを接続しました。クラス情報の参照と変更提案は順次接続します。';
}

function showError(error) {
  status.textContent = error?.message || 'チャットを初期化できませんでした。';
  status.classList.add('is-error');
}

start().catch(showError);
