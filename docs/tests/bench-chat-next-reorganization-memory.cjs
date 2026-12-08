// Synthetic, no-network benchmark for the post-approval subclass
// reorganization path: page results, new middle-class destinations, and
// proposal merge/staging. Uses production applyOperations without editing it.
// Run: node --expose-gc tests/bench-chat-next-reorganization-memory.cjs
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const root = path.join(__dirname, '../web/js/editor/chat-next');
function load(relativePath, names, dependencies = {}) {
  let source = fs.readFileSync(path.join(root, relativePath), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export const /gm, 'const ')
    .replace(/^export function /gm, 'function ')
    .replace(/^export async function /gm, 'async function ');
  return new Function(...Object.keys(dependencies), `${source}\nreturn { ${names.join(', ')} };`)(
    ...Object.values(dependencies)
  );
}

const TARGET_COUNT = Number(process.argv[2]) || 1773;
const PAGE_SIZE = 100;
const TOP_ID = 't_root';
const DESTINATION_COUNT = Number(process.env.BENCH_DESTINATIONS) || 18;
const DESTINATION_IDS = Array.from({ length: DESTINATION_COUNT }, (_, index) => `reorg:dest_${index + 1}`);
const CHANGE_OPERATIONS = [
  'move_target_class', 'move_middle_class', 'move_top_class', 'promote_middle_class',
  'delete_middle_class', 'delete_top_class', 'add_top_class', 'add_middle_class',
  'rename_top_class', 'rename_middle_class', 'rename_target_class'
];
const applyMetrics = { calls: [], internals: new Map(), phase: 'setup' };
function measureInternal(name, callback) {
  const startedAt = performance.now();
  try { return callback(); }
  finally {
    const metric = applyMetrics.internals.get(name) || { calls: 0, elapsedMs: 0 };
    metric.calls += 1;
    metric.elapsedMs += performance.now() - startedAt;
    applyMetrics.internals.set(name, metric);
  }
}

function heap() {
  const usage = process.memoryUsage();
  return {
    heapUsedMiB: Number((usage.heapUsed / 1024 / 1024).toFixed(1)),
    rssMiB: Number((usage.rss / 1024 / 1024).toFixed(1))
  };
}
function collect() { if (global.gc) global.gc(); }
function report(label, startedAt, extra = {}) {
  console.log(JSON.stringify({ phase: label, elapsedMs: Number((performance.now() - startedAt).toFixed(1)), ...heap(), ...extra }));
}

const { splitTargetIds, TARGET_BATCH_SIZE } = load('proposals/proposal-batching.js', ['splitTargetIds', 'TARGET_BATCH_SIZE']);
const { mergeReorganizationPageResults } = load('proposals/paged-reorganization.js', ['mergeReorganizationPageResults'], {
  splitTargetIds, TARGET_BATCH_SIZE
});
const { createCombinedReorganizationPreviews } = load('proposals/combined-reorganization-preview.js', ['createCombinedReorganizationPreviews']);
const { stageDesignProposals } = load('proposals/staged-reorganization.js', ['stageDesignProposals']);
const { groupValidatedMovesByParent } = load('proposals/proposal-batching.js', ['groupValidatedMovesByParent']);
const { prepareReviewableReorganizationProposals } = load('proposals/reorganization-proposal-staging.js', ['prepareReviewableReorganizationProposals'], {
  stageDesignProposals, createCombinedReorganizationPreviews, groupValidatedMovesByParent
});
const { createProposalResponseView } = load('ui/proposal-review/proposal-response-view.js', ['createProposalResponseView']);
const { createWorkRepository } = load('persistence/ai-state/work-repository.js', ['createWorkRepository'], {
  CHANGE_OPERATIONS,
  createRecordId: () => 'bench-id'
});
const { buildPagedReorganizationCheckpoint } = load('work/paged-reorganization-checkpoint.js', ['buildPagedReorganizationCheckpoint']);
const productionApplyOperations = loadProductionApplyOperations();

function loadProductionApplyOperations() {
  const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/events.js'), 'utf8');
  const start = source.indexOf('  applyOperations(operations, expectedFingerprint');
  const end = source.indexOf('  commitCandidate(candidate, historyMetadata = {})', start);
  if (start < 0 || end < 0) throw new Error('Could not find production applyOperations method.');
  let method = source.slice(start, end).trim().replace(/,$/, '');
  method = method.replace(
    'const fingerprint = JSON.stringify({ classes: current.classes, relations: current.relations });',
    'const fingerprint = __measure("fingerprint", () => JSON.stringify({ classes: current.classes, relations: current.relations }));'
  );
  method = method.replace(
    'const candidateClasses = current.classes.map((item) => ({ ...item }));\n    const relationByChild = new Map(current.relations.map((item) => [item.child, { ...item }]));',
    'const candidateClasses = __measure("classClone", () => current.classes.map((item) => ({ ...item })));\n    const relationByChild = __measure("relationClone", () => new Map(current.relations.map((item) => [item.child, { ...item }])));'
  );
  method = method.replace(
    'const existingClass = candidateClasses.find((item) => item.type === operation.classType && item.label.trim() === label);',
    'const existingClass = __measure("sameNameLookup", () => candidateClasses.find((item) => item.type === operation.classType && item.label.trim() === label));'
  );
  const kind = (id) => /^(?:new-)?t[_-]/.test(String(id)) ? 'top'
    : /^(?:new-)?m[_-]/.test(String(id)) ? 'middle' : 'class';
  const isUnclassified = (item) => kind(item.id) === 'top' && item.label === '未分類';
  return new Function('kind', 'isUnclassified', '__measure', `return ({ ${method} }).applyOperations;`)(
    kind, isUnclassified, measureInternal
  );
}

const targetIds = Array.from({ length: TARGET_COUNT }, (_, index) => `c_${String(index + 1).padStart(5, '0')}`);
const graphClasses = [
  { id: TOP_ID, type: 'top', label: 'synthetic root' },
  ...targetIds.map((id, index) => ({ id, type: 'class', label: `synthetic target ${index + 1}` }))
];
const graphRelations = [
  ...targetIds.map((child) => ({ child, parent: TOP_ID, relation: 'subClassOf' }))
];
// Pad relations to the size seen in this project's integrated class graph;
// these rows are retained/copy-allocated by applyOperations but not changed.
for (let index = graphRelations.length; index < 12151; index += 1) {
  graphClasses.push({ id: `external_${index}`, type: 'class', label: `synthetic external ${index}` });
  graphRelations.push({ child: `external_${index}`, parent: 't_root', relation: 'subClassOf' });
}

const pages = [];
const pageResults = [];
for (let offset = 0; offset < targetIds.length; offset += PAGE_SIZE) {
  const ids = targetIds.slice(offset, offset + PAGE_SIZE);
  const additions = DESTINATION_IDS.map((temporaryId, index) => ({ type: 'addClass', classType: 'middle',
    label: `synthetic destination ${index + 1}`, temporaryId, parentId: TOP_ID }));
  const moves = ids.map((classId, index) => ({ type: 'moveClass', classId,
    destinationId: DESTINATION_IDS[(offset + index) % DESTINATION_IDS.length] }));
  const operations = [...additions, ...moves];
  const proposal = {
    proposal: { id: `page_proposal_${pages.length + 1}`, title: '合成移動案', summary: `${ids.length}件を移動`, reason: '合成計測', uncertainties: [] },
    operations,
    availableIds: [...ids, TOP_ID],
    editableIds: ids,
    baseFingerprint: 'synthetic-fingerprint',
    operationPolicy: null
  };
  const result = {
    status: 'proposal_review', message: '', proposals: [proposal], alternativeGroups: [],
    targetReviews: ids.map((targetId, index) => ({
      targetId, targetLabel: `合成対象${offset + index + 1}`, disposition: 'move',
      destinationId: DESTINATION_IDS[(offset + index) % DESTINATION_IDS.length],
      destinationLabel: `synthetic destination ${(offset + index) % DESTINATION_IDS.length + 1}`
    })),
    pageSummary: { dispositionCounts: { move: ids.length, unchanged: 0, hold: 0, unprocessed: 0 }, categories: [], holdExamples: [], uncertainties: [] }
  };
  pages.push({ id: `page-${pages.length + 1}`, targetIds: ids, status: 'completed', result });
  pageResults.push(result);
}

async function measurePersistence() {
  const stored = new Map();
  const storage = {
    async get(key) { return stored.get(key) || null; },
    async set(key, value) { stored.set(key, value); return true; }
  };
  const repository = createWorkRepository({ storage, key: 'bench-work', makeId: () => 'bench-work-id', now: () => 1 });
  await repository.create({ id: 'ignored-id', conversationId: 'bench-conversation', objective: '合成再編', status: 'running' });
  const pageResultMap = new Map();
  const pageMetadata = pages.map(({ id, targetIds: ids }) => ({ id, targetIds: ids, status: 'pending' }));
  const saveTimes = [];
  const buildTimes = [];
  const startedAt = performance.now();
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    pageResultMap.set(pages[pageIndex].id, pages[pageIndex].result);
    const buildStartedAt = performance.now();
    const checkpoint = buildPagedReorganizationCheckpoint({
      stage: 'reorganization_page_completed', pageResultMap, orderedTargetIds: targetIds,
      dataVersion: 'synthetic-v1', scopeSignature: 'synthetic-scope',
      sourceFingerprint: 'synthetic-fingerprint', sourceStateSignature: 'synthetic-signature',
      pageSize: PAGE_SIZE, revisionCount: 0, structurePlan: null,
      structureApproval: 'approved', pages: pageMetadata
    });
    buildTimes.push(performance.now() - buildStartedAt);
    const pageStartedAt = performance.now();
    await repository.update({ id: 'bench-work-id', patch: { status: 'running', checkpoint } });
    saveTimes.push(performance.now() - pageStartedAt);
    const completedCount = checkpoint.cursor;
    if ([100, 500, 1000, 1500, TARGET_COUNT].includes(completedCount)) {
      const serialized = stored.get('bench-work') || '';
      console.log(JSON.stringify({ phase: 'checkpoint', targets: completedCount,
        checkpointBuildMs: Number(buildTimes.at(-1).toFixed(1)), pageSaveMs: Number(saveTimes.at(-1).toFixed(1)),
        cumulativeBuildMs: Number(buildTimes.reduce((sum, item) => sum + item, 0).toFixed(1)),
        cumulativeSaveMs: Number(saveTimes.reduce((sum, item) => sum + item, 0).toFixed(1)),
        serializedMiB: Number((Buffer.byteLength(serialized) / 1024 / 1024).toFixed(2)), ...heap() }));
    }
  }
  const serialized = stored.get('bench-work') || '';
  report('checkpoint-total', startedAt, {
    pages: pages.length,
    totalBuildMs: Number(buildTimes.reduce((sum, item) => sum + item, 0).toFixed(1)),
    lastBuildMs: Number((buildTimes.at(-1) || 0).toFixed(1)),
    totalSaveMs: Number(saveTimes.reduce((sum, item) => sum + item, 0).toFixed(1)),
    lastPageSaveMs: Number((saveTimes.at(-1) || 0).toFixed(1)),
    serializedMiB: Number((Buffer.byteLength(serialized) / 1024 / 1024).toFixed(2))
  });
}

function createSyntheticEditor() {
  let applyCalls = 0;
  const expectedFingerprint = JSON.stringify({ classes: graphClasses, relations: graphRelations });
  const editor = {
    getState: () => ({ classes: graphClasses, relations: graphRelations }),
    applyOperations(operations) {
      applyCalls += 1;
      const startedAt = performance.now();
      try {
        const editableIds = operations.filter((operation) => operation.type === 'moveClass').map((operation) => operation.classId);
        return productionApplyOperations.call(this, operations, expectedFingerprint, editableIds,
          [...targetIds, TOP_ID, ...DESTINATION_IDS], null);
      } finally {
        applyMetrics.calls.push({ phase: applyMetrics.phase, operations: operations.length,
          elapsedMs: performance.now() - startedAt });
      }
    }
  };
  return { editor, getApplyCalls: () => applyCalls };
}

async function measureAssemblyAndRender() {
  const { editor, getApplyCalls } = createSyntheticEditor();
  applyMetrics.phase = 'merge';
  collect();
  const before = heap();
  const mergeStartedAt = performance.now();
  const merged = mergeReorganizationPageResults(pageResults, editor, 'bench-structure');
  report('merge-results', mergeStartedAt, {
    proposals: merged.proposals.length, reviewedTargets: merged.targetReviews.length,
    candidateBuilds: getApplyCalls(), heapBefore: before
  });

  const stageStartedAt = performance.now();
  applyMetrics.phase = 'staging';
  const staged = prepareReviewableReorganizationProposals(merged.proposals, merged.alternativeGroups, editor, 'bench-structure');
  report('proposal-staging', stageStartedAt, {
    proposals: staged.proposals.length, operations: staged.proposals.reduce((sum, item) => sum + item.operations.length, 0),
    candidateBuilds: getApplyCalls()
  });

  class BenchElement {
    constructor() { this.children = []; this.dataset = {}; this._textContent = ''; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = [...items]; }
    addEventListener() {}
    set textContent(value) { this._textContent = String(value); }
    get textContent() { return this._textContent; }
  }
  let createdNodes = 0;
  global.document = { createElement() { createdNodes += 1; return new BenchElement(); } };
  const host = new BenchElement();
  const responseView = createProposalResponseView({ onPreview: async () => {} });
  const renderStartedAt = performance.now();
  applyMetrics.phase = 'render';
  await responseView.render({ ...merged, ...staged }, host);
  report('response-dom-build', renderStartedAt, { createdNodes, topLevelNodes: host.children.length,
    note: '仮DOMのノード数であり、実ブラウザーのレイアウト・ヒープ計測ではありません。' });
  const phaseSummary = [...new Set(applyMetrics.calls.map((item) => item.phase))].map((phase) => {
    const calls = applyMetrics.calls.filter((item) => item.phase === phase);
    return { phase, calls: calls.length, totalMs: Number(calls.reduce((sum, item) => sum + item.elapsedMs, 0).toFixed(1)),
      firstCallMs: Number((calls[0]?.elapsedMs || 0).toFixed(1)), lastCallMs: Number((calls.at(-1)?.elapsedMs || 0).toFixed(1)),
      maxOperations: Math.max(0, ...calls.map((item) => item.operations)) };
  });
  console.log(JSON.stringify({ phase: 'applyOperations-call-summary', phaseSummary,
    internals: Object.fromEntries([...applyMetrics.internals].map(([name, item]) =>
      [name, { calls: item.calls, elapsedMs: Number(item.elapsedMs.toFixed(1)) }])) }));
}

(async () => {
  console.log(JSON.stringify({ benchmark: 'synthetic-subclass-reorganization-post-approval', targets: TARGET_COUNT,
    pageSize: PAGE_SIZE, pages: Math.ceil(TARGET_COUNT / PAGE_SIZE), graphClasses: graphClasses.length,
    graphRelations: graphRelations.length, newMiddleDestinations: DESTINATION_COUNT, actualAiCalls: 0,
    usesProductionApplyOperations: true, gcAvailable: typeof global.gc === 'function' }));
  await measurePersistence();
  await measureAssemblyAndRender();
})().catch((error) => { console.error(error); process.exitCode = 1; });
