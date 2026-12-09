const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname,
  '../web/js/editor/chat-next/diagnostics/ai-request-instrumentation.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { createInstrumentedAiClient } = new Function(`${source}\nreturn { createInstrumentedAiClient };`)();
const slot = '__chatNextReorganizationPerformanceDiagnostics';

test('passes AI requests through unchanged when diagnostics are not installed', async () => {
  const options = { input: 'private request' };
  let received;
  const client = createInstrumentedAiClient({ request: async (value) => { received = value; return 'ok'; } });
  const previous = globalThis[slot];
  delete globalThis[slot];
  try {
    assert.equal(await client.request(options), 'ok');
    assert.equal(received, options);
  } finally {
    if (previous === undefined) delete globalThis[slot];
    else globalThis[slot] = previous;
  }
});

test('records sanitized request timing, retries, token counts, and conversation number context', async () => {
  const records = [];
  const previous = globalThis[slot];
  globalThis[slot] = {
    record: (record) => records.push(record),
    getConversationKey: () => 'conversation-secret-id'
  };
  const client = createInstrumentedAiClient({ request: async (options) => {
    options.onRequest({ requestBytes: 321 });
    options.onRetry({ error: new Error('private error message') });
    options.onRequest({ requestBytes: 456 });
    options.onRequestUsage({ usage: { input_tokens: 20, output_tokens: 7, total_tokens: 27 } });
    return { output_text: 'private response' };
  } });
  try {
    await client.request({ input: 'private request' });
    assert.equal(records.length, 1);
    assert.equal(records[0].phase, 'ai_client_request');
    assert.equal(records[0].apiCalls, 2);
    assert.equal(records[0].retries, 1);
    assert.equal(records[0].requestBytes, 777);
    assert.equal(records[0].largestRequestBytes, 456);
    assert.equal(records[0].inputTokens, 20);
    assert.equal(records[0].outputTokens, 7);
    assert.equal(records[0].totalTokens, 27);
    assert.equal(records[0].conversationKey, 'conversation-secret-id');
    assert.equal(JSON.stringify(records).includes('private'), false);
  } finally {
    if (previous === undefined) delete globalThis[slot];
    else globalThis[slot] = previous;
  }
});

test('records failed AI requests without storing error details', async () => {
  const records = [];
  const previous = globalThis[slot];
  globalThis[slot] = { record: (record) => records.push(record), getConversationKey: () => null };
  const client = createInstrumentedAiClient({ request: async () => { throw new Error('sensitive request detail'); } });
  try {
    await assert.rejects(client.request({}), /sensitive request detail/u);
    assert.equal(records[0].phase, 'ai_client_request_failed');
    assert.equal(JSON.stringify(records).includes('sensitive'), false);
  } finally {
    if (previous === undefined) delete globalThis[slot];
    else globalThis[slot] = previous;
  }
});
