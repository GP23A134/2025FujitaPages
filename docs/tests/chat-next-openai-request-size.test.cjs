const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/adapters/ai/openai-client.js');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/export function createOpenAIClient/g, 'function createOpenAIClient');
const { createOpenAIClient } = new Function(`${source}\nreturn { createOpenAIClient };`)();

test('rejects an oversized serialized request before issuing a network call', async () => {
  let fetchCalls = 0;
  let requestMetrics = null;
  const client = createOpenAIClient({ fetchImpl: async () => { fetchCalls += 1; } });

  await assert.rejects(client.request({
    apiKey: 'key', model: 'model', input: [{ role: 'user', content: '日本語の長い依頼' }],
    maxRequestBytes: 1,
    onRequest: (metrics) => { requestMetrics = metrics; }
  }), (error) => error.code === 'request_too_large');

  assert.equal(fetchCalls, 0);
  assert.equal(requestMetrics, null);
});

test('classifies provider context-length errors as splittable request-size failures', async () => {
  const client = createOpenAIClient({
    fetchImpl: async () => ({
      ok: false,
      status: 400,
      headers: { get: () => null },
      json: async () => ({ error: { code: 'context_length_exceeded', message: 'context length exceeded' } })
    })
  });

  await assert.rejects(client.request({ apiKey: 'key', model: 'model', input: [] }), (error) => {
    assert.equal(error.code, 'request_too_large');
    assert.equal(error.providerCode, 'context_length_exceeded');
    return true;
  });
});

test('reports token usage to both global and per-request observers', async () => {
  const reported = [];
  const usage = { input_tokens: 123, output_tokens: 45, total_tokens: 168 };
  const client = createOpenAIClient({
    onUsage: (item) => reported.push(['global', item]),
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ usage })
    })
  });

  await client.request({
    apiKey: 'key', model: 'model', input: [],
    onRequestUsage: (item) => reported.push(['request', item])
  });

  assert.deepEqual(reported, [
    ['global', { model: 'model', usage }],
    ['request', { model: 'model', usage }]
  ]);
});
