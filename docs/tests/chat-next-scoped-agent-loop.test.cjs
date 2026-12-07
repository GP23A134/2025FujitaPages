const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/agent/scoped-agent-loop.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/export async function /g, 'async function ');
const { runScopedAgentLoop } = new Function(`${source}\nreturn { runScopedAgentLoop };`)();

test('compacts overlapping hierarchy tool results before the next bounded request', async () => {
  const classes = Array.from({ length: 230 }, (_, index) => ({
    id: `class-${index + 1}`,
    type: 'middle',
    label: `分類${index + 1}-${'災害関連クラス名'.repeat(20)}`,
    access: 'reference_only',
    parentId: 'top-1',
    descendantTargetCount: index
  }));
  const requests = [];
  let responseCount = 0;
  const result = await runScopedAgentLoop({
    client: { request: async (request) => {
      requests.push(request);
      const requestBytes = Buffer.byteLength(JSON.stringify(request));
      assert.ok(requestBytes < 250_000, `request was ${requestBytes} bytes`);
      responseCount += 1;
      if (responseCount === 1) return { output: [{
        type: 'function_call', name: 'read_hierarchy_index', arguments: '{}', call_id: 'call-1'
      }] };
      if (responseCount === 2) return { output: [{
        type: 'function_call', name: 'read_direct_children', arguments: '{"parentId":"top-1"}', call_id: 'call-2'
      }] };
      return { output: [{ content: [{ type: 'output_text', text: '{"message":"確認しました"}' }] }] };
    } },
    apiKey: 'test-key', model: 'test-model',
    input: [{ role: 'user', content: '階層を評価してください' }],
    tools: [], executeTool: async (name) => ({
      ok: true, items: classes, totalAvailable: classes.length,
      ...(name === 'read_direct_children' ? { parentId: 'top-1' } : {})
    }),
    maxOutputTokens: 100, maxRequestBytes: 250_000
  });

  assert.equal(requests.length, 3);
  assert.equal(result.toolRounds, 2);
  const retrievalContext = result.input.at(-1).content;
  const retrieved = JSON.parse(retrievalContext.slice('取得済みデータ（JSON）:\n'.length));
  assert.equal(retrieved.classes.length, classes.length);
  assert.equal(retrieved.retrievals.length, 2);
  assert.equal(requests[2].input.some((item) => item.type === 'function_call'), false);
  assert.ok(Buffer.byteLength(JSON.stringify(requests[2])) < 250_000);
});
