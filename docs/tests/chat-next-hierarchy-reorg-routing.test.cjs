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
const { DEFAULT_CHAT_FEATURE_FLAGS, resolveChatFeatureFlags } = new Function(
  `${featureFlagsSource}\nreturn { DEFAULT_CHAT_FEATURE_FLAGS, resolveChatFeatureFlags };`
)();
const { createHandleTurn } = new Function('validateTurnPlan', 'DEFAULT_CHAT_FEATURE_FLAGS', `${source}\nreturn { createHandleTurn };`)(
  validateTurnPlan, DEFAULT_CHAT_FEATURE_FLAGS
);
const plannerPrompt = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/prompts/planning/turn-plan-prompt.js'), 'utf8');

test('tool orchestration is disabled by default and accepts only an explicit test override', () => {
  assert.deepEqual(DEFAULT_CHAT_FEATURE_FLAGS, { toolOrchestration: false });
  assert.deepEqual(resolveChatFeatureFlags(), { toolOrchestration: false });
  assert.deepEqual(resolveChatFeatureFlags({ toolOrchestration: true, unknown: true }), { toolOrchestration: true });
  assert.deepEqual(resolveChatFeatureFlags({ toolOrchestration: 'true' }), { toolOrchestration: false });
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

test('enabled tool orchestration dispatches to the injected handler without running the legacy planner', async () => {
  let plannerCalls = 0;
  let receivedInput;
  const handle = createHandleTurn({
    featureFlags: resolveChatFeatureFlags({ toolOrchestration: true }),
    planTurn: async () => { plannerCalls += 1; throw new Error('legacy planner should not run'); },
    getConversationState: async () => { throw new Error('legacy state reader should not run'); },
    toolOrchestrator: { handleTurn: async (input) => { receivedInput = input; return { status: 'tool-path' }; } }
  });
  const request = { conversationId: 'conversation-flag-on', message: '整理して', uiSnapshot: { selectedIds: ['local-id'] } };
  const result = await handle(request);
  assert.equal(result.status, 'tool-path');
  assert.equal(plannerCalls, 0);
  assert.deepEqual(receivedInput, { ...request, signal: undefined, onProgress: null });
});

test('reorganization planning enables middle class additions when classification needs them', () => {
  assert.match(plannerPrompt, /add_middle_classも許可対象に含めます/u);
  assert.match(plannerPrompt, /改名・削除は明示的な依頼がある場合だけ/u);
});

test('keeps a rebuild request in design mode and permits middle class design', async () => {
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
    createWorkContext: async () => ({ scope: { editableIds: ['class-1'] } }),
    workCoordinator: { startWork: async (input) => { received = input; return { status: 'proposal_review' }; } }
  });

  const result = await handle({ conversationId: 'conversation-1', message: '選択範囲を再編して', uiSnapshot: null });
  assert.equal(result.status, 'proposal_review');
  assert.equal(received.plan.structureMode, 'design');
  assert.deepEqual(received.plan.requestedOperations, ['move_target_class', 'add_middle_class']);
  assert.deepEqual(received.plan.effectiveOperations, ['move_target_class', 'add_middle_class']);
});
