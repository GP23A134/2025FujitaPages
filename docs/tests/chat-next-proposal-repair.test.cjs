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
