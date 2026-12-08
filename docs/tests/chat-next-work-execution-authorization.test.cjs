const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '../web/js/editor/chat-next');
const load = (relativePath, dependencies, names) => {
  const source = fs.readFileSync(path.join(root, relativePath), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export function /gm, 'function ');
  return new Function(...Object.keys(dependencies), `${source}\nreturn { ${names.join(', ')} };`)(...Object.values(dependencies));
};
const turnPlanSource = fs.readFileSync(path.join(root, 'conversation/turn-plan.js'), 'utf8')
  .replace(/^export const /gm, 'const ')
  .replace(/^export function /gm, 'function ');
const { CHANGE_OPERATIONS } = new Function(`${turnPlanSource}\nreturn { CHANGE_OPERATIONS };`)();
const authorization = load('conversation/plan-authorization.js', { CHANGE_OPERATIONS }, [
  'createAuthorizedScope', 'validateAuthorizedScope', 'validateProposedPlanAgainstScope'
]);
const { authorizeWorkExecution } = load('app/authorize-work-execution.js', authorization, ['authorizeWorkExecution']);
const { createWorkCoordinator } = load('work/work-coordinator.js', {}, ['createWorkCoordinator']);

const snapshot = () => ({
  editableIds: ['class-1'], referenceIds: ['class-1', 'middle-1'],
  selectedClasses: [{ id: 'class-1', type: 'class' }],
  fingerprint: 'fingerprint-1', dataVersion: 'version-1'
});
const plan = (effectiveOperations) => ({
  changeOperations: ['move_target_class', 'add_middle_class'],
  effectiveOperations, targetTypes: ['class'],
  scopeNeeds: { referenceBeyondSelection: true, changeBeyondSelection: false },
  dataNeeds: { instanceContext: 'none' }
});

test('builds the authorized boundary from app-owned work and selection for mixed move plus addition', () => {
  const work = { id: 'work-1', effectiveOperations: ['move_target_class', 'add_middle_class'] };
  const result = authorizeWorkExecution({ work, plan: plan(work.effectiveOperations), workContext: { scopeSnapshot: snapshot() } });
  assert.equal(result.valid, true);
  assert.equal(result.scope.workId, 'work-1');
  assert.deepEqual(result.scope.editableIds, ['class-1']);
  assert.deepEqual(result.scope.allowedOperations, ['move_target_class', 'add_middle_class']);
});

test('keeps the app-approved subset when the original request also contained a blocked operation', () => {
  const work = { id: 'work-2', effectiveOperations: ['move_target_class'] };
  const result = authorizeWorkExecution({ work, plan: plan(work.effectiveOperations), workContext: { scopeSnapshot: snapshot() } });
  assert.equal(result.valid, true);
  assert.deepEqual(result.scope.allowedOperations, ['move_target_class']);
});

test('rejects missing scope data and never calls the proposal engine', async () => {
  let engineCalls = 0;
  let savedWork;
  const coordinator = createWorkCoordinator({
    workRepository: {
      async create(record) { savedWork = { ...record, id: 'work-rejected' }; return savedWork; },
      async update({ patch }) { savedWork = { ...savedWork, ...patch }; return true; },
      async get() { return savedWork; }
    },
    authorizeExecution: authorizeWorkExecution,
    buildProposal: async () => { engineCalls += 1; return { status: 'proposal_review' }; }
  });
  const result = await coordinator.startWork({
    conversationId: 'conversation-1', message: '移動と追加',
    plan: { ...plan(['move_target_class']), executionBrief: { objective: '変更案' }, summary: '変更案' },
    workContext: { scope: { editableIds: ['class-1'] } }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.errorCode, 'AUTHORIZED_SCOPE_REJECTED');
  assert.equal(engineCalls, 0);
  assert.equal(savedWork.status, 'failed');
});

test('passes the approved scope to the proposal engine after the gate succeeds', async () => {
  let approvedScope;
  let engineReceivedWorkContext;
  const workRepository = {
    async create(record) { return { ...record, id: 'work-authorized' }; },
    async update() { return true; },
    async get() { return null; }
  };
  const coordinator = createWorkCoordinator({
    workRepository,
    authorizeExecution: async (input) => {
      const result = authorizeWorkExecution(input);
      approvedScope = result.scope;
      return result;
    },
    buildProposal: async ({ workContext }) => {
      engineReceivedWorkContext = workContext;
      return { status: 'proposal_review', proposals: [] };
    }
  });
  await coordinator.startWork({
    conversationId: 'conversation-1', message: '移動と追加',
    plan: { ...plan(['move_target_class', 'add_middle_class']), executionBrief: { objective: '変更案' }, summary: '変更案' },
    workContext: { scope: { editableIds: ['class-1'] }, scopeSnapshot: snapshot() }
  });
  assert.equal(approvedScope.workId, 'work-authorized');
  assert.deepEqual(approvedScope.allowedOperations, ['move_target_class', 'add_middle_class']);
  assert.equal(Object.hasOwn(engineReceivedWorkContext, 'authorizedScope'), false,
    '生のIDを含む実行境界をAIの提案エンジンへ渡さない');
});

test('fails closed when an authorization callback does not bind the scope to the saved work ID', async () => {
  let engineCalls = 0;
  const savedWork = { id: 'work-mismatch' };
  const coordinator = createWorkCoordinator({
    workRepository: {
      async create(record) { return { ...record, ...savedWork }; },
      async update() { return true; },
      async get() { return savedWork; }
    },
    authorizeExecution: async () => ({ valid: true, scope: { workId: 'different-work' } }),
    buildProposal: async () => { engineCalls += 1; return { status: 'proposal_review' }; }
  });
  const result = await coordinator.startWork({
    conversationId: 'conversation-1', message: '移動',
    plan: { executionBrief: { objective: '移動' }, summary: '移動', effectiveOperations: ['move_target_class'] },
    workContext: { scopeSnapshot: snapshot() }
  });
  assert.equal(result.errorCode, 'AUTHORIZED_SCOPE_REJECTED');
  assert.equal(engineCalls, 0);
});
