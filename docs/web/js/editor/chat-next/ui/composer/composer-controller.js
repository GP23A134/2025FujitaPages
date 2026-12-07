import { filterPromptExamples } from './prompt-examples.js';

export function createComposerController({
  form,
  input,
  sendButton,
  promptExamplesList,
  scopeToggle,
  keyInput,
  keyVisibilityButton,
  examples = [],
  onSubmit,
  onCancel,
  getEditor = () => window.classEditorAI
}) {
  if (!form || !input || !sendButton || typeof onSubmit !== 'function') {
    throw new TypeError('入力欄、送信ボタン、送信処理が必要です。');
  }
  let busy = false;
  let hasAssistantReply = false;
  let availableExamples = [...examples];
  const examplePrompts = new Map();

  function getContext() {
    const editor = getEditor();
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
      fullGraph: scopeToggle?.getAttribute('aria-checked') === 'true',
      priorAssistantReply: hasAssistantReply,
      isolatedParentWithMultipleChildren
    };
  }

  function renderExamples() {
    if (!promptExamplesList) return;
    const context = getContext();
    const visibleExamples = filterPromptExamples(availableExamples, context);
    const groups = new Map();
    examplePrompts.clear();
    visibleExamples.forEach((example) => {
      if (!example?.id || !example?.title || !example?.prompt) return;
      const category = example.category || '';
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category).push(example);
      examplePrompts.set(example.id, example.prompt);
    });
    const fragment = document.createDocumentFragment();
    groups.forEach((items, category) => {
      const group = document.createElement('div');
      group.className = 'ai-prompt-example-group';
      if (category) {
        const label = document.createElement('span');
        label.className = 'ai-prompt-example-category';
        label.textContent = category;
        group.append(label);
      }
      items.forEach((item) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ai-prompt-example';
        button.dataset.promptExample = item.id;
        button.textContent = item.title;
        group.append(button);
      });
      fragment.append(group);
    });
    promptExamplesList.replaceChildren(fragment);
    input.placeholder = context.fullGraph
      ? '全上位・中間クラスの構造について相談'
      : '保持欄で選択したクラスについて相談';
  }

  function resizeInput() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
    input.style.overflowY = input.scrollHeight > 160 ? 'auto' : 'hidden';
  }

  function setBusy(value) {
    busy = Boolean(value);
    form.setAttribute('aria-busy', String(busy));
    sendButton.classList.toggle('is-cancel', busy);
    sendButton.textContent = busy ? '■' : '↑';
    sendButton.setAttribute('aria-label', busy ? '処理を中止' : '送信');
    sendButton.title = busy ? '処理を中止' : '送信';
    window.dispatchEvent(new CustomEvent('ai-request-state-change', { detail: { running: busy } }));
  }

  promptExamplesList?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-prompt-example]');
    const prompt = examplePrompts.get(button?.dataset.promptExample);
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
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy) {
      onCancel?.();
      return;
    }
    const message = input.value.trim();
    if (message) void onSubmit(message);
  });
  document.querySelector('#edit-tree')?.addEventListener('click', (event) => {
    if (event.target.closest('[data-selection-id]')) queueMicrotask(renderExamples);
  });
  scopeToggle?.addEventListener('click', () => {
    const enabled = scopeToggle.getAttribute('aria-checked') === 'true';
    scopeToggle.setAttribute('aria-checked', String(!enabled));
    renderExamples();
  });
  keyVisibilityButton?.addEventListener('click', (event) => {
    const visible = keyInput.type === 'password';
    keyInput.type = visible ? 'text' : 'password';
    event.currentTarget.textContent = visible ? '伏せ字' : '表示';
    event.currentTarget.setAttribute('aria-pressed', String(visible));
  });

  renderExamples();
  resizeInput();
  return Object.freeze({
    setBusy,
    setExamples(value) { if (Array.isArray(value)) { availableExamples = value; renderExamples(); } },
    setAssistantReply(value) { hasAssistantReply = Boolean(value); renderExamples(); },
    setPlaceholder(value) { input.placeholder = String(value || ''); },
    renderExamples,
    clearInput() { input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); },
    restoreInput(value) {
      const draft = input.value.trim();
      input.value = draft ? `${value}\n\n${draft}` : value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    },
    focus() { input.focus(); }
  });
}
