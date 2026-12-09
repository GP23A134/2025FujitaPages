const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/proposals/generate-with-repair.js'), 'utf8')
  .replace(/export async function /g, 'async function ');
const { generateProposalWithSingleRepair } = new Function(`${source}\nreturn { generateProposalWithSingleRepair };`)();

test('repairs an invalid proposal once and returns the corrected validation result', async () => {
  const calls = [];
  const generated = await generateProposalWithSingleRepair({
    generate: async (input) => {
      calls.push(input || null);
      return calls.length === 1 ? { id: 'bad-output' } : { id: 'fixed-output' };
    },
    validate: (response) => response.id === 'fixed-output'
      ? { proposals: [{ id: 'proposal-1' }], blocked: [], scopeRequests: [] }
      : { proposals: [], blocked: [{ reason: '操作がありません。' }], scopeRequests: [] }
  });

  assert.equal(generated.response.id, 'fixed-output');
  assert.equal(generated.validation.proposals[0].id, 'proposal-1');
  assert.equal(generated.attempts, 2);
  assert.deepEqual(calls[1].errors, ['操作がありません。']);
});

test('repairs when valid proposals coexist with blocked proposals', async () => {
  let calls = 0;
  const generated = await generateProposalWithSingleRepair({
    generate: async () => ({ id: `response-${++calls}` }),
    validate: (response) => response.id === 'response-1'
      ? { proposals: [{ id: 'valid-part' }], blocked: [{ reason: '追加クラスと移動案が分離しています。' }], scopeRequests: [] }
      : { proposals: [{ id: 'complete-result' }], blocked: [], scopeRequests: [] }
  });

  assert.equal(calls, 2);
  assert.equal(generated.attempts, 2);
  assert.equal(generated.validation.proposals[0].id, 'complete-result');
  assert.deepEqual(generated.validation.blocked, []);
});

test('does not repair a valid proposal or a proposal blocked by scope authorization', async () => {
  let calls = 0;
  const valid = await generateProposalWithSingleRepair({
    generate: async () => { calls += 1; return {}; },
    validate: () => ({ proposals: [{ id: 'proposal-1' }], blocked: [], scopeRequests: [] })
  });
  assert.equal(valid.attempts, 1);
  assert.equal(calls, 1);

  const scopeBlocked = await generateProposalWithSingleRepair({
    generate: async () => { calls += 1; return {}; },
    validate: () => ({ proposals: [], blocked: [], scopeRequests: [{ classId: 'class-2' }] })
  });
  assert.equal(scopeBlocked.attempts, 1);
  assert.equal(calls, 2);
});

test('stops after the single repair if the second proposal is still invalid', async () => {
  let calls = 0;
  const generated = await generateProposalWithSingleRepair({
    generate: async () => { calls += 1; return {}; },
    validate: () => ({ proposals: [], blocked: [{ reason: '必須項目がありません。' }], scopeRequests: [] })
  });
  assert.equal(generated.attempts, 2);
  assert.equal(calls, 2);
  assert.deepEqual(generated.validation.proposals, []);
});

test('reevaluates only unresolved target IDs and preserves the first-pass valid moves', async () => {
  const calls = [];
  const firstMove = { proposal: { id: 'move-a', title: 'A', operations: [] }, operations: [
    { type: 'moveClass', classId: 'a', destinationId: 'middle' }
  ] };
  const secondMove = { proposal: { id: 'move-b', title: 'B', operations: [] }, operations: [
    { type: 'moveClass', classId: 'b', destinationId: 'middle' }
  ] };
  const generated = await generateProposalWithSingleRepair({
    reevaluateHolds: true,
    generate: async (input) => {
      calls.push(input || null);
      return { id: `response-${calls.length}` };
    },
    validate: (response) => response.id === 'response-1' ? {
      proposals: [firstMove], alternativeGroups: [], blocked: [], scopeRequests: [],
      targetReviews: [
        { targetId: 'a', disposition: 'move', destinationId: 'middle' },
        { targetId: 'b', disposition: 'hold', reason: '初回は判断保留' },
        { targetId: 'c', disposition: 'unchanged' }
      ],
      reevaluateTargetIds: ['b'], reevaluateTargetCount: 1
    } : {
      proposals: [secondMove], alternativeGroups: [], blocked: [], scopeRequests: [],
      targetReviews: [{ targetId: 'b', disposition: 'move', destinationId: 'middle' }]
    }
  });

  assert.deepEqual(calls[1].retryTargetIds, ['b']);
  assert.deepEqual(calls[1].retryTargetReviews.map((review) => review.targetId), ['b']);
  assert.deepEqual(generated.validation.proposals.map((item) => item.proposal.id), ['move-a', 'move-b']);
  assert.deepEqual(generated.validation.targetReviews.map((review) => [review.targetId, review.disposition]), [
    ['a', 'move'], ['b', 'move'], ['c', 'unchanged']
  ]);
});

test('defers explicit holds for aggregated review but still retries unprocessed targets', async () => {
  const calls = [];
  const generated = await generateProposalWithSingleRepair({
    reevaluateHolds: true,
    deferExplicitHolds: true,
    generate: async (input) => {
      calls.push(input || null);
      return { id: calls.length === 1 ? 'first' : 'repair' };
    },
    validate: (response) => response.id === 'first' ? {
      proposals: [], alternativeGroups: [], blocked: [], scopeRequests: [],
      targetReviews: [
        { targetId: 'held', disposition: 'hold', reason: '個別の意味が曖昧' },
        { targetId: 'missing', disposition: 'unprocessed', reason: '判定が返らなかった' }
      ],
      reevaluateTargetIds: ['held', 'missing'], reevaluateTargetCount: 2
    } : {
      proposals: [{ proposal: { id: 'move-missing' }, operations: [
        { type: 'moveClass', classId: 'missing', destinationId: 'middle' }
      ] }],
      alternativeGroups: [], blocked: [], scopeRequests: [],
      targetReviews: [{ targetId: 'missing', disposition: 'move', destinationId: 'middle' }]
    }
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].retryTargetIds, ['missing']);
  assert.deepEqual(generated.validation.targetReviews.map((review) => [review.targetId, review.disposition]), [
    ['held', 'hold'], ['missing', 'move']
  ]);
});

test('rejects retry judgments for a confirmed target and leaves the retry target unprocessed', async () => {
  const generated = await generateProposalWithSingleRepair({
    reevaluateHolds: true,
    generate: async (input) => input ? { id: 'retry' } : { id: 'first' },
    validate: (response) => response.id === 'first' ? {
      proposals: [{ proposal: { id: 'move-a' }, operations: [{ type: 'moveClass', classId: 'a', destinationId: 'middle' }] }],
      alternativeGroups: [], blocked: [], scopeRequests: [],
      targetReviews: [
        { targetId: 'a', disposition: 'move', destinationId: 'middle' },
        { targetId: 'b', disposition: 'hold', reason: '初回は判断保留' }
      ], reevaluateTargetIds: ['b'], reevaluateTargetCount: 1
    } : {
      proposals: [{ proposal: { id: 'retry-moves-both' }, operations: [
        { type: 'moveClass', classId: 'a', destinationId: 'other' },
        { type: 'moveClass', classId: 'b', destinationId: 'middle' }
      ] }],
      alternativeGroups: [], blocked: [], scopeRequests: [],
      targetReviews: [
        { targetId: 'a', disposition: 'move', destinationId: 'other' },
        { targetId: 'b', disposition: 'move', destinationId: 'middle' }
      ]
    }
  });

  assert.deepEqual(generated.validation.proposals.map((item) => item.proposal.id), ['move-a']);
  assert.deepEqual(generated.validation.targetReviews.map((review) => [review.targetId, review.disposition]), [
    ['a', 'move'], ['b', 'unprocessed']
  ]);
  assert.ok(generated.validation.blocked.some((item) => /確定済みまたは重複した対象/u.test(item.reason)));
});
