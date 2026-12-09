const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/work/work-coordinator.js');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/export function /g, 'function ');
const { createWorkCoordinator } = new Function(`${source}\nreturn { createWorkCoordinator };`)();

test('returns proposal results with a warning when checkpoint persistence fails', async () => {
  let updateCount = 0;
  let createdWork;
  const workRepository = {
    async create(record) { createdWork = { ...record, id: 'work-1' }; return createdWork; },
    async get() { return null; },
    async update() { updateCount += 1; return updateCount === 1; }
  };
  const result = {
    status: 'proposal_review',
    message: '変更案を作成しました。',
    proposals: [{ type: 'move', proposal: { id: 'proposal-1', operations: [] } }]
  };
  const coordinator = createWorkCoordinator({
    workRepository,
    buildProposal: async () => result
  });

  const savedResult = await coordinator.startWork({
    conversationId: 'conversation-1',
    message: '移動案を作って',
    plan: { executionBrief: { objective: '移動案' }, summary: '移動', targetTypes: ['class'], requestedOperations: [], effectiveOperations: [] },
    workContext: { scope: { editableIds: ['class-1'] } }
  });

  assert.equal(savedResult.status, 'proposal_review');
  assert.equal(savedResult.workId, 'work-1');
  assert.deepEqual(createdWork.targetTypes, ['class']);
  assert.equal(savedResult.proposals, result.proposals);
  assert.match(savedResult.persistenceWarning, /作業状態を保存できませんでした/u);
  assert.equal(updateCount, 2);
});

test('saves a cancelled move adapter run as interrupted rather than failed', async () => {
  let savedWork;
  const workRepository = {
    async create(record) { savedWork = { ...record, id: 'work-cancelled' }; return savedWork; },
    async get() { return savedWork; },
    async update({ patch }) { savedWork = { ...savedWork, ...patch }; return true; }
  };
  const coordinator = createWorkCoordinator({
    workRepository,
    buildProposal: async () => {
      const error = Object.assign(new Error('cancelled'), { name: 'AbortError', moveToolCancelled: true });
      throw error;
    }
  });
  await assert.rejects(coordinator.startWork({
    conversationId: 'conversation-1', message: '移動',
    plan: { executionBrief: { objective: '移動' }, summary: '移動', requestedOperations: [], effectiveOperations: [] },
    workContext: { scope: { editableIds: ['a'] } }
  }), { name: 'AbortError' });
  assert.equal(savedWork.status, 'interrupted');
  assert.equal(savedWork.errorCode, 'USER_CANCELLED');
});

test('records integration failure details without overwriting the latest saved checkpoint', async () => {
  let savedWork;
  const workRepository = {
    async create(record) { savedWork = { ...record, id: 'work-failed' }; return savedWork; },
    async get() { return savedWork; },
    async update({ patch }) { savedWork = { ...savedWork, ...patch }; return true; }
  };
  const coordinator = createWorkCoordinator({
    workRepository,
    buildProposal: async () => {
      savedWork = { ...savedWork, checkpoint: { stage: 'pages_completed', pageResults: ['kept'] } };
      throw Object.assign(new Error('統合検証に失敗しました。'), { code: 'REORGANIZATION_PROPOSAL_ASSEMBLY_FAILED' });
    }
  });
  await assert.rejects(coordinator.startWork({
    conversationId: 'conversation-1', message: '再編',
    plan: { executionBrief: { objective: '再編' }, summary: '再編', requestedOperations: [], effectiveOperations: [] },
    workContext: { scope: { editableIds: ['a'] } }
  }), { code: 'REORGANIZATION_PROPOSAL_ASSEMBLY_FAILED' });
  assert.equal(savedWork.status, 'failed');
  assert.deepEqual(savedWork.checkpoint.pageResults, ['kept']);
  assert.equal(savedWork.checkpoint.lastFailure.message, '統合検証に失敗しました。');
  assert.equal(savedWork.errorMessage, '統合検証に失敗しました。');
});
