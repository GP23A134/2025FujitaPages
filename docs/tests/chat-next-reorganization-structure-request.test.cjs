const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '../web/js/editor/chat-next');
function load(relativePath, names, dependencies = {}) {
  const source = fs.readFileSync(path.join(root, relativePath), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export function /gm, 'function ')
    .replace(/^export async function /gm, 'async function ')
    .replace(/^export const /gm, 'const ');
  return new Function(...Object.keys(dependencies), `${source}\nreturn { ${names.join(', ')} };`)(...Object.values(dependencies));
}

const { selectReorganizationStructureInput } = load('proposals/reorganization-structure-input.js', ['selectReorganizationStructureInput']);
const { requestReorganizationStructurePlan } = load('proposals/request-reorganization-structure-plan.js', [
  'requestReorganizationStructurePlan'
], { selectReorganizationStructureInput });

test('preserves structure request settings and shrinks the selected input after a size error', async () => {
  const candidates = [
    { profileIndex: 0, input: [{ role: 'user', content: 'full' }] },
    { profileIndex: 1, input: [{ role: 'user', content: 'compact' }] }
  ];
  const schema = { type: 'object', properties: { categories: { type: 'array' } } };
  const calls = [];
  const progress = [];
  const expectedPlan = { categories: [{ k: 'new_middle', n: '分類', r: '基準' }] };
  const result = await requestReorganizationStructurePlan({
    client: { request: async (options) => {
      calls.push(options);
      if (calls.length === 1) {
        options.onRequest({ requestBytes: 500, attempt: 0 });
        const error = new Error('too large');
        error.code = 'request_too_large';
        throw error;
      }
      options.onRequest({ requestBytes: 300, attempt: 1 });
      options.onRequestUsage({ usage: { input_tokens: 15, output_tokens: 7 } });
      return { output: [{ content: [{ type: 'output_text', text: JSON.stringify(expectedPlan) }] }] };
    } },
    config: { apiKey: 'key', model: 'model', maxOutputTokens: 9000 }, candidates,
    responseSchema: schema, maxRequestBytes: 1000, signal: undefined,
    onProgress: async (item) => progress.push(item),
    requireText: (response) => response.output[0].content[0].text,
    findInvalidDestinations: () => []
  });

  assert.deepEqual(result.rawPlan, expectedPlan);
  assert.equal(result.error, null);
  assert.equal(result.selectedInput.profileIndex, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((item) => item.input), [candidates[0].input, candidates[1].input]);
  for (const call of calls) {
    assert.equal(call.apiKey, 'key');
    assert.equal(call.model, 'model');
    assert.equal(call.maxOutputTokens, 8000);
    assert.equal(call.maxRequestBytes, 1000);
    assert.deepEqual(call.textFormat.schema, schema);
  }
  assert.deepEqual(progress, [{ type: 'structure_input_shrink' }]);
  assert.deepEqual(result.metrics, {
    apiCalls: 2, retries: 1, requestBytes: 800, largestRequestBytes: 500,
    inputTokens: 15, outputTokens: 7, totalTokens: 22, usageReportedCalls: 1
  });
});

test('retries an empty structure response once and rebuilds new categories', async () => {
  const inputs = [];
  const validPlan = { categories: [{ k: 'new_middle', n: '分類', r: '基準' }] };
  const result = await requestReorganizationStructurePlan({
    client: { request: async ({ input }) => {
      inputs.push(input);
      const value = inputs.length === 1 ? { categories: [] } : validPlan;
      return { output: [{ content: [{ type: 'output_text', text: JSON.stringify(value) }] }] };
    } },
    config: { apiKey: 'key', model: 'model', maxOutputTokens: 100 },
    candidates: [{ profileIndex: 0, input: [{ role: 'user', content: 'request' }] }],
    responseSchema: {}, maxRequestBytes: 1000,
    requireText: (response) => response.output[0].content[0].text,
    findInvalidDestinations: () => []
  });

  assert.deepEqual(result.rawPlan, validPlan);
  assert.equal(inputs.length, 2);
  assert.match(inputs[1].at(-1).content, /categoriesが空でした/u);
  assert.match(inputs[1].at(-1).content, /新設クラス案を作り直し/u);
  assert.match(inputs[1].at(-1).content, /new_middleをそのまま引き継がない/u);
  assert.match(inputs[1].at(-1).content, /selectedStructureNodesにない既存クラスは親子関係と分類基準を変えず省略しない/u);
});

test('returns the final empty response after one retry so the existing structure can be preserved by the caller', async () => {
  const inputs = [];
  const result = await requestReorganizationStructurePlan({
    client: { request: async ({ input }) => {
      inputs.push(input);
      return { output: [{ content: [{ type: 'output_text', text: JSON.stringify({ categories: [] }) }] }] };
    } },
    config: { apiKey: 'key', model: 'model', maxOutputTokens: 100 },
    candidates: [{ profileIndex: 0, input: [{ role: 'user', content: JSON.stringify({ previousStructure: [{ n: '分類' }] }) }] }],
    responseSchema: {}, maxRequestBytes: 1000,
    requireText: (response) => response.output[0].content[0].text,
    findInvalidDestinations: () => []
  });

  assert.deepEqual(result.rawPlan, { categories: [] });
  assert.equal(inputs.length, 2);
  assert.match(inputs[1].at(-1).content, /新設クラス案を作り直し/u);
  assert.match(inputs[1].at(-1).content, /new_middleをそのまま引き継がない/u);
});

test('retries a cross-parent label collision with the conflicting parent details until the new label is distinct', async () => {
  const inputs = [];
  const plans = [
    { categories: [{ k: 'new_middle', i: 'c1', n: '共通名称', p: 'R1', q: null, r: '分類基準' }] },
    { categories: [{ k: 'new_middle', i: 'c1', n: '共通名称', p: 'R1', q: null, r: '分類基準' }] },
    { categories: [{ k: 'new_middle', i: 'c1', n: '対象別の共通名称', p: 'R1', q: null, r: '分類基準' }] }
  ];
  const result = await requestReorganizationStructurePlan({
    client: { request: async ({ input }) => {
      inputs.push(input);
      return { output: [{ content: [{ type: 'output_text', text: JSON.stringify(plans[inputs.length - 1]) }] }] };
    } },
    config: { apiKey: 'key', model: 'model', maxOutputTokens: 100 },
    candidates: [{ profileIndex: 0, input: [{ role: 'user', content: 'structure request' }] }],
    responseSchema: {}, maxRequestBytes: 1000,
    requireText: (response) => response.output[0].content[0].text,
    findInvalidDestinations: (plan) => (plan.categories || []).filter((item) => item.n === '共通名称')
      .map((item) => ({ ...item, plannedParentLabel: '選択親', conflictingExisting: [{ label: '共通名称', parentLabel: '既存親' }] }))
  });

  assert.equal(result.error, null);
  assert.equal(result.rawPlan.categories[0].n, '対象別の共通名称');
  assert.equal(inputs.length, 3);
  assert.match(inputs[1].at(-1).content, /既存親/u);
  assert.match(inputs[1].at(-1).content, /既存クラスは再利用・移動・改名せず/u);
  assert.match(inputs[1].at(-1).content, /新設案側のラベルだけ/u);
  assert.match(inputs[2].at(-1).content, /衝突内容/u);
});
