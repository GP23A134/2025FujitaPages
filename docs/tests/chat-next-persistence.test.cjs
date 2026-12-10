const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '../web/js/editor/chat-next');
const ids = (() => { let next = 0; return (kind) => `${kind}-${++next}`; })();

function loadModule(relativePath, exports, dependencies = {}) {
  let source = fs.readFileSync(path.join(root, relativePath), 'utf8');
  source = source.replace(/^import .*;\r?\n/gm, '');
  source = source.replace(/export function /g, 'function ');
  const args = Object.keys(dependencies);
  const values = Object.values(dependencies);
  return new Function(...args, `${source}\nreturn { ${exports.join(', ')} };`)(...values);
}

const { createBrowserSessionKeyValueStore } = loadModule('adapters/storage/browser-key-value-store.js', [
  'createBrowserSessionKeyValueStore'
]);
const { createBrowserIndexedDbKeyValueStore, getBrowserWorkStateStorageKey } = loadModule('adapters/storage/browser-key-value-store.js', [
  'createBrowserIndexedDbKeyValueStore', 'getBrowserWorkStateStorageKey'
]);
const { createConversationRepository } = loadModule('persistence/user-history/conversation-repository.js', [
  'createConversationRepository'
], { createRecordId: ids });
const { createWorkRepository } = loadModule('persistence/ai-state/work-repository.js', [
  'createWorkRepository'
], {
  createRecordId: ids,
  CHANGE_OPERATIONS: ['move_target_class'],
  isReorganizationDiagnosticsEnabled: () => false,
  recordReorganizationPerformanceValues: () => {}
});

function createSessionStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); }
  };
}

test('browser session storage survives repository recreation and retains conversation and pending proposal', async () => {
  const nativeSessionStorage = createSessionStorage();
  const storage = createBrowserSessionKeyValueStore(nativeSessionStorage);
  let now = 100;
  const firstConversations = createConversationRepository({ storage, makeId: () => 'conversation-1', now: () => now++ });
  const firstWorks = createWorkRepository({ storage, makeId: () => 'work-1', now: () => now++ });

  await firstConversations.create();
  await firstConversations.appendMessage({ conversationId: 'conversation-1', role: 'user', text: '整理案を作ってください' });
  await firstConversations.appendMessage({ conversationId: 'conversation-1', role: 'assistant', text: '変更案を作成しました' });
  await firstWorks.create({
    conversationId: 'conversation-1',
    status: 'proposal_review',
    structureContextMode: 'use_existing_structure',
    targetTypes: ['class', 'invalid', 'class'],
    requestedOperations: ['move_target_class'],
    effectiveOperations: ['move_target_class'],
    scope: { editableIds: ['target-1'], dataVersion: 'data-version-1', stateSignature: 'signature-1' },
    checkpoint: { stage: 'proposal_review', targetReviews: [{
      targetId: 'target-1', targetLabel: '対象A', disposition: 'move', reason: '分類が適合',
      destinationId: 'middle-1', destinationLabel: '親A'
    }], proposals: [{
      type: 'move', status: 'pending', alternativeGroupId: 'alt-1', choiceBundleId: 'bundle-1',
      choiceBundleRootId: null, choiceBundleMemberIds: ['proposal-child'],
      excludedOperationIndexes: Array.from({ length: 120 }, (_, index) => index), selectedConflictChoices: { choice: 0 },
      editableIds: ['target-1'], availableIds: ['target-1', 'target-2'], baseFingerprint: 'large-state-fingerprint',
      baseDataHash: 'data-version-1', executionJob: { status: 'partial', expectedFingerprint: 'large-state-fingerprint',
        completedOperationIndexes: Array.from({ length: 120 }, (_, index) => index), failureReason: '途中で中断' },
      proposal: { id: 'proposal-1', title: '移動', summary: '概要', operations: [{ type: 'moveClass' }] }
    }], lastFailure: { code: 'ASSEMBLY_FAILED', message: '統合に失敗', occurredAt: 123 } },
    errorMessage: '統合に失敗'
  });

  const restoredConversations = createConversationRepository({ storage });
  const restoredWorks = createWorkRepository({ storage });
  const conversation = await restoredConversations.get({ conversationId: 'conversation-1' });
  const [work] = await restoredWorks.list({ conversationId: 'conversation-1' });
  assert.deepEqual(conversation.messages.map(({ role, text }) => [role, text]), [
    ['user', '整理案を作ってください'], ['assistant', '変更案を作成しました']
  ]);
  assert.equal(work.status, 'proposal_review');
  assert.equal(work.structureContextMode, 'use_existing_structure');
  assert.deepEqual(work.targetTypes, ['class']);
  assert.equal(work.checkpoint.proposals[0].proposal.id, 'proposal-1');
  assert.equal(work.checkpoint.proposals[0].proposal.summary, '概要');
  assert.deepEqual(work.checkpoint.targetReviews, [{
    targetId: 'target-1', targetLabel: '対象A', disposition: 'move', reason: '分類が適合',
    destinationId: 'middle-1', destinationLabel: '親A'
  }]);
  assert.equal(work.checkpoint.proposals[0].baseDataHash, 'data-version-1');
  assert.equal(work.checkpoint.proposals[0].excludedOperationIndexes.length, 120);
  assert.equal(work.checkpoint.proposals[0].alternativeGroupId, 'alt-1');
  assert.equal(work.checkpoint.proposals[0].choiceBundleMemberIds[0], 'proposal-child');
  assert.deepEqual(work.checkpoint.proposals[0].selectedConflictChoices, { choice: 0 });
  assert.deepEqual(work.scope.editableIds, ['target-1']);
  assert.deepEqual(work.checkpoint.proposals[0].editableIds, ['target-1']);
  assert.deepEqual(work.checkpoint.proposals[0].availableIds, ['target-1', 'target-2']);
  assert.equal(work.checkpoint.proposals[0].baseFingerprint, 'large-state-fingerprint');
  assert.equal(work.checkpoint.proposals[0].executionJob.expectedFingerprint, 'large-state-fingerprint');
  assert.equal(work.checkpoint.proposals[0].executionJob.completedOperationIndexes.length, 120);
  assert.equal(work.checkpoint.proposals[0].executionJob.failureReason, '途中で中断');
  assert.deepEqual(work.checkpoint.lastFailure, { code: 'ASSEMBLY_FAILED', message: '統合に失敗', occurredAt: 123 });
  assert.equal(work.errorMessage, '統合に失敗');
});

test('work repository restores paged reorganization results and iteration checkpoints', async () => {
  const storage = createBrowserSessionKeyValueStore(createSessionStorage());
  const works = createWorkRepository({ storage, makeId: () => 'paged-work', now: () => 100 });
  await works.create({
    conversationId: 'conversation-1', status: 'running',
    scope: { editableIds: ['target-1'], dataVersion: 'v1' },
    checkpoint: { stage: 'reorganization_page_completed', scopeRestorationRevisionCount: 1,
      scopeRestorationNotice: { previousTargetCount: 1, currentTargetCount: 3 }, partialReorganization: {
      remainingIds: ['target-2', 'target-3'], sourceFingerprint: 'before-apply-fingerprint'
    }, pagedReorganization: {
      version: 'paged-reorganization-v1', structurePlanState: 'ready', scopeSignature: 'scope-signature',
      sourceFingerprint: 'fingerprint', sourceStateSignature: '42-abc', pageSize: 40, revisionCount: 1,
      structurePlan: { version: 'fixed-reorganization-structure-v8', targetIds: ['target-1'], targetTypes: ['class', 'invalid'], sourceStateSignature: '42-abc',
        categories: [{ id: 'category-1', kind: 'existing_middle', classId: 'middle-1', label: '既存分類',
          parentId: 'new-middle-1', parentKey: 'new-parent', currentParentId: 'top-old', criteria: '分類基準' }],
        additions: [{ temporaryId: 'new-middle-1', label: '新しい親', parentId: 'top-new', classType: 'middle' }],
        moves: [{ type: 'moveClass', classId: 'middle-1', destinationId: 'new-middle-1' }] },
      pages: [{ id: 'page-1', targetIds: ['target-1'], status: 'completed', result: {
        status: 'proposal_review', message: 'ページ結果',
        targetReviews: [{ targetId: 'target-1', disposition: 'move', destinationId: 'middle-1' }],
        pageSummary: { categories: [{ destinationId: 'middle-1', label: '親', count: 1, definition: '理由' }],
          dispositionCounts: { move: 1 }, holdExamples: [], uncertainties: [] },
        proposals: [{ type: 'proposal', status: 'pending', proposal: {
          id: 'proposal-1', title: '移動', operations: [{ type: 'moveClass', classId: 'target-1', destinationId: 'middle-1' }]
        } }]
      } }]
    } }
  });
  const [restored] = await createWorkRepository({ storage }).list({ conversationId: 'conversation-1' });
  assert.equal(restored.checkpoint.pagedReorganization.version, 'paged-reorganization-v1');
  assert.equal(restored.checkpoint.pagedReorganization.scopeSignature, 'scope-signature');
  assert.equal(restored.checkpoint.pagedReorganization.sourceFingerprint, 'fingerprint');
  assert.equal(restored.checkpoint.pagedReorganization.sourceStateSignature, '42-abc');
  assert.equal(restored.checkpoint.pagedReorganization.revisionCount, 1);
  assert.equal(restored.checkpoint.pagedReorganization.structurePlanState, 'ready');
  assert.equal(restored.checkpoint.scopeRestorationRevisionCount, 1);
  assert.deepEqual(restored.checkpoint.scopeRestorationNotice, { previousTargetCount: 1, currentTargetCount: 3 });
  assert.deepEqual(restored.checkpoint.pagedReorganization.structurePlan.targetIds, ['target-1']);
  assert.deepEqual(restored.checkpoint.pagedReorganization.structurePlan.targetTypes, ['class']);
  assert.equal(restored.checkpoint.pagedReorganization.structurePlan.sourceStateSignature, '42-abc');
  assert.equal(restored.checkpoint.pagedReorganization.structurePlan.categories[0].parentKey, 'new-parent');
  assert.equal(restored.checkpoint.pagedReorganization.structurePlan.categories[0].currentParentId, 'top-old');
  assert.deepEqual(restored.checkpoint.pagedReorganization.structurePlan.moves, [
    { type: 'moveClass', classId: 'middle-1', destinationId: 'new-middle-1' }
  ]);
  assert.deepEqual(restored.checkpoint.partialReorganization.remainingIds, ['target-2', 'target-3']);
  assert.equal(restored.checkpoint.partialReorganization.sourceFingerprint, 'before-apply-fingerprint');
  assert.deepEqual(restored.checkpoint.pagedReorganization.pages[0].result.targetReviews.map((item) => item.targetId), ['target-1']);
  assert.equal(restored.checkpoint.pagedReorganization.pages[0].result.proposals[0].proposal.id, 'proposal-1');
  assert.equal(restored.checkpoint.pagedReorganization.pages[0].result.pageSummary.categories[0].count, 1);
});

test('work repository preserves explicitly cancelled work as a terminal state', async () => {
  const storage = createBrowserSessionKeyValueStore(createSessionStorage());
  const works = createWorkRepository({ storage, makeId: () => 'cancelled-work', now: () => 100 });
  await works.create({ conversationId: 'conversation-1', status: 'cancelled' });
  const [saved] = await createWorkRepository({ storage }).list({ conversationId: 'conversation-1' });
  assert.equal(saved.status, 'cancelled');
});

test('chat startup clears saved conversation and work state before starting a fresh consultation', () => {
  const entry = fs.readFileSync(path.join(root, 'entry.js'), 'utf8');
  assert.match(entry, /sessionStorage\.removeItem\('classEditorChatNextConversations-v1'\)/);
  assert.match(entry, /sessionStorage\.removeItem\('classEditorChatNextWorkState-v1'\)/);
  assert.doesNotMatch(entry, /restoreLatestConversation/);
  assert.match(entry, /await newConsultation\(\)/);
  assert.doesNotMatch(entry, /sessionStorage\.removeItem\('classEditorChatNextApiPreferences-v1'/);
});

test('work repository evicts older records when session storage reaches its quota', async () => {
  const nativeSessionStorage = createSessionStorage();
  let maxCharacters = Infinity;
  const quotaStorage = {
    get(key) { return nativeSessionStorage.getItem(key); },
    set(key, value) {
      if (String(value).length > maxCharacters) return false;
      nativeSessionStorage.setItem(key, value);
      return true;
    }
  };
  let nextId = 0;
  const works = createWorkRepository({ storage: quotaStorage, makeId: () => `work-${++nextId}`, now: () => nextId });
  const first = await works.create({ conversationId: 'conversation-1', status: 'failed' });
  const second = await works.create({ conversationId: 'conversation-1', status: 'running' });
  maxCharacters = JSON.stringify([second]).length + 20;

  const saved = await works.update({ id: second.id, patch: { status: 'proposal_review' } });

  assert.equal(saved, true);
  assert.deepEqual((await works.list({ conversationId: 'conversation-1' })).map(({ id }) => id), [second.id]);
  assert.equal((await works.get({ conversationId: 'conversation-1', workId: first.id })), null);
});

test('indexed DB work storage retries after a transient database open failure', async () => {
  const values = new Map();
  const stores = new Set();
  const database = {
    objectStoreNames: { contains: (name) => stores.has(name) },
    createObjectStore(name) { stores.add(name); },
    transaction() {
      const transaction = {};
      transaction.objectStore = () => ({
        get(key) {
          const request = {};
          queueMicrotask(() => { request.result = values.get(key); transaction.oncomplete?.(); });
          return request;
        },
        put(value, key) {
          const request = { result: key };
          values.set(key, value);
          queueMicrotask(() => transaction.oncomplete?.());
          return request;
        },
        delete(key) {
          const request = { result: undefined };
          values.delete(key);
          queueMicrotask(() => transaction.oncomplete?.());
          return request;
        }
      });
      return transaction;
    }
  };
  let openCount = 0;
  const indexedDb = {
    open() {
      openCount += 1;
      if (openCount === 1) throw new Error('temporary open failure');
      const request = { result: database };
      queueMicrotask(() => {
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    }
  };
  const storage = createBrowserIndexedDbKeyValueStore(indexedDb);

  assert.equal(await storage.set('checkpoint', 'saved'), false);
  assert.equal(await storage.set('checkpoint', 'saved'), true);
  assert.equal(await storage.get('checkpoint'), 'saved');
});

test('work state keys differ between independent page runtimes', () => {
  const firstRuntime = loadModule('adapters/storage/browser-key-value-store.js', ['getBrowserWorkStateStorageKey']);
  const secondRuntime = loadModule('adapters/storage/browser-key-value-store.js', ['getBrowserWorkStateStorageKey']);

  assert.notEqual(firstRuntime.getBrowserWorkStateStorageKey(), secondRuntime.getBrowserWorkStateStorageKey());
});
