const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '../web/js/editor/chat-next/app/tools');
const contractSource = fs.readFileSync(path.join(root, 'move-proposal-contract.js'), 'utf8')
  .replace(/^export const /gm, 'const ')
  .replace(/^export function /gm, 'function ');
const contract = new Function(`${contractSource}\nreturn { createMoveToolWorkRefRegistry, validateMoveToolInvocation };`)();
const adapterSource = fs.readFileSync(path.join(root, 'move-proposal-adapter.js'), 'utf8')
  .replace(/^import \{[\s\S]*?\} from .*;\r?\n/m, '')
  .replace(/^export function /gm, 'function ');
const { createMoveProposalAdapter } = new Function(
  'createMoveToolWorkRefRegistry', 'validateMoveToolInvocation',
  `${adapterSource}\nreturn { createMoveProposalAdapter };`
)(contract.createMoveToolWorkRefRegistry, contract.validateMoveToolInvocation);
const coordinatorSource = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/work/work-coordinator.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { createWorkCoordinator } = new Function(`${coordinatorSource}\nreturn { createWorkCoordinator };`)();

const input = {
  work: {
    id: 'work-1', conversationId: 'conversation-1', objective: '既存分類先へ移動',
    structureMode: 'existing', requestedOperations: ['move_target_class'], effectiveOperations: ['move_target_class'],
    scope: { editableIds: ['a', 'b'], stateSignature: 'fingerprint-1' }
  },
  plan: { structureMode: 'existing', requestedOperations: ['move_target_class'], effectiveOperations: ['move_target_class'] },
  workContext: {
    scopeSnapshot: { editableIds: ['a', 'b'], fingerprint: 'fingerprint-1' }
  }
};

test('disabled adapter delegates unchanged to the existing proposal engine', async () => {
  const expected = { status: 'proposal_review', proposals: [] };
  let received;
  const adapter = createMoveProposalAdapter({
    enabled: false, tabSessionId: 'tab-1', createId: () => 'id-1',
    buildProposal: async (value) => { received = value; return expected; }
  });
  assert.equal(await adapter.build(input), expected);
  assert.equal(received, input);
});

test('enabled adapter calls the existing engine and adds only a bounded, class-free summary', async () => {
  let calls = 0;
  const adapter = createMoveProposalAdapter({
    enabled: true, tabSessionId: 'tab-1', createId: () => 'id-1',
    buildProposal: async () => {
      calls += 1;
      return { status: 'proposal_review', proposals: [], targetReviews: [
        { targetId: 'a', targetLabel: 'secret class', disposition: 'move' },
        { targetId: 'b', targetLabel: 'another secret', disposition: 'unchanged' }
      ] };
    }
  });
  const result = await adapter.build(input);
  assert.equal(calls, 1);
  assert.equal(result.status, 'proposal_review');
  assert.deepEqual(result.toolSummary.counts, { targets: 2, move: 1, unchanged: 1, hold: 0, unprocessed: 0 });
  assert.equal(result.toolSummary.tool, 'classify_and_propose_moves');
  assert.deepEqual(Object.keys(result.toolSummary).sort(), ['counts', 'status', 'tool', 'workRef']);
  const serializedSummary = JSON.stringify(result.toolSummary);
  for (const absentValue of ['secret', 'another', 'targetId', 'targetLabel', '"a"', '"b"']) {
    assert.equal(serializedSummary.includes(absentValue), false, `${absentValue} must not be included in the summary`);
  }
});

test('adapter leaves design and mixed-operation work on legacy, and asks before oversized work', async () => {
  let calls = 0;
  let issuedIds = 0;
  const adapter = createMoveProposalAdapter({
    enabled: true, tabSessionId: 'tab-1', createId: () => `id-${++issuedIds}`,
    buildProposal: async () => { calls += 1; return { status: 'proposal_review' }; }
  });
  await adapter.build({ ...input, plan: { ...input.plan, structureMode: 'design' } });
  await adapter.build({ ...input, plan: { ...input.plan, requestedOperations: ['move_target_class', 'rename_class'] } });
  const oversized = await adapter.build({
    ...input,
    workContext: { scopeSnapshot: { editableIds: Array.from({ length: 21 }, (_, index) => `id-${index}`), fingerprint: 'fingerprint-1' } }
  });
  assert.equal(oversized.status, 'awaiting_user');
  assert.deepEqual(oversized.pendingInteraction.options, ['従来経路で続行', 'キャンセルして範囲を選び直す']);
  assert.equal(issuedIds, 0, 'the oversized confirmation is returned before any workRef is issued');
  assert.equal(calls, 2);
  const continued = await adapter.build({
    ...input,
    message: '従来経路で続行',
    workContext: { scopeSnapshot: { editableIds: Array.from({ length: 21 }, (_, index) => `id-${index}`), fingerprint: 'fingerprint-1' } }
  });
  assert.equal(continued.status, 'proposal_review');
  assert.equal(calls, 3);
});

test('retry reuses the same workRef and resumes the saved work after a transient failure', async () => {
  let calls = 0;
  let issuedIds = 0;
  const adapter = createMoveProposalAdapter({
    enabled: true, tabSessionId: 'tab-retry', createId: () => `retry-${++issuedIds}`,
    buildProposal: async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('temporary network failure');
      return { status: 'proposal_review', proposals: [], targetReviews: [
        { targetId: 'a', disposition: 'unchanged' }, { targetId: 'b', disposition: 'unchanged' }
      ] };
    }
  });
  const failed = await adapter.build(input);
  assert.equal(failed.status, 'awaiting_user');
  assert.equal(failed.pendingInteraction.id, 'move-tool-retry');
  const resumed = await adapter.build({
    ...input,
    message: '同じ作業を再試行',
    work: { ...input.work, status: 'awaiting_user', pendingInteraction: failed.pendingInteraction }
  });
  assert.equal(resumed.status, 'proposal_review');
  assert.equal(resumed.toolSummary.workRef, failed.toolSummary.workRef);
  assert.equal(issuedIds, 1);
  assert.equal(calls, 2);
});

test('work coordinator persists a retry question and resumes the same work with the same workRef', async () => {
  let savedWork = null;
  let calls = 0;
  let issuedIds = 0;
  const workRepository = {
    async create(record) { savedWork = { ...record, id: 'persisted-work-1' }; return savedWork; },
    async get({ conversationId, workId }) {
      return savedWork?.conversationId === conversationId && savedWork?.id === workId ? savedWork : null;
    },
    async update({ id, patch }) {
      if (savedWork?.id !== id) return false;
      savedWork = { ...savedWork, ...patch };
      return true;
    }
  };
  const adapter = createMoveProposalAdapter({
    enabled: true, tabSessionId: 'tab-coordinator', createId: () => `workref-${++issuedIds}`,
    buildProposal: async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('temporary network failure');
      return { status: 'proposal_review', message: '案', proposals: [{
        type: 'move', status: 'pending', proposal: {
          id: 'proposal-move-1', title: '移動案', operations: [{ type: 'move_target_class', targetId: 'a', destinationId: 'dest-1' }]
        }
      }], targetReviews: [
        { targetId: 'a', disposition: 'unchanged' }, { targetId: 'b', disposition: 'unchanged' }
      ] };
    }
  });
  const coordinator = createWorkCoordinator({ workRepository, buildProposal: adapter.build });
  const plan = {
    executionBrief: { objective: '移動案' }, summary: '既存先への移動',
    structureMode: 'existing', requestedOperations: ['move_target_class'], effectiveOperations: ['move_target_class']
  };
  const context = { scope: { editableIds: ['a', 'b'], dataVersion: 'v1' }, scopeSnapshot: input.workContext.scopeSnapshot };
  const pending = await coordinator.startWork({ conversationId: 'conversation-1', message: '移動', plan, workContext: context });
  assert.equal(pending.status, 'awaiting_user');
  assert.equal(savedWork.status, 'awaiting_user');

  const completed = await coordinator.continueWork({
    conversationId: 'conversation-1', workId: pending.workId, message: '同じ作業を再試行',
    plan, workContext: context
  });
  assert.equal(completed.status, 'proposal_review');
  assert.equal(savedWork.status, 'proposal_review');
  assert.equal(savedWork.checkpoint.proposals[0].proposal.id, 'proposal-move-1');
  assert.deepEqual(savedWork.checkpoint.proposals[0].proposal.operations, [
    { type: 'move_target_class', targetId: 'a', destinationId: 'dest-1' }
  ]);
  assert.equal(savedWork.checkpoint.targetReviews.length, 2);
  assert.equal(calls, 2);
  assert.equal(issuedIds, 1);
});

test('legacy continuation keeps the saved target scope and authorized move operation', async () => {
  let savedWork = null;
  let issuedIds = 0;
  let delegatedInput = null;
  const targets = Array.from({ length: 21 }, (_, index) => `target-${index + 1}`);
  const workRepository = {
    async create(record) { savedWork = { ...record, id: 'large-work' }; return savedWork; },
    async get({ conversationId, workId }) {
      return savedWork?.conversationId === conversationId && savedWork?.id === workId ? savedWork : null;
    },
    async update({ id, patch }) {
      if (savedWork?.id !== id) return false;
      savedWork = { ...savedWork, ...patch };
      return true;
    }
  };
  const adapter = createMoveProposalAdapter({
    enabled: true, tabSessionId: 'tab-large', createId: () => `large-ref-${++issuedIds}`,
    buildProposal: async (value) => {
      delegatedInput = value;
      return { status: 'proposal_review', message: 'legacy proposal', proposals: [] };
    }
  });
  const coordinator = createWorkCoordinator({ workRepository, buildProposal: adapter.build });
  const plan = {
    executionBrief: { objective: '既存先へ移動' }, summary: '既存先へ移動', structureMode: 'existing',
    requestedOperations: ['move_target_class'], effectiveOperations: ['move_target_class']
  };
  const scopeSnapshot = { editableIds: targets, fingerprint: 'large-fingerprint' };
  const context = { scope: { editableIds: targets, dataVersion: 'v-large' }, scopeSnapshot };
  const confirmation = await coordinator.startWork({
    conversationId: 'conversation-1', message: '対象を移動', plan, workContext: context
  });
  assert.equal(confirmation.status, 'awaiting_user');
  assert.equal(issuedIds, 0);
  const result = await coordinator.continueWork({
    conversationId: 'conversation-1', workId: confirmation.workId,
    message: '従来経路で続行', plan, workContext: context
  });
  assert.equal(result.status, 'proposal_review');
  assert.deepEqual(delegatedInput.work.scope.editableIds, targets);
  assert.deepEqual(delegatedInput.work.requestedOperations, ['move_target_class']);
  assert.deepEqual(delegatedInput.work.effectiveOperations, ['move_target_class']);
  assert.deepEqual(delegatedInput.workContext.scopeSnapshot.editableIds, targets);
  assert.equal(issuedIds, 0);
});

test('retry stops on fingerprint change and cannot exceed the configured attempt limit', async () => {
  let calls = 0;
  let issuedIds = 0;
  const adapter = createMoveProposalAdapter({
    enabled: true, tabSessionId: 'tab-stale', createId: () => `ref-${++issuedIds}`,
    buildProposal: async () => { calls += 1; throw new TypeError('temporary network failure'); }
  });
  const failed = await adapter.build(input);
  const stale = await adapter.build({
    ...input,
    message: '同じ作業を再試行',
    work: { ...input.work, status: 'awaiting_user', pendingInteraction: failed.pendingInteraction },
    workContext: { scopeSnapshot: { editableIds: ['a', 'b'], fingerprint: 'changed-fingerprint' } }
  });
  assert.equal(stale.status, 'stale');
  assert.equal(calls, 1);

  const cappedAdapter = createMoveProposalAdapter({
    enabled: true, tabSessionId: 'tab-cap', createId: () => `cap-${++issuedIds}`,
    buildProposal: async () => { calls += 1; throw new TypeError('temporary network failure'); }
  });
  let attempt = await cappedAdapter.build(input);
  assert.equal(attempt.status, 'awaiting_user');
  for (let retry = 0; retry < 2; retry += 1) {
    attempt = await cappedAdapter.build({
      ...input,
      message: '同じ作業を再試行',
      work: { ...input.work, status: 'awaiting_user', pendingInteraction: attempt.pendingInteraction }
    });
  }
  assert.equal(attempt.status, 'failed');
  assert.match(attempt.message, /再試行上限/u);
  assert.equal(calls, 4);
});
