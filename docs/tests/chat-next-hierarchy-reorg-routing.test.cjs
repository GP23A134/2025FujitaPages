const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/app/use-cases/handle-turn.js');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/^import .*;\r?\n/m, '').replace(/export function /g, 'function ');
const turnPlanPath = path.join(__dirname, '../web/js/editor/chat-next/conversation/turn-plan.js');
const turnPlanSource = fs.readFileSync(turnPlanPath, 'utf8').replace(/export const /g, 'const ').replace(/export function /g, 'function ');
const { validateTurnPlan } = new Function(`${turnPlanSource}\nreturn { validateTurnPlan };`)();
const { createHandleTurn } = new Function('validateTurnPlan', `${source}\nreturn { createHandleTurn };`)(validateTurnPlan);
const plannerPrompt = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/prompts/planning/turn-plan-prompt.js'), 'utf8');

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
