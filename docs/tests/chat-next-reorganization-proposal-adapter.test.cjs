const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/app/tools/reorganization-proposal-adapter.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace(/^export function /gm, 'function ');
const { createReorganizationProposalAdapter } = new Function('CHANGE_OPERATIONS',
  `${source}\nreturn { createReorganizationProposalAdapter };`
)([
  'move_target_class', 'move_middle_class', 'move_top_class', 'promote_middle_class',
  'delete_middle_class', 'delete_top_class', 'add_top_class', 'add_middle_class',
  'rename_top_class', 'rename_middle_class', 'rename_target_class'
]);

const input = {
  work: {
    id: 'reorg-1', conversationId: 'conversation-1', structureMode: 'design',
    reorganizationStyle: 'rebuild_subclasses',
    requestedOperations: ['move_target_class', 'add_middle_class'],
    effectiveOperations: ['move_target_class', 'add_middle_class'],
    scope: { editableIds: ['target-a', 'target-b'], stateSignature: 'fingerprint-1' }
  },
  plan: { structureMode: 'design', reorganizationStyle: 'rebuild_subclasses' },
  workContext: {
    scopeSnapshot: { editableIds: ['target-a', 'target-b'], fingerprint: 'fingerprint-1' },
    scopeIsStale: false
  }
};

test('reorganization adapter wraps the existing engine and returns only aggregate classifications', async () => {
  let received;
  const adapter = createReorganizationProposalAdapter({
    enabled: true,
    buildProposal: async (value) => {
      received = value;
      return { status: 'proposal_review', proposals: [{ proposal: { id: 'proposal-secret' } }], targetReviews: [
        { targetId: 'target-a', targetLabel: 'secret A', disposition: 'move' },
        { targetId: 'target-b', targetLabel: 'secret B', disposition: 'hold' }
      ] };
    }
  });
  const result = await adapter.build(input);
  assert.equal(received, input);
  assert.equal(result.status, 'proposal_review');
  assert.deepEqual(result.toolSummary, {
    tool: 'plan_reorganization', status: 'completed',
    counts: { targets: 2, move: 1, unchanged: 0, hold: 1, unprocessed: 0 }
  });
  for (const secret of ['target-a', 'target-b', 'secret A', 'secret B', 'proposal-secret']) {
    assert.equal(JSON.stringify(result.toolSummary).includes(secret), false);
  }
});

test('reorganization adapter rejects stale or unauthorized work before calling the engine', async () => {
  let calls = 0;
  const adapter = createReorganizationProposalAdapter({
    enabled: true,
    buildProposal: async () => { calls += 1; return { status: 'proposal_review', targetReviews: [] }; }
  });
  const stale = await adapter.build({ ...input, workContext: { ...input.workContext, scopeIsStale: true } });
  assert.equal(stale.status, 'stale');
  const unauthorized = await adapter.build({
    ...input,
    work: { ...input.work, requestedOperations: ['move_target_class'], effectiveOperations: ['delete_middle_class'] }
  });
  assert.equal(unauthorized.status, 'needs_clarification');
  const unsupportedOperation = await adapter.build({
    ...input,
    work: { ...input.work, requestedOperations: ['merge_classes'], effectiveOperations: ['merge_classes'] }
  });
  assert.equal(unsupportedOperation.status, 'needs_clarification');
  assert.equal(calls, 0);
});

test('reorganization adapter refuses an incomplete result instead of exposing it as a completed proposal', async () => {
  const adapter = createReorganizationProposalAdapter({
    enabled: true,
    buildProposal: async () => ({ status: 'proposal_review', proposals: [], targetReviews: [
      { targetId: 'target-a', disposition: 'move' }
    ] })
  });
  const result = await adapter.build(input);
  assert.equal(result.status, 'failed');
  assert.equal(result.toolSummary.status, 'page_failed');
  assert.equal(result.toolSummary.counts.unprocessed, 1);
});

test('reorganization adapter preserves a validated partial preview and reports remaining targets', async () => {
  const expectedProposal = { type: 'proposal', proposal: { id: 'partial-proposal' } };
  const adapter = createReorganizationProposalAdapter({
    enabled: true,
    buildProposal: async () => ({ status: 'proposal_review', proposals: [expectedProposal], targetReviews: [
      { targetId: 'target-a', disposition: 'move' }, { targetId: 'target-b', disposition: 'unprocessed' }
    ], partialReorganization: { remainingIds: ['target-b'], sourceFingerprint: 'fingerprint-1' } })
  });
  const result = await adapter.build(input);
  assert.equal(result.status, 'proposal_review');
  assert.deepEqual(result.proposals, [expectedProposal]);
  assert.equal(result.toolSummary.status, 'partial');
  assert.deepEqual(result.toolSummary.counts, { targets: 2, move: 1, unchanged: 0, hold: 0, unprocessed: 1 });
});

test('disabled adapter and non-reorganization requests keep the old engine path', async () => {
  const expected = { status: 'proposal_review' };
  let received;
  const adapter = createReorganizationProposalAdapter({
    enabled: false,
    buildProposal: async (value) => { received = value; return expected; }
  });
  assert.equal(await adapter.build(input), expected);
  assert.equal(received, input);
  const normal = await createReorganizationProposalAdapter({
    enabled: true,
    buildProposal: async (value) => { received = value; return expected; }
  }).build({
    ...input,
    work: { ...input.work, structureMode: 'existing', reorganizationStyle: 'targeted_adjustment' },
    plan: { ...input.plan, structureMode: 'existing', reorganizationStyle: 'targeted_adjustment' }
  });
  assert.equal(normal, expected);
  assert.equal(received.work.structureMode, 'existing');
});
