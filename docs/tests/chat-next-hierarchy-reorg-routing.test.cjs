const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/app/use-cases/handle-turn.js');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/export function /g, 'function ');
const turnPlanPath = path.join(__dirname, '../web/js/editor/chat-next/conversation/turn-plan.js');
const turnPlanSource = fs.readFileSync(turnPlanPath, 'utf8').replace(/export const /g, 'const ').replace(/export function /g, 'function ');
const { validateTurnPlan } = new Function(`${turnPlanSource}\nreturn { validateTurnPlan };`)();
const featureFlagsPath = path.join(__dirname, '../web/js/editor/chat-next/app/feature-flags.js');
const featureFlagsSource = fs.readFileSync(featureFlagsPath, 'utf8')
  .replace(/^export const /gm, 'const ')
  .replace(/^export function /gm, 'function ');
const { DEFAULT_CHAT_FEATURE_FLAGS, CHAT_RUNTIME_FEATURE_FLAGS, resolveChatFeatureFlags } = new Function(
  `${featureFlagsSource}\nreturn { DEFAULT_CHAT_FEATURE_FLAGS, CHAT_RUNTIME_FEATURE_FLAGS, resolveChatFeatureFlags };`
)();
const unsupportedTextSource = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/conversation/unsupported-part-text.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { formatUnsupportedParts } = new Function(`${unsupportedTextSource}\nreturn { formatUnsupportedParts };`)();
const moveRequestPolicySource = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/app/use-cases/move-request-policy.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { normalizeMoveRequestPlan, normalizeReorganizationTargetPlan } = new Function(
  `${moveRequestPolicySource}\nreturn { normalizeMoveRequestPlan, normalizeReorganizationTargetPlan };`
)();
const batchingSource = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/proposals/proposal-batching.js'), 'utf8')
  .replace(/^export const /gm, 'const ')
  .replace(/^export async function /gm, 'async function ')
  .replace(/^export function /gm, 'function ');
const { TARGET_BATCH_SIZE } = new Function(`${batchingSource}\nreturn { TARGET_BATCH_SIZE };`)();
const { createHandleTurn } = new Function('validateTurnPlan', 'DEFAULT_CHAT_FEATURE_FLAGS', 'formatUnsupportedParts', 'TARGET_BATCH_SIZE', 'normalizeMoveRequestPlan', 'normalizeReorganizationTargetPlan', `${source}\nreturn { createHandleTurn };`)(
  validateTurnPlan, DEFAULT_CHAT_FEATURE_FLAGS, formatUnsupportedParts, TARGET_BATCH_SIZE, normalizeMoveRequestPlan, normalizeReorganizationTargetPlan
);
const plannerPrompt = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/prompts/planning/turn-plan-prompt.js'), 'utf8');
const runtimeSource = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/app/create-browser-runtime.js'), 'utf8');
const entrySource = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/entry.js'), 'utf8');
const aiCapabilitiesSource = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/app/ai-capabilities.js'), 'utf8');
const discussionPromptSource = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/prompts/discussion/discussion-prompt.js'), 'utf8');
const readmeSource = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/README.md'), 'utf8');

test('tool orchestration is disabled by default and accepts only an explicit test override', () => {
  assert.deepEqual(DEFAULT_CHAT_FEATURE_FLAGS, { toolOrchestration: false, toolAdapterStage: 'off' });
  assert.deepEqual(resolveChatFeatureFlags(), { toolOrchestration: false, toolAdapterStage: 'off' });
  assert.deepEqual(resolveChatFeatureFlags({ toolOrchestration: true, unknown: true }), {
    toolOrchestration: true, toolAdapterStage: 'small_moves'
  });
  assert.deepEqual(resolveChatFeatureFlags({ toolAdapterStage: 'reorganization' }), {
    toolOrchestration: true, toolAdapterStage: 'reorganization'
  });
  assert.deepEqual(resolveChatFeatureFlags({ toolAdapterStage: 'unknown' }), {
    toolOrchestration: false, toolAdapterStage: 'off'
  });
  assert.deepEqual(resolveChatFeatureFlags({ toolOrchestration: 'true' }), {
    toolOrchestration: false, toolAdapterStage: 'off'
  });
});

test('disabled tool orchestration stays on the legacy planning path', async () => {
  let plannerCalls = 0;
  let toolCalls = 0;
  const handle = createHandleTurn({
    planTurn: async () => {
      plannerCalls += 1;
      return {
        turnDisposition: 'respond', status: 'ready', taskType: 'read_only', targetTypes: ['class'], summary: '相談', reply: '従来経路の回答',
        changeOperations: [], questions: [], unsupportedParts: [],
        dataNeeds: { hierarchyIndex: false, selectedClassDetails: false, parentContext: 'none', instanceContext: 'none' },
        scopeNeeds: { referenceBeyondSelection: false, changeBeyondSelection: false }
      };
    },
    getConversationState: async () => ({ id: 'conversation-flag-off', activeWorkId: null, activeWork: null }),
    toolOrchestrator: { handleTurn: async () => { toolCalls += 1; return { status: 'tool-path' }; } }
  });
  const result = await handle({ conversationId: 'conversation-flag-off', message: '相談です' });
  assert.equal(result.status, 'responded');
  assert.equal(result.message, '従来経路の回答');
  assert.equal(plannerCalls, 1);
  assert.equal(toolCalls, 0);
});

test('proposal adapters are dynamically imported only when the developer flag is enabled', () => {
  assert.doesNotMatch(runtimeSource, /^import .*from ['"].*\/tools\/move-proposal-adapter/mu);
  assert.match(runtimeSource, /toolAdapterStage === 'small_moves'[\s\S]*?import\('\.\/tools\/move-proposal-adapter/u);
  assert.match(runtimeSource, /toolAdapterStage === 'reorganization'[\s\S]*?import\('\.\/tools\/reorganization-proposal-adapter/u);
  const smallMoveBranch = runtimeSource.split("toolAdapterStage === 'small_moves'")[1].split("toolAdapterStage === 'reorganization'")[0];
  assert.doesNotMatch(smallMoveBranch, /reorganization-proposal-adapter/u);
  assert.match(runtimeSource, /resolvedFeatureFlags\.toolOrchestration[\s\S]*?import\('\.\/tool-orchestrator\.js/u);
});

test('the browser entry enables only the source-controlled small-moves stage', () => {
  const runtimeSetup = entrySource.slice(entrySource.indexOf('runtime = createBrowserChatRuntime({'), entrySource.indexOf('runtime = createBrowserChatRuntime({') + 900);
  assert.match(runtimeSetup, /featureFlags:\s*CHAT_RUNTIME_FEATURE_FLAGS/u);
  assert.deepEqual(CHAT_RUNTIME_FEATURE_FLAGS, { toolOrchestration: true, toolAdapterStage: 'small_moves' });
  assert.doesNotMatch(entrySource, /localStorage\.getItem\([^)]*(?:toolOrchestration|toolAdapterStage)/u);
  assert.match(entrySource, /URLSearchParams\([^)]*\)\.get\('dev'\)\s*===\s*'3'/u);
  assert.match(featureFlagsSource, /Developer-controlled defaults/u);
  assert.match(readmeSource, /公開用コミットを作る前に[\s\S]*?toolOrchestration: false[\s\S]*?toolAdapterStage: 'off'/u);
});

test('AI discussion and proposal loops receive the scoped search tool contract', () => {
  assert.match(aiCapabilitiesSource, /const scopedTools = createReadTools\(editorContext, agentSnapshot\);[\s\S]*?tools: scopedTools\.definitions,[\s\S]*?executeTool: scopedTools\.execute/u);
  assert.match(aiCapabilitiesSource, /const scopedTools = createReadTools\(editorContext, snapshot\);[\s\S]*?tools: scopedTools\.definitions,[\s\S]*?executeTool: scopedTools\.execute/u);
  assert.match(aiCapabilitiesSource, /search_classes_by_name/u);
  assert.match(aiCapabilitiesSource, /scope\.selectedClassesのIDとラベルを選択対象の確定情報として扱い/u);
  assert.match(aiCapabilitiesSource, /parentIdでつながる項目だけを配下に含めます/u);
  assert.match(aiCapabilitiesSource, /descendantTargetCount/u);
  assert.ok(discussionPromptSource.includes('read_direct_children'));
});

test('clarification answers rebuild a snapshot from the saved target scope and rerun proposal evaluation', () => {
  assert.match(entrySource, /selectedIds:\s*savedScope\.editableIds/u);
  assert.match(entrySource, /targetTypes:\s*moveTargetTypesFor\(plan, work\)/u);
  assert.match(entrySource, /workCoordinator\.continueWork\([\s\S]*?workContext:\s*\{[\s\S]*?clarificationHistory:/u);
  assert.match(aiCapabilitiesSource, /確認質問への回答履歴を指示として考慮します/u);
  assert.match(aiCapabilitiesSource, /保存済み編集対象を縮小しません/u);
});

test('structure-card temporary selection is associated with its work and cleared on cancel, completion, or scope change', () => {
  assert.match(entrySource, /pendingStructureNodeSelectionWorkId\s*=\s*result\?\.workId/u);
  assert.match(entrySource, /pendingStructureSelectionSourceIds\s*=\s*getCurrentSelectionRoots\(\)/u);
  assert.match(entrySource, /JSON\.stringify\(currentSelectionRoots\) !== JSON\.stringify\(pendingStructureSelectionSourceIds\)[\s\S]*?clearPendingStructureSelection\(\)/u);
  assert.match(entrySource, /result\?\.status === 'cancelled' \|\| result\?\.status === 'completed' \|\| result\?\.status === 'stale'[\s\S]*?clearPendingStructureSelection\(\)/u);
  assert.match(entrySource, /function cancelRequest\(\)[\s\S]*?clearPendingStructureSelection\(\)/u);
  assert.match(runtimeSource, /status:\s*'cancelled', pendingInteraction:\s*null/u);
});

test('enabled tool orchestration dispatches to the injected handler without running the legacy planner', async () => {
  let plannerCalls = 0;
  let receivedInput;
  const handle = createHandleTurn({
    featureFlags: resolveChatFeatureFlags({ toolOrchestration: true }),
    planTurn: async () => { plannerCalls += 1; throw new Error('legacy planner should not run'); },
    getConversationState: async () => ({ id: 'conversation-flag-on', activeWorkId: null, activeWork: null, pendingInteraction: null }),
    toolOrchestrator: { handleTurn: async (input) => { receivedInput = input; return { status: 'tool-path' }; } }
  });
  const request = { conversationId: 'conversation-flag-on', message: '整理して', uiSnapshot: { selectedIds: ['local-id'] } };
  const result = await handle(request);
  assert.equal(result.status, 'tool-path');
  assert.equal(plannerCalls, 0);
  assert.deepEqual(Object.keys(receivedInput).sort(), ['conversationId', 'conversationState', 'message', 'onProgress', 'prepareClassChanges', 'signal', 'uiSnapshot'].sort());
  assert.equal(typeof receivedInput.prepareClassChanges, 'function');
});

test('orchestrator exceptions fall back to the legacy planner and responder', async () => {
  let plannerCalls = 0;
  const handle = createHandleTurn({
    featureFlags: resolveChatFeatureFlags({ toolOrchestration: true }),
    toolOrchestrator: { handleTurn: async () => { throw new Error('mock selector failure'); } },
    planTurn: async () => {
      plannerCalls += 1;
      return {
        turnDisposition: 'respond', status: 'ready', taskType: 'read_only', targetTypes: ['class'], summary: '相談', reply: '旧経路で回答',
        changeOperations: [], questions: [], unsupportedParts: [],
        dataNeeds: { hierarchyIndex: false, selectedClassDetails: false, parentContext: 'none', instanceContext: 'none' },
        scopeNeeds: { referenceBeyondSelection: false, changeBeyondSelection: false }
      };
    },
    getConversationState: async () => ({ id: 'conversation-fallback', activeWorkId: null, activeWork: null })
  });
  const result = await handle({ conversationId: 'conversation-fallback', message: '相談です' });
  assert.equal(result.status, 'responded');
  assert.equal(result.message, '旧経路で回答');
  assert.equal(plannerCalls, 1);
});

test('hypothetical move questions stay read-only even if the planner proposes starting work', async () => {
  let plannerCalls = 0;
  let orchestratorCalls = 0;
  let discussionCalls = 0;
  let startedWork = false;
  let retrievalCalls = 0;
  const handle = createHandleTurn({
    featureFlags: resolveChatFeatureFlags({ toolOrchestration: true }),
    toolOrchestrator: { handleTurn: async () => { orchestratorCalls += 1; return { route: 'legacy' }; } },
    planTurn: async () => { plannerCalls += 1; return mutationPlan(['move_target_class']); },
    getConversationState: async () => ({ id: 'conversation-consult', activeWorkId: null, activeWork: null, pendingInteraction: null }),
    retrieveContextForPlan: async ({ uiSnapshot }) => { retrievalCalls += 1; return uiSnapshot; },
    discussionResponder: { respond: async ({ plan }) => {
      discussionCalls += 1;
      assert.equal(plan.taskType, 'read_only');
      assert.deepEqual(plan.changeOperations, []);
      return { status: 'responded', message: '移動した場合の結果を説明します。' };
    } },
    workCoordinator: { startWork: async () => { startedWork = true; throw new Error('consultation must not start work'); } }
  });
  const result = await handle({
    conversationId: 'conversation-consult',
    message: '選んだクラスを別の親クラスに移したらどうなる？',
    uiSnapshot: { scopeSnapshot: { context: { classes: [] } } }
  });
  assert.equal(result.status, 'responded');
  assert.equal(plannerCalls, 1);
  assert.equal(orchestratorCalls, 0);
  assert.equal(discussionCalls, 1);
  assert.equal(retrievalCalls, 1);
  assert.equal(startedWork, false);
});

test('a question during structure approval is answered read-only while the pending work remains intact', async () => {
  let orchestrationCalls = 0;
  let continuationCalls = 0;
  let responsePlan;
  const pendingInteraction = {
    id: 'reorganization-structure-approval', question: '構造案を確認してください。',
    structureItems: [{ key: 'middle-1', label: '地域支援', kind: '新設' }]
  };
  const handle = createHandleTurn({
    featureFlags: resolveChatFeatureFlags({ toolOrchestration: true }),
    toolOrchestrator: { handleTurn: async () => { orchestrationCalls += 1; return { route: 'handled' }; } },
    planTurn: async () => ({
      ...mutationPlan([]), turnDisposition: 'respond', taskType: 'read_only', reply: '',
      dataNeeds: { hierarchyIndex: true, selectedClassDetails: false, parentContext: 'none', instanceContext: 'none' }
    }),
    getConversationState: async () => ({
      id: 'conversation-pending-consult', activeWorkId: 'work-structure-1',
      activeWork: { status: 'awaiting_user' }, pendingInteraction
    }),
    discussionResponder: { respond: async ({ plan }) => {
      responsePlan = plan;
      return { status: 'responded', message: 'この構造案は役割の違いで分けています。' };
    } },
    workCoordinator: { continueWork: async () => { continuationCalls += 1; throw new Error('consultation must not resume work'); } }
  });
  const result = await handle({ conversationId: 'conversation-pending-consult', message: 'この案の考え方を教えて' });
  assert.equal(result.status, 'responded');
  assert.equal(result.pendingWorkPreserved, true);
  assert.equal(result.pendingInteraction, pendingInteraction);
  assert.equal(result.workId, 'work-structure-1');
  assert.equal(responsePlan.turnDisposition, 'respond');
  assert.deepEqual(responsePlan.changeOperations, []);
  assert.equal(orchestrationCalls, 0);
  assert.equal(continuationCalls, 0);
});

test('structure revision feedback is routed by the turn planner instead of keyword matching', async () => {
  let plannerInput;
  let pendingAnswer;
  const pendingInteraction = {
    id: 'reorganization-structure-approval', question: '構造案を確認してください。',
    structureItems: [{ key: 'middle-1', label: '自然環境保全', kind: '新設' }]
  };
  const plan = { ...mutationPlan([]), turnDisposition: 'answer_pending', taskType: 'change' };
  const handle = createHandleTurn({
    planTurn: async (input) => { plannerInput = input; return plan; },
    getConversationState: async () => ({
      id: 'conversation-structure-revision', activeWorkId: 'work-structure-2',
      activeWork: { status: 'awaiting_user' }, pendingInteraction
    }),
    pendingAnswerHandler: { answer: async (input) => { pendingAnswer = input; return { status: 'awaiting_user', pendingInteraction }; } },
    workCoordinator: { continueWork: async () => { throw new Error('pending handler owns resumption'); } }
  });
  const result = await handle({
    conversationId: 'conversation-structure-revision',
    message: '自然環境保全は分類をふやして'
  });

  assert.equal(plannerInput.message, '自然環境保全は分類をふやして');
  assert.equal(plannerInput.conversationState.pendingInteraction, pendingInteraction);
  assert.equal(pendingAnswer.message, '自然環境保全は分類をふやして');
  assert.equal(result.status, 'awaiting_user');
});

test('explicit structure approval bypasses turn planning and resumes the saved work', async () => {
  let plannerCalls = 0;
  let pendingAnswer;
  const pendingInteraction = {
    id: 'reorganization-structure-approval', question: '構造案を確認してください。',
    structureItems: [{ key: 'new:middle-1', label: '地域支援', kind: '新設' }]
  };
  const handle = createHandleTurn({
    planTurn: async () => { plannerCalls += 1; throw new Error('explicit approval should bypass turn planning'); },
    getConversationState: async () => ({
      id: 'conversation-structure-approval', activeWorkId: 'work-structure-approval',
      activeWork: { status: 'awaiting_user', targetTypes: ['class'] }, pendingInteraction
    }),
    pendingAnswerHandler: { answer: async (input) => {
      pendingAnswer = input;
      return { status: 'proposal_review', message: '移動案を作成しました。' };
    } }
  });
  const result = await handle({
    conversationId: 'conversation-structure-approval', message: 'この構造案で続ける'
  });
  assert.equal(result.status, 'proposal_review');
  assert.equal(plannerCalls, 0);
  assert.equal(pendingAnswer.pendingInteraction, pendingInteraction);
  assert.equal(pendingAnswer.plan.turnDisposition, 'answer_pending');
  assert.deepEqual(pendingAnswer.plan.changeOperations, []);
});

test('scope mismatch choice bypasses turn planning and explicitly resumes a replan', async () => {
  let plannerCalls = 0;
  let pendingAnswer;
  const pendingInteraction = {
    id: 'reorganization-scope-mismatch',
    question: '確認済み案と現在の対象範囲が一致しません。',
    options: ['現在の対象範囲で構造案を作り直す', '再編を中止する']
  };
  const handle = createHandleTurn({
    planTurn: async () => { plannerCalls += 1; throw new Error('scope choice should bypass turn planning'); },
    getConversationState: async () => ({
      id: 'conversation-scope-mismatch', activeWorkId: 'work-scope-mismatch',
      activeWork: { status: 'awaiting_user', targetTypes: ['class'] }, pendingInteraction
    }),
    pendingAnswerHandler: { answer: async (input) => {
      pendingAnswer = input;
      return { status: 'awaiting_user', pendingInteraction };
    } }
  });
  const result = await handle({
    conversationId: 'conversation-scope-mismatch',
    message: '現在の対象範囲で構造案を作り直す'
  });
  assert.equal(result.status, 'awaiting_user');
  assert.equal(plannerCalls, 0);
  assert.equal(pendingAnswer.pendingInteraction, pendingInteraction);
  assert.equal(pendingAnswer.plan.turnDisposition, 'answer_pending');
});

test('an unclear answer to a scope mismatch preserves the pending choice without planning', async () => {
  let plannerCalls = 0;
  let pendingAnswerCalls = 0;
  const pendingInteraction = {
    id: 'reorganization-scope-mismatch',
    question: '確認済み案と現在の対象範囲が一致しません。',
    options: ['現在の対象範囲で構造案を作り直す', '再編を中止する']
  };
  const handle = createHandleTurn({
    planTurn: async () => { plannerCalls += 1; throw new Error('scope choice should remain pending'); },
    getConversationState: async () => ({
      id: 'conversation-scope-mismatch-unclear', activeWorkId: 'work-scope-mismatch-unclear',
      activeWork: { status: 'awaiting_user', targetTypes: ['class'] }, pendingInteraction
    }),
    pendingAnswerHandler: { answer: async () => { pendingAnswerCalls += 1; } }
  });
  const result = await handle({
    conversationId: 'conversation-scope-mismatch-unclear', message: 'どういう意味？'
  });
  assert.equal(result.status, 'awaiting_user');
  assert.equal(result.pendingWorkPreserved, true);
  assert.equal(result.pendingInteraction, pendingInteraction);
  assert.equal(plannerCalls, 0);
  assert.equal(pendingAnswerCalls, 0);
});

test('direct structure label edits resume the pending plan without asking the turn planner for new operations', async () => {
  let plannerCalls = 0;
  let receivedPendingAnswer;
  const pendingInteraction = { id: 'reorganization-structure-approval', question: '構造案を確認してください。' };
  const handle = createHandleTurn({
    planTurn: async () => { plannerCalls += 1; throw new Error('direct label edits should bypass turn planning'); },
    getConversationState: async () => ({
      id: 'conversation-direct-label-edit', activeWorkId: 'work-label-edit',
      activeWork: { status: 'awaiting_user', targetTypes: ['class'] }, pendingInteraction
    }),
    pendingAnswerHandler: { answer: async (input) => {
      receivedPendingAnswer = input;
      return { status: 'awaiting_user', pendingInteraction };
    } }
  });
  const result = await handle({
    conversationId: 'conversation-direct-label-edit',
    message: '編集したラベルで再計画',
    uiSnapshot: {
      directStructureLabelReplan: true,
      selectedStructureNodes: [{ key: 'new:N1', label: '重複しない分類', directLabelOverride: true }]
    }
  });
  assert.equal(result.status, 'awaiting_user');
  assert.equal(plannerCalls, 0);
  assert.equal(receivedPendingAnswer.plan.turnDisposition, 'answer_pending');
  assert.deepEqual(receivedPendingAnswer.plan.changeOperations, []);
  assert.equal(receivedPendingAnswer.uiSnapshot.directStructureLabelReplan, true);
});

test('chat label correction requests resume structure planning without requiring a manual label override', async () => {
  let plannerCalls = 0;
  let receivedPendingAnswer;
  const pendingInteraction = { id: 'reorganization-structure-approval', question: '構造案を確認してください。' };
  const handle = createHandleTurn({
    planTurn: async () => { plannerCalls += 1; throw new Error('label correction should use the pending structure plan'); },
    getConversationState: async () => ({
      id: 'conversation-label-correction', activeWorkId: 'work-label-correction',
      activeWork: { status: 'awaiting_user', targetTypes: ['class'] }, pendingInteraction
    }),
    pendingAnswerHandler: { answer: async (input) => {
      receivedPendingAnswer = input;
      return { status: 'awaiting_user', pendingInteraction };
    } }
  });
  const result = await handle({
    conversationId: 'conversation-label-correction', message: '選択した名称をもっと分かりやすく修正して',
    uiSnapshot: { directStructureLabelReplan: true, directStructureLabelAction: 'replan',
      selectedStructureNodes: [{ key: 'new:N1', label: '地域支援', kind: '新設' }] }
  });
  assert.equal(result.status, 'awaiting_user');
  assert.equal(plannerCalls, 0);
  assert.equal(receivedPendingAnswer.plan.turnDisposition, 'answer_pending');
  assert.deepEqual(receivedPendingAnswer.plan.changeOperations, []);
  assert.equal(receivedPendingAnswer.uiSnapshot.directStructureLabelAction, 'replan');
});

test('an unrelated question during addition approval preserves the pending confirmation', async () => {
  let continuationCalls = 0;
  const pendingInteraction = {
    id: 'move-structure-addition-approval',
    question: '新しいクラスの追加を許可しますか？',
    options: ['追加を許可する', '既存クラスだけで進める']
  };
  const handle = createHandleTurn({
    planTurn: async () => mutationPlan(['move_target_class']),
    getConversationState: async () => ({
      id: 'conversation-pending-addition', activeWorkId: 'work-add-1',
      activeWork: { status: 'awaiting_user' }, pendingInteraction
    }),
    discussionResponder: { respond: async ({ plan }) => {
      assert.equal(plan.turnDisposition, 'respond');
      assert.deepEqual(plan.changeOperations, []);
      return { status: 'responded', message: '既存分類先との関係を説明します。' };
    } },
    workCoordinator: { continueWork: async () => { continuationCalls += 1; } }
  });
  const result = await handle({ conversationId: 'conversation-pending-addition', message: 'なぜ新しいクラスが必要なの？' });
  assert.equal(result.pendingWorkPreserved, true);
  assert.equal(result.pendingInteraction, pendingInteraction);
  assert.equal(continuationCalls, 0);
});

test('an explicit cancellation closes the active work without entering the planner', async () => {
  let plannerCalls = 0;
  let cancelled;
  const handle = createHandleTurn({
    planTurn: async () => { plannerCalls += 1; throw new Error('cancel should be routed before planning'); },
    getConversationState: async () => ({
      id: 'conversation-cancel', activeWorkId: 'work-cancel-1',
      activeWork: { status: 'awaiting_user' },
      pendingInteraction: { id: 'reorganization-structure-approval', question: '構造案を確認してください。' }
    }),
    cancelWork: async (input) => { cancelled = input; return { status: 'cancelled', workId: input.workId }; }
  });
  const result = await handle({ conversationId: 'conversation-cancel', message: '再編を中止する' });
  assert.equal(result.status, 'cancelled');
  assert.equal(cancelled.workId, 'work-cancel-1');
  assert.equal(plannerCalls, 0);
});

test('explicit move proposal requests are not treated as consultations', () => {
  // The request asks for an actionable proposal and a preview, despite including
  // explanatory wording that might otherwise look like a question.
  const plan = mutationPlan(['move_target_class']);
  const handle = createHandleTurn({
    planTurn: async () => plan,
    getConversationState: async () => ({ id: 'conversation-proposal', activeWorkId: null, activeWork: null, pendingInteraction: null }),
    authorizeRequestedOperations: async ({ requestedOperations }) => requestedOperations,
    createWorkContext: async () => ({ scope: { editableIds: ['target-1'] } }),
    workCoordinator: { startWork: async () => ({ status: 'proposal_review' }) }
  });
  return handle({
    conversationId: 'conversation-proposal',
    message: '選んだクラスの移動先を提案して、プレビューで確認できるようにして。',
    uiSnapshot: { scopeSnapshot: {
      editableIds: ['target-1'], selectedIds: ['target-1'], selectedClasses: [{ id: 'target-1' }],
      opaqueIdByLocalId: new Map([['target-1', 'target-1']]),
      localIdByOpaqueId: new Map([['target-1', 'target-1']]),
      context: { classes: [{ id: 'target-1', type: 'class', access: 'editable' }] }
    } }
  }).then((result) => assert.equal(result.status, 'proposal_review'));
});

test('reorganization planning enables middle class additions when classification needs them', () => {
  assert.match(plannerPrompt, /add_middle_classも許可対象に含めます/u);
  assert.match(plannerPrompt, /rebuild_subclassesでは選択された上位・中間クラスを範囲の根として扱い/u);
  assert.match(plannerPrompt, /targetTypesはclass、移動操作はmove_target_class/u);
  assert.match(plannerPrompt, /改名・削除は明示的な依頼がある場合だけ/u);
  assert.match(plannerPrompt, /「今の分類先の中で移して」「既存の枠のまま組み換えて」はexisting/u);
  assert.match(plannerPrompt, /「分類のまとまりを作り直して」「複数の分類をまとめて再設計して」はdesign/u);
  assert.match(plannerPrompt, /新しい分類を一つ追加するだけならexistingの追加操作/u);
});

test('asks whether to use the current structure before starting a rebuild', async () => {
  const plan = {
    turnDisposition: 'start_work', status: 'ready', taskType: 'change',
    structureMode: 'existing', reorganizationStyle: 'rebuild_subclasses', targetTypes: ['class'],
    summary: '選択範囲を再編する', reply: '対象を確認します。',
    changeOperations: ['move_target_class', 'add_middle_class'], questions: [], unsupportedParts: [],
    dataNeeds: { hierarchyIndex: true, selectedClassDetails: true, parentContext: 'ancestor_chain', instanceContext: 'none' },
    scopeNeeds: { referenceBeyondSelection: false, changeBeyondSelection: false },
    executionBrief: { objective: '選択範囲の分類を再編する', successCriteria: [], expectedResult: '変更案' }
  };
  let received;
  const handle = createHandleTurn({
    planTurn: async () => plan,
    getConversationState: async () => ({ id: 'conversation-1', activeWorkId: null, activeWork: null, pendingInteraction: null }),
    authorizeRequestedOperations: async ({ requestedOperations }) => requestedOperations,
    createWorkContext: async () => ({ scope: { editableIds: ['class-1'] }, scopeSnapshot: { editableIds: ['class-1'] } }),
    workCoordinator: {
      startWork: async (input) => { received = input; return { status: 'proposal_review' }; },
      awaitUser: async (input) => { received = input; return { id: 'work-1' }; }
    }
  });

  const result = await handle({ conversationId: 'conversation-1', message: '選択範囲を再編して', uiSnapshot: null });
  assert.equal(result.status, 'awaiting_user');
  assert.equal(received.plan.structureMode, 'design');
  assert.deepEqual(received.requestedOperations, ['move_target_class', 'add_middle_class']);
  assert.deepEqual(received.effectiveOperations, ['move_target_class', 'add_middle_class']);
  assert.equal(received.pendingInteraction.id, 'reorganization-structure-context-choice');
  assert.deepEqual(received.pendingInteraction.options, ['選択対象から新しい構造を作る', '現在の構成を参考にして整理する']);
});

test('keeps reorganization target counts uncapped while asking for the structure context choice', async () => {
  const plan = {
    ...mutationPlan(['move_target_class']), structureMode: 'design', reorganizationStyle: 'rebuild_subclasses',
    changeOperations: ['move_target_class'], status: 'ready'
  };
  let received;
  const handle = createHandleTurn({
    planTurn: async () => plan,
    getConversationState: async () => ({ id: 'conversation-1', activeWorkId: null, activeWork: null, pendingInteraction: null }),
    authorizeRequestedOperations: async ({ requestedOperations }) => requestedOperations,
    createWorkContext: async () => ({ scope: { editableIds: Array.from({ length: 101 }, (_, i) => `c-${i}`) } }),
    workCoordinator: {
      startWork: async (input) => { received = input; return { status: 'proposal_review' }; },
      awaitUser: async (input) => { received = input; return { id: 'work-1' }; }
    }
  });
  const result = await handle({ conversationId: 'conversation-1', message: '再編して' });
  assert.equal(result.status, 'awaiting_user');
  assert.equal(received.workContext.scope.editableIds.length, 101);
});

test('reorganization infers editable subclass targets before asking how to use the current structure', async () => {
  const plan = {
    ...mutationPlan(['move_middle_class', 'move_target_class']),
    structureMode: 'design', reorganizationStyle: 'rebuild_subclasses', targetTypes: ['middle', 'class']
  };
  const rootScope = {
    editableIds: ['top-1'], selectedIds: ['top-1'], targetTypes: ['top'],
    context: { classes: [{ id: 'C1', type: 'top', label: '対策', access: 'editable' }] }
  };
  const branchScope = {
    editableIds: ['middle-1', 'target-1'], selectedIds: ['top-1', 'middle-1', 'target-1'],
    opaqueIdByLocalId: new Map([['top-1', 'C1'], ['middle-1', 'C2'], ['target-1', 'C3']]),
    localIdByOpaqueId: new Map([['C1', 'top-1'], ['C2', 'middle-1'], ['C3', 'target-1']]),
    targetTypes: ['middle', 'class'],
    context: { classes: [
      { id: 'C1', type: 'top', label: '対策', access: 'reference_only' },
      { id: 'C2', type: 'middle', label: '防止', parentId: 'C1', access: 'editable' },
      { id: 'C3', type: 'class', label: '予防', parentId: 'C2', access: 'editable' }
    ] }
  };
  let received;
  const handle = createHandleTurn({
    planTurn: async () => { throw new Error('tool-selected plan should be used'); },
    getConversationState: async () => ({ id: 'conversation-1', activeWorkId: null, activeWork: null, pendingInteraction: null }),
    expandReorganizationScope: async ({ uiSnapshot, targetTypes }) => {
      assert.deepEqual(targetTypes, ['class']);
      assert.deepEqual(uiSnapshot.scopeSnapshot.selectedIds, ['top-1']);
      return { ...uiSnapshot, selectedIds: branchScope.selectedIds, scopeSnapshot: branchScope, scopeContext: branchScope.context };
    },
    authorizeRequestedOperations: async ({ requestedOperations }) => requestedOperations,
    createWorkContext: async ({ uiSnapshot }) => ({ scope: uiSnapshot.scopeSnapshot, scopeSnapshot: uiSnapshot.scopeSnapshot }),
    workCoordinator: {
      startWork: async (input) => { received = input; return { status: 'proposal_review' }; },
      awaitUser: async (input) => { received = input; return { id: 'work-1' }; }
    }
  });

  const result = await handle({
    conversationId: 'conversation-1', message: '対策のサブクラスを再編して',
    toolSelectedPlan: { ...plan, changeOperations: plan.changeOperations },
    uiSnapshot: { selectedIds: ['top-1'], scopeSnapshot: rootScope, scopeContext: rootScope.context }
  });
  assert.equal(result.status, 'awaiting_user');
  assert.deepEqual(received.workContext.scope.editableIds, ['target-1']);
  assert.equal(received.plan.structureMode, 'design');
  assert.deepEqual(received.plan.targetTypes, ['class']);
  assert.deepEqual(received.requestedOperations, ['move_target_class']);
});

test('subclass rebuild keeps descendant leaf classes in scope while asking how to use the current structure', async () => {
  const plan = {
    ...mutationPlan(['move_middle_class', 'add_middle_class']),
    structureMode: 'design', reorganizationStyle: 'rebuild_subclasses', targetTypes: ['middle']
  };
  const rootScope = {
    editableIds: ['middle-1'], selectedIds: ['middle-1'], targetTypes: ['middle'],
    context: { classes: [{ id: 'C1', type: 'middle', label: '旧分類', access: 'editable' }] }
  };
  const branchScope = {
    editableIds: ['leaf-1', 'leaf-2'], selectedIds: ['middle-1', 'leaf-1', 'leaf-2'],
    targetTypes: ['class'],
    opaqueIdByLocalId: new Map([['middle-1', 'C1'], ['leaf-1', 'C2'], ['leaf-2', 'C3']]),
    localIdByOpaqueId: new Map([['C1', 'middle-1'], ['C2', 'leaf-1'], ['C3', 'leaf-2']]),
    context: { classes: [
      { id: 'C1', type: 'middle', label: '旧分類', access: 'reference_only' },
      { id: 'C2', type: 'class', label: '対象A', parentId: 'C1', access: 'editable' },
      { id: 'C3', type: 'class', label: '対象B', parentId: 'C1', access: 'editable' }
    ] }
  };
  let received;
  const handle = createHandleTurn({
    planTurn: async () => plan,
    getConversationState: async () => ({ id: 'conversation-reorg-targets', activeWorkId: null, activeWork: null, pendingInteraction: null }),
    expandReorganizationScope: async ({ uiSnapshot, targetTypes }) => {
      assert.deepEqual(targetTypes, ['class']);
      assert.deepEqual(uiSnapshot.scopeSnapshot.selectedIds, ['middle-1']);
      return { ...uiSnapshot, selectedIds: branchScope.selectedIds, scopeSnapshot: branchScope, scopeContext: branchScope.context };
    },
    authorizeRequestedOperations: async ({ requestedOperations }) => requestedOperations,
    createWorkContext: async ({ uiSnapshot }) => ({ scope: uiSnapshot.scopeSnapshot, scopeSnapshot: uiSnapshot.scopeSnapshot }),
    workCoordinator: {
      startWork: async (input) => { received = input; return { status: 'proposal_review' }; },
      awaitUser: async (input) => { received = input; return { id: 'work-1' }; }
    }
  });

  const result = await handle({
    conversationId: 'conversation-reorg-targets', message: '選択した中間クラスの配下を再編して',
    uiSnapshot: { selectedIds: ['middle-1'], scopeSnapshot: rootScope, scopeContext: rootScope.context }
  });
  assert.equal(result.status, 'awaiting_user');
  assert.deepEqual(received.workContext.scope.editableIds, ['leaf-1', 'leaf-2']);
  assert.deepEqual(received.plan.targetTypes, ['class']);
  assert.deepEqual(received.plan.requestedOperations, ['move_target_class', 'add_middle_class']);
});

test('subclass rebuild asks for a valid scope when the selected parent has no descendant leaf classes', async () => {
  const plan = {
    ...mutationPlan(['move_middle_class', 'add_middle_class']),
    structureMode: 'design', reorganizationStyle: 'rebuild_subclasses', targetTypes: ['middle']
  };
  let started = false;
  const handle = createHandleTurn({
    planTurn: async () => plan,
    getConversationState: async () => ({ id: 'conversation-empty-reorg', activeWorkId: null, activeWork: null, pendingInteraction: null }),
    expandReorganizationScope: async ({ targetTypes }) => ({
      scopeSnapshot: { editableIds: [], selectedIds: ['middle-1'], targetTypes },
      scopeContext: { classes: [{ id: 'C1', type: 'middle', label: '旧分類', access: 'reference_only' }] }
    }),
    workCoordinator: {
      startWork: async () => { started = true; return { status: 'proposal_review' }; },
      awaitUser: async () => { throw new Error('an empty descendant scope must not start work'); }
    }
  });
  const result = await handle({
    conversationId: 'conversation-empty-reorg', message: '選択した中間クラスの配下を再編して',
    uiSnapshot: { selectedIds: ['middle-1'], scopeSnapshot: { editableIds: ['middle-1'], selectedIds: ['middle-1'], context: { classes: [{ id: 'C1', type: 'middle', label: '旧分類', access: 'editable' }] } } }
  });
  assert.equal(result.status, 'needs_clarification');
  assert.match(result.questions[0], /配下に再編対象となる末端クラスがありません/u);
  assert.equal(started, false);
});

function mutationPlan(changeOperations) {
  return {
    turnDisposition: 'start_work', status: 'ready', taskType: 'change', targetTypes: ['class'],
    structureMode: 'existing', reorganizationStyle: 'targeted_adjustment',
    summary: '選択範囲の分類を整理する', reply: '対象を確認します。',
    changeOperations, questions: [], unsupportedParts: [],
    dataNeeds: { hierarchyIndex: false, selectedClassDetails: false, parentContext: 'none', instanceContext: 'none' },
    scopeNeeds: { referenceBeyondSelection: false, changeBeyondSelection: false },
    executionBrief: { objective: '選択範囲を整理する', successCriteria: [], expectedResult: '変更案' }
  };
}

test('a move request asks about additions instead of entering structural design directly', () => {
  const plan = {
    ...mutationPlan(['move_target_class', 'add_middle_class']),
    structureMode: 'design', reorganizationStyle: 'rebuild_subclasses'
  };
  const result = normalizeMoveRequestPlan('選んだクラスの移動先を提案して', plan);
  assert.equal(result.status, 'needs_clarification');
  assert.equal(result.structureMode, 'existing');
  assert.equal(result.questions[0].id, 'move-structure-addition-approval');
  assert.match(result.questions[0].text, /必要な上位クラスや中間クラスを追加/u);
});

test('an answer preferring the closest existing destination resumes the original move request without structure review', () => {
  const plan = {
    ...mutationPlan(['move_target_class', 'add_middle_class']),
    status: 'needs_clarification', turnDisposition: 'start_work',
    structureMode: 'design', reorganizationStyle: 'rebuild_subclasses',
    questions: [{ id: 'hold-policy', text: '判断が割れるクラスは判断保留にしますか？', options: [] }]
  };
  const result = normalizeMoveRequestPlan('いいえ。名称から最も近い分類先を推定する', plan, [
    { role: 'user', text: '選んだクラスの移動先を提案して。理由つきで分けて。' },
    { role: 'assistant', text: '判断が割れるクラスは判断保留にしますか？' }
  ]);
  assert.equal(result.status, 'ready');
  assert.equal(result.turnDisposition, 'start_work');
  assert.equal(result.structureMode, 'existing');
  assert.equal(result.reorganizationStyle, 'targeted_adjustment');
  assert.deepEqual(result.changeOperations, ['move_target_class']);
  assert.deepEqual(result.questions, []);
});

test('an explicit addition approval in the clarification answer keeps the move and approved additions without design mode', () => {
  const plan = {
    ...mutationPlan(['move_target_class', 'add_middle_class']),
    structureMode: 'design', reorganizationStyle: 'rebuild_subclasses'
  };
  const result = normalizeMoveRequestPlan('必要なら上位・中間クラスの追加を許可する', plan, [
    { role: 'user', text: '選んだクラスの移動先を提案して。' }
  ]);
  assert.equal(result.status, 'ready');
  assert.equal(result.structureMode, 'existing');
  assert.equal(result.reorganizationStyle, 'targeted_adjustment');
  assert.deepEqual(result.changeOperations, ['move_target_class', 'add_middle_class']);
  assert.deepEqual(result.questions, []);
});

test('both move prompt examples declare the intended class-addition policy', () => {
  const examplesPath = path.join(__dirname, '../web/js/editor/chat-next/ui/composer/prompt-examples.js');
  const examplesSource = fs.readFileSync(examplesPath, 'utf8');
  const configPath = path.join(__dirname, '../web/data/config/ai-prompt-examples.json');
  const configuredExamples = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const prompts = [examplesSource, ...configuredExamples.map((item) => item.prompt)].join('\n');
  assert.match(prompts, /既存クラスへの移動案（追加なし）/u);
  assert.match(prompts, /新しいクラスは追加しない/u);
  assert.match(prompts, /新設クラスを含む移動案（追加あり）/u);
  assert.match(prompts, /新しい親クラスや中間クラスの追加も許可/u);
});

test('a move request with addition explicitly allowed remains an existing-destination proposal, not structure approval', () => {
  const plan = {
    ...mutationPlan(['move_target_class', 'add_middle_class']),
    structureMode: 'design', reorganizationStyle: 'rebuild_subclasses'
  };
  const result = normalizeMoveRequestPlan(
    '選んだクラスの移動先を提案して。必要に応じて新しい中間クラスの追加も許可する。', plan
  );
  assert.equal(result.status, 'ready');
  assert.equal(result.structureMode, 'existing');
  assert.equal(result.reorganizationStyle, 'targeted_adjustment');
  assert.deepEqual(result.changeOperations, ['move_target_class', 'add_middle_class']);
  assert.deepEqual(result.questions, []);
});

test('a question asking whether a move destination is suitable stays in consultation routing', async () => {
  let toolCalls = 0;
  let workCalls = 0;
  const handle = createHandleTurn({
    featureFlags: resolveChatFeatureFlags({ toolOrchestration: true }),
    toolOrchestrator: { handleTurn: async () => { toolCalls += 1; return { status: 'tool-path' }; } },
    planTurn: async () => mutationPlan(['move_target_class']),
    getConversationState: async () => ({ id: 'conversation-move-question', activeWorkId: null, activeWork: null, pendingInteraction: null }),
    discussionResponder: { respond: async ({ plan }) => {
      assert.equal(plan.turnDisposition, 'respond');
      assert.deepEqual(plan.changeOperations, []);
      return { status: 'responded', message: '移動先の適合性を説明します。' };
    } },
    workCoordinator: { startWork: async () => { workCalls += 1; } }
  });
  const result = await handle({ conversationId: 'conversation-move-question', message: 'このクラスを移動したらどうなる？' });
  assert.equal(result.status, 'responded');
  assert.equal(toolCalls, 0);
  assert.equal(workCalls, 0);
});

function createMutationHandle(plan, startWork) {
  return createHandleTurn({
    planTurn: async () => plan,
    getConversationState: async () => ({ id: 'conversation-1', activeWorkId: null, activeWork: null, pendingInteraction: null }),
    authorizeRequestedOperations: async ({ requestedOperations }) => requestedOperations,
    createWorkContext: async () => ({ scope: { editableIds: ['target-1'] } }),
    workCoordinator: { startWork }
  });
}

test('does not create a delete proposal unless the user explicitly requested deletion', async () => {
  let started = 0;
  const handle = createMutationHandle(mutationPlan(['delete_middle_class']), async () => { started += 1; });
  const result = await handle({ conversationId: 'conversation-1', message: '選択範囲を整理してください' });
  assert.equal(result.status, 'needs_clarification');
  assert.match(result.questions[0].text, /削除.*明示/u);
  assert.deepEqual(result.questions[0].options.map((option) => option.label), ['削除を含めて進める', '削除なしで進める']);
  assert.equal(started, 0);
});

test('asks before a rename inferred from a general cleanup request', async () => {
  let started = false;
  const handle = createMutationHandle(mutationPlan(['rename_target_class']), async () => {
    started = true;
    return { status: 'proposal_review' };
  });
  const result = await handle({ conversationId: 'conversation-1', message: '選択範囲を整えてください' });
  assert.equal(result.status, 'needs_clarification');
  assert.match(result.questions[0].text, /改名/);
  assert.equal(started, false);
});

test('asks for the structure context without a separate rename or deletion permission question', async () => {
  let receivedPlan;
  const plan = {
    ...mutationPlan(['move_target_class', 'rename_target_class', 'delete_middle_class']),
    structureMode: 'design', reorganizationStyle: 'rebuild_subclasses'
  };
  const handle = createHandleTurn({
    planTurn: async () => plan,
    getConversationState: async () => ({ id: 'conversation-1', activeWorkId: null, activeWork: null, pendingInteraction: null }),
    authorizeRequestedOperations: async ({ requestedOperations }) => requestedOperations,
    createWorkContext: async () => ({ scope: { editableIds: ['class-1'] } }),
    workCoordinator: { awaitUser: async ({ plan: savedPlan, pendingInteraction }) => {
      receivedPlan = savedPlan;
      return { id: 'work-1', pendingInteraction };
    } }
  });
  const result = await handle({ conversationId: 'conversation-1', message: '選択範囲の分類軸を再編してください' });
  assert.equal(result.status, 'awaiting_user');
  assert.deepEqual(receivedPlan.effectiveOperations, plan.changeOperations);
});

test('allows deletion after explicit wording and removes deletion when the user declines it', async () => {
  let started = 0;
  const explicitHandle = createMutationHandle(mutationPlan(['delete_middle_class']), async () => {
    started += 1;
    return { status: 'proposal_review' };
  });
  const explicit = await explicitHandle({ conversationId: 'conversation-1', message: 'この中間クラスを削除してください' });
  assert.equal(explicit.status, 'proposal_review');
  assert.equal(started, 1);

  let receivedPlan;
  const declineHandle = createMutationHandle(mutationPlan(['move_target_class', 'delete_middle_class']), async ({ plan }) => {
    receivedPlan = plan;
    return { status: 'proposal_review' };
  });
  const declined = await declineHandle({ conversationId: 'conversation-1', message: '削除なしで移動だけ進める' });
  assert.equal(declined.status, 'proposal_review');
  assert.deepEqual(receivedPlan.changeOperations, ['move_target_class']);

  let remainingPlan;
  const vagueDeclineHandle = createMutationHandle(mutationPlan(['move_target_class', 'delete_middle_class']), async ({ plan }) => {
    remainingPlan = plan;
    return { status: 'proposal_review' };
  });
  const vagueDecline = await vagueDeclineHandle({ conversationId: 'conversation-1', message: '削除なしで進める' });
  assert.equal(vagueDecline.status, 'proposal_review');
  assert.deepEqual(remainingPlan.changeOperations, ['move_target_class']);
});

test('excludes declined mutations and continues the already planned reorganization without another operation question', async () => {
  let receivedPlan;
  const handle = createMutationHandle(mutationPlan([
    'move_target_class', 'rename_target_class', 'delete_middle_class'
  ]), async ({ plan }) => {
    receivedPlan = plan;
    return { status: 'proposal_review' };
  });
  const result = await handle({ conversationId: 'conversation-1', message:
    '改名・削除を除いた後に進める操作を、依頼文で明示してください。依存する操作を含めて再計画します。\n\n'
    + '回答はスキップします。追加条件はありません。AIの判断で進めてください。' });
  assert.equal(result.status, 'proposal_review');
  assert.deepEqual(receivedPlan.changeOperations, ['move_target_class']);
});

test('converts structured clarification options into the saved user interaction', async () => {
  const plan = {
    ...mutationPlan(['move_target_class']), status: 'needs_clarification',
    questions: [{
      id: 'destination-choice', text: 'どの移動先を使いますか？',
      options: [{ id: 'a', label: '既存先A' }, { id: 'b', label: '既存先B' }]
    }]
  };
  let savedInteraction;
  const handle = createHandleTurn({
    planTurn: async () => plan,
    getConversationState: async () => ({ id: 'conversation-1', activeWorkId: null, activeWork: null, pendingInteraction: null }),
    authorizeRequestedOperations: async ({ requestedOperations }) => requestedOperations,
    createWorkContext: async () => ({ scope: { editableIds: ['target-1'] } }),
    workCoordinator: {
      awaitUser: async ({ pendingInteraction }) => { savedInteraction = pendingInteraction; return { id: 'work-question-1' }; }
    }
  });
  const result = await handle({ conversationId: 'conversation-1', message: '移動先を選びたい' });
  assert.equal(result.status, 'awaiting_user');
  assert.deepEqual(savedInteraction, {
    id: 'destination-choice', question: 'どの移動先を使いますか？', options: ['既存先A', '既存先B']
  });
});

test('reports unsupported request parts without losing the supported proposal path', async () => {
  const unsupportedPart = { description: 'クラス統合', reason: '統合操作は未対応' };
  const unsupported = {
    ...mutationPlan([]), turnDisposition: 'respond', status: 'unsupported', taskType: 'read_only',
    changeOperations: [], unsupportedParts: [unsupportedPart]
  };
  const unsupportedHandle = createMutationHandle(unsupported, async () => { throw new Error('must not start work'); });
  const unsupportedResult = await unsupportedHandle({ conversationId: 'conversation-1', message: 'クラスを統合して' });
  assert.equal(unsupportedResult.status, 'unsupported');
  assert.equal(formatUnsupportedParts(unsupportedResult.unsupportedParts), '対応できない内容：\n・クラス統合：統合操作は未対応');

  const partiallySupported = {
    ...mutationPlan(['move_target_class']), status: 'partially_supported', unsupportedParts: [unsupportedPart]
  };
  const partialHandle = createMutationHandle(partiallySupported, async () => ({ status: 'proposal_review', message: '移動案を作成しました。' }));
  const partialResult = await partialHandle({ conversationId: 'conversation-1', message: '統合と移動をして' });
  assert.equal(partialResult.status, 'proposal_review');
  assert.match(partialResult.conversationReply, /クラス統合：統合操作は未対応/u);
  assert.match(partialResult.message, /移動案を作成しました/u);
});
