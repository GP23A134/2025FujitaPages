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
  conversation = await runtime.repositories.conversation.create();
  messages.replaceChildren();
  appendMessage('assistant', '新しい相談を始めます。依頼内容を入力してください。');
  status.textContent = '';
  input.focus();
}

function setBusy(value) {
  busy = value;
  $('#ai-send').disabled = value;
  input.disabled = value;
  window.dispatchEvent(new CustomEvent('ai-request-state-change', { detail: { running: value } }));
}

async function start() {
  const configResponse = await fetch('web/data/config/ai-models.json', { cache: 'no-store' });
  if (!configResponse.ok) throw new Error('モデル設定ファイルを読み込めません。');
  const modelConfig = await configResponse.json();
  if (!Array.isArray(modelConfig.models) || !modelConfig.models.length) throw new Error('モデル設定ファイルの形式が正しくありません。');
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
  fullGraphScope.addEventListener('click', () => {
    const enabled = fullGraphScope.getAttribute('aria-checked') === 'true';
    fullGraphScope.setAttribute('aria-checked', String(!enabled));
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const message = input.value.trim();
    if (!message || busy) return;
    if (!keyInput.value.trim()) {
      status.textContent = 'AIチャット設定からAPIキーを入力してください。';
      settingsDialog.showModal();
      keyInput.focus();
      return;
    }
    setBusy(true);
    status.textContent = '依頼内容を整理しています…';
    input.value = '';
    appendMessage('user', message);
    try {
      await runtime.repositories.conversation.appendMessage({ conversationId: conversation.id, role: 'user', text: message });
      const selectedIds = [...document.querySelectorAll('#edit-tree [data-selection-id]:checked')].map((item) => item.dataset.selectionId);
      const result = await runtime.app.handleTurn({
        conversationId: conversation.id,
        message,
        uiSnapshot: {
          selectedIds,
          referenceParents: fullGraphScope.getAttribute('aria-checked') === 'true',
          referenceIntermediate: fullGraphScope.getAttribute('aria-checked') === 'true'
        }
      });
      const answer = showResult(result);
      appendMessage('assistant', answer);
      await runtime.repositories.conversation.appendMessage({ conversationId: conversation.id, role: 'assistant', text: answer });
      status.textContent = '';
    } catch (error) {
      status.textContent = error?.message || 'AIへの送信に失敗しました。';
    } finally {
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
