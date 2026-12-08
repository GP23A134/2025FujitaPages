const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

function load(relativePath, names) {
  const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next', relativePath), 'utf8')
    .replace(/^export function /gm, 'function ');
  return new Function(`${source}\nreturn { ${names.join(', ')} };`)();
}
const { createLoopProfile } = load('agent/loop-profile.js', ['createLoopProfile']);
const { createLoopRunner } = load('agent/loop-runner.js', ['createLoopRunner']);

function profile(overrides = {}) {
  return createLoopProfile({
    id: 'test-profile', tools: [{ name: 'read' }], limits: {},
    parseToolCall: (call) => JSON.parse(call.arguments || '{}'),
    request: async () => ({ output: [] }),
    executeTool: async () => ({ done: true, value: 'done' }),
    finish: async () => 'finished', onError: (error) => ({ error: error.message }),
    estimateTokens: () => 1,
    ...overrides
  });
}

test('LoopRunner dispatches only tools registered by the selected profile', async () => {
  let executed = 0;
  let capturedError;
  const runner = createLoopRunner();
  const selectedProfile = profile({
    request: async () => ({ output: [{ type: 'function_call', name: 'write', arguments: '{}' }] }),
    executeTool: async () => { executed += 1; },
    onError: (error) => { capturedError = error; return { status: 'fallback' }; }
  });

  const result = await runner.run(selectedProfile, { input: [], context: { scopeId: 'work-scope' } });
  assert.deepEqual(result, { status: 'fallback' });
  assert.equal(capturedError.message, '未登録の道具が選択されました。');
  assert.equal(executed, 0);
});

test('LoopRunner enforces its hard tool-call ceiling even when a profile requests more', async () => {
  let requests = 0;
  let executions = 0;
  let capturedError;
  const runner = createLoopRunner();
  const selectedProfile = profile({
    tools: [{ name: 'read' }, { name: 'write' }],
    limits: { maxToolCalls: 999 },
    request: async () => {
      requests += 1;
      return { output: [{ type: 'function_call', name: requests % 2 ? 'read' : 'write', arguments: '{}' }] };
    },
    executeTool: async ({ state }) => {
      executions += 1;
      return { input: [...state.input, { role: 'user', content: 'read result' }] };
    },
    onError: (error) => { capturedError = error; return { status: 'budget-fallback' }; }
  });

  const result = await runner.run(selectedProfile, { input: [] });
  assert.deepEqual(result, { status: 'budget-fallback' });
  assert.equal(requests, 8);
  assert.equal(executions, 8);
  assert.equal(capturedError.code, 'orchestrator_budget_exceeded');
});
