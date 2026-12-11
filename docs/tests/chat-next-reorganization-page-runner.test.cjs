const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/work/run-reorganization-page.js'), 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace(/^export function /gm, 'function ');
const noMeasurement = () => ({ startedAt: Date.now(), heapBeforeBytes: null });
const { createReorganizationPageRunner } = new Function('reportReorganizationMeasurement', 'startReorganizationMeasurement', `${source}\nreturn { createReorganizationPageRunner };`)(() => {}, noMeasurement);

test('runs a page with the approved structure and preserves the existing result path', async () => {
  const calls = [];
  const progress = [];
  const structurePlan = { additions: [{ temporaryId: 'new-1' }] };
  const pageSnapshot = { fingerprint: 'f1', selectedIds: ['a'] };
  const result = { status: 'proposal_review', metrics: { apiCalls: 1 } };
  const pageResultMap = new Map();
  const runPage = createReorganizationPageRunner({
    editorContext: {
      getFingerprint: () => 'f1',
      createSnapshot: (options) => { calls.push(['snapshot', options]); return pageSnapshot; }
    },
    fullSnapshot: { fingerprint: 'f1', targetTypes: ['class'] },
    work: { id: 'work-1', scope: { dataVersion: 'v1' } },
    workContext: { retained: true },
    plan: { effectiveOperations: ['move_target_class'] }, message: '再編する', signal: undefined,
    onProgress: async (item) => progress.push(item), structurePlan,
    structureParentIds: ['parent-1'], classes: [],
    buildProposalInUnit: async (input) => { calls.push(['build', input]); return result; },
    addMetrics: () => {}, totalMetrics: { apiCalls: 3, usageReportedCalls: 0, totalTokens: 0 },
    summarizePage: (value) => ({ reviewed: value.status }),
    getPages: () => [], setPages: () => {}, pageResultMap,
    persistPageState: async () => {}
  });

  const outcome = await runPage({ id: 'page-1', targetIds: ['a'] });
  assert.equal(outcome.result, result);
  assert.deepEqual(result.pageSummary, { reviewed: 'proposal_review' });
  assert.deepEqual(calls[0], ['snapshot', {
    message: '', selectedIds: ['a'], referenceHierarchy: false, includeDescendants: false,
    targetTypes: ['class'], additionalReferenceIds: ['parent-1']
  }]);
  assert.deepEqual(calls[1][1].plan.effectiveOperations, ['move_target_class', 'add_middle_class']);
  assert.equal(calls[1][1].workContext.retained, true);
  assert.equal(calls[1][1].workContext.reorganizationStructurePlan, structurePlan);
  assert.deepEqual(progress.map((item) => item.type), ['reorganization_page', 'reorganization_page_complete']);
});

test('reference-only pass uses only reference destinations and disables structure additions', async () => {
  const calls = [];
  const structurePlan = { additions: [{ temporaryId: 'new-1' }], categories: [{ id: 'cat-1' }] };
  const destination = { classId: 'ref-1', label: '既存先', type: 'middle' };
  const result = { status: 'proposal_review', metrics: {} };
  const runPage = createReorganizationPageRunner({
    editorContext: {
      getFingerprint: () => 'f1',
      createSnapshot: (options) => { calls.push(['snapshot', options]); return { fingerprint: 'f1' }; }
    },
    fullSnapshot: { fingerprint: 'f1', targetTypes: ['class'] },
    work: { id: 'work-1' }, workContext: {},
    plan: { effectiveOperations: ['move_target_class', 'add_middle_class'] },
    structurePlan, structureParentIds: ['structure-parent'], reorganizationMoveDestinations: [destination],
    classes: [], message: '', buildProposalInUnit: async (input) => { calls.push(['build', input]); return result; },
    addMetrics: () => {}, totalMetrics: {}, summarizePage: () => ({}), getPages: () => [], setPages: () => {},
    pageResultMap: new Map(), persistPageState: async () => {}
  });

  const outcome = await runPage({ id: 'page-2', targetIds: ['target-1'] }, 'feedback', '参照先再判定', true);
  assert.equal(outcome.result, result);
  assert.deepEqual(calls[0][1].additionalReferenceIds, ['ref-1']);
  assert.deepEqual(calls[1][1].plan.effectiveOperations, ['move_target_class']);
  assert.deepEqual(calls[1][1].workContext.reorganizationStructurePlan.categories, []);
  assert.deepEqual(calls[1][1].workContext.reorganizationMoveDestinations, [destination]);
  assert.equal(calls[1][1].workContext.reorganizationReferenceOnlyPass, true);
});
