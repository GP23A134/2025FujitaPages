const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

function load(relativePath, names, dependencies = {}) {
  const text = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next', relativePath), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export async function /gm, 'async function ')
    .replace(/^export function /gm, 'function ')
    .replace(/^export const /gm, 'const ');
  return new Function(...Object.keys(dependencies), `${text}\nreturn { ${names.join(', ')} };`)(...Object.values(dependencies));
}
const { createLoopProfile } = load('agent/loop-profile.js', ['createLoopProfile']);
const { createLoopRunner } = load('agent/loop-runner.js', ['createLoopRunner']);
const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/app/tool-orchestrator.js'), 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace(/^export async function /gm, 'async function ')
  .replace(/^export function /gm, 'function ');
const { createToolOrchestrator } = new Function('createLoopProfile', 'createLoopRunner',
  `${source}\nreturn { createToolOrchestrator };`)(createLoopProfile, createLoopRunner);
const { validateTurnPlan } = load('conversation/turn-plan.js', ['validateTurnPlan']);
const { TARGET_BATCH_SIZE } = load('proposals/proposal-batching.js', ['TARGET_BATCH_SIZE']);
const { DEFAULT_CHAT_FEATURE_FLAGS } = load('app/feature-flags.js', ['DEFAULT_CHAT_FEATURE_FLAGS']);
const { formatUnsupportedParts } = load('conversation/unsupported-part-text.js', ['formatUnsupportedParts']);
const { normalizeMoveRequestPlan, normalizeReorganizationTargetPlan } = load('app/use-cases/move-request-policy.js', [
  'normalizeMoveRequestPlan', 'normalizeReorganizationTargetPlan'
]);
const { createHandleTurn } = load('app/use-cases/handle-turn.js', ['createHandleTurn'], {
  validateTurnPlan, DEFAULT_CHAT_FEATURE_FLAGS, formatUnsupportedParts, TARGET_BATCH_SIZE,
  normalizeMoveRequestPlan, normalizeReorganizationTargetPlan
});

function makeMovePlan() {
  return {
    turnDisposition: 'start_work', status: 'ready', taskType: 'change',
    structureMode: 'existing', reorganizationStyle: 'targeted_adjustment', targetTypes: ['class'],
    summary: '選択対象を既存分類先へ移動する', reply: '既存分類先への移動案を作成します。',
    executionBrief: { objective: '既存分類先へ移動', successCriteria: ['対象範囲を守る'], expectedResult: '変更案' },
    steps: [], changeOperations: ['move_target_class'], questions: [], unsupportedParts: [],
    dataNeeds: { hierarchyIndex: false, selectedClassDetails: false, parentContext: 'none', instanceContext: 'none' },
    scopeNeeds: { referenceBeyondSelection: false, changeBeyondSelection: false }
  };
}

test('AI can search the authorized snapshot and execute the app-owned change workflow', async () => {
  const summaries = [];
  let requestCount = 0;
  const client = { request: async ({ tools, input }) => {
    requestCount += 1;
    assert.deepEqual(tools.map((item) => item.name), ['search_classes_by_name', 'prepare_class_changes']);
    if (requestCount === 1) return { usage: { total_tokens: 20 }, output: [{ type: 'function_call', name: 'search_classes_by_name', arguments: JSON.stringify({ query: '災害' }) }] };
    assert.match(input.at(-1).content, /災害リスク/u);
    return { usage: { total_tokens: 10 }, output: [{ type: 'function_call', name: 'prepare_class_changes', arguments: JSON.stringify({ purpose: '分類構造も含めた変更案' }) }] };
  } };
  const orchestrator = createToolOrchestrator({
    client, getApiRequestConfig: () => ({ apiKey: 'key', model: 'test' }),
    searchClasses: async ({ query, uiSnapshot }) => {
      assert.equal(query, '災害');
      assert.equal(uiSnapshot.scopeSnapshot.editableIds.length, 2);
      return { ok: true, totalAvailable: 1, items: [{ id: 'C1', label: '災害リスク', type: 'middle', access: 'reference_only' }] };
    },
    onToolSummary: (item) => summaries.push(item)
  });
  let prepared;
  const result = await orchestrator.handleTurn({
    message: '既存の分類先を探して移動案を作って',
    uiSnapshot: { scopeSnapshot: { editableIds: ['a', 'b'], context: { classes: [] } } },
    prepareClassChanges: async (input) => { prepared = input; return { status: 'proposal_review', proposalCount: 2 }; }
  });
  assert.equal(result.route, 'handled');
  assert.deepEqual(result.result, { status: 'proposal_review', proposalCount: 2 });
  assert.equal(prepared.purpose, '分類構造も含めた変更案');
  assert.deepEqual(prepared.uiSnapshot.scopeSnapshot.editableIds, ['a', 'b']);
  assert.equal(requestCount, 2);
  assert.deepEqual(summaries[0], {
    tool: 'tool_orchestrator', status: 'completed',
    calls: [{ name: 'search_classes_by_name', count: 1 }, { name: 'prepare_class_changes', count: 1 }]
  });
  assert.equal(JSON.stringify(result).includes('災害リスク'), false);
});

test('planner receives the selected parent descendant count to infer a subclass reorganization', async () => {
  let requestInput;
  let preparedPlan;
  const orchestrator = createToolOrchestrator({
    client: { request: async ({ input }) => {
      requestInput = input;
      return { output: [{
        type: 'function_call', name: 'prepare_class_changes',
        arguments: JSON.stringify({
          purpose: '選択した親のサブクラスを再編', structureMode: 'design', targetTypes: ['middle', 'class'],
          changeOperations: ['mm', 'mc'], questions: [], unsupportedParts: []
        })
      }] };
    } },
    getApiRequestConfig: () => ({ apiKey: 'key', model: 'test' }),
    searchClasses: async () => ({ ok: true })
  });
  const result = await orchestrator.handleTurn({
    message: '対策のサブクラスを再編して',
    uiSnapshot: { scopeSnapshot: { editableIds: ['top-1'], context: { classes: [
      { id: 'C1', label: '対策', type: 'top', access: 'editable', descendantTargetCount: 42 }
    ] } } },
    prepareClassChanges: async ({ plan }) => { preparedPlan = plan; return { status: 'proposal_review' }; }
  });

  const selectedContext = JSON.parse(requestInput[1].content);
  assert.deepEqual(selectedContext.selectedClasses, [{ id: 'C1', label: '対策', type: 'top', descendantTargetCount: 42 }]);
  assert.equal(selectedContext.availableClasses[0].descendantTargetCount, 42);
  assert.match(requestInput[0].content, /descendantTargetCount[\s\S]*?サブクラス/u);
  assert.equal(result.route, 'handled');
  assert.equal(preparedPlan.structureMode, 'design');
  assert.deepEqual(preparedPlan.targetTypes, ['middle', 'class']);
});

test('invalid model tool calls fall back to the legacy route and record only safe tool names', async () => {
  let summary;
  const orchestrator = createToolOrchestrator({
    client: { request: async () => ({ output: [{ type: 'function_call', name: 'delete_all_classes', arguments: '{}' }] }) },
    getApiRequestConfig: () => ({ apiKey: 'key', model: 'test' }),
    searchClasses: async () => ({ ok: true }),
    onToolSummary: (item) => { summary = item; }
  });
  const result = await orchestrator.handleTurn({ message: '整理して' });
  assert.equal(result.route, 'legacy');
  assert.equal(summary.status, 'page_failed');
  assert.deepEqual(summary.calls, []);
  assert.equal(JSON.stringify(summary).includes('delete_all_classes'), false);
});

test('a final text response is returned as a read-only answer without starting a proposal', async () => {
  const orchestrator = createToolOrchestrator({
    client: { request: async () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: '移動しました。' }] }] }) },
    getApiRequestConfig: () => ({ apiKey: 'key', model: 'test' }),
    searchClasses: async () => ({ ok: true })
  });
  const result = await orchestrator.handleTurn({ message: '選択したクラスを移動して' });
  assert.equal(result.route, 'handled');
  assert.deepEqual(result.result, { status: 'responded', message: '移動しました。' });
});

test('tool selection budgets stop repeated same-tool calls and trigger legacy fallback', async () => {
  let calls = 0;
  let summary;
  const orchestrator = createToolOrchestrator({
    client: { request: async () => { calls += 1; return { usage: { total_tokens: 5 }, output: [{ type: 'function_call', name: 'search_classes_by_name', arguments: JSON.stringify({ query: `分類${calls}` }) }] }; } },
    getApiRequestConfig: () => ({ apiKey: 'key', model: 'test' }),
    searchClasses: async () => ({ ok: true, items: [{ id: `C${calls}`, label: '分類', type: 'middle' }] }),
    onToolSummary: (item) => { summary = item; }
  });
  const result = await orchestrator.handleTurn({ message: '分類を探す' });
  assert.equal(result.route, 'legacy');
  assert.equal(calls, 3);
  assert.equal(summary.status, 'budget_exceeded');
  assert.equal(summary.calls[0].count, 2);
});

test('handle-turn automatically resumes the old route when the orchestrator throws', async () => {
  const file = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/app/use-cases/handle-turn.js'), 'utf8');
  assert.ok(file.includes("if (error?.name === 'AbortError') throw error;"));
  assert.ok(file.includes('// Keep the old planner and workflow as the fail-safe route.'));
  assert.ok(file.includes("if (routed?.route !== 'legacy') return routed;"));
});

test('all selector failures fall back with the original scope and app-authorized operations', async () => {
  const scenarios = [
    ['unknown tool', async () => ({ output: [{ type: 'function_call', name: 'delete_everything', arguments: '{}' }] }), async () => ({ ok: true })],
    ['malformed arguments', async () => ({ output: [{ type: 'function_call', name: 'search_classes_by_name', arguments: '{' }] }), async () => ({ ok: true })],
    ['oversized arguments', async () => ({ output: [{ type: 'function_call', name: 'search_classes_by_name', arguments: JSON.stringify({ query: 'x'.repeat(121) }) }] }), async () => ({ ok: true })],
    ['attempted scope widening', async () => ({ output: [{ type: 'function_call', name: 'search_classes_by_name', arguments: JSON.stringify({ query: '移動先', editableIds: ['outside-scope'] }) }] }), async () => ({ ok: true })],
    ['search tool failure', async () => ({ output: [{ type: 'function_call', name: 'search_classes_by_name', arguments: JSON.stringify({ query: '移動先' }) }] }), async () => ({ ok: false, code: 'tool_error' })],
    ['token limit', async () => ({ usage: { total_tokens: 20_001 }, output: [] }), async () => ({ ok: true })],
    ['time limit', async () => { mockTime = 60_001; return { output: [{ type: 'function_call', name: 'search_classes_by_name', arguments: JSON.stringify({ query: '移動先' }) }] }; }, async () => ({ ok: true }), () => mockTime],
    ['consecutive-call limit', (() => { let sequence = 0; return async () => ({ output: [{ type: 'function_call', name: 'search_classes_by_name', arguments: JSON.stringify({ query: `移動先${++sequence}` }) }] }); })(), async () => ({ ok: true, items: [{ id: 'C1', label: '候補', type: 'middle' }] })],
    ['total-call limit', async () => ({ output: [1, 2].map((index) => ({ type: 'function_call', name: 'search_classes_by_name', arguments: JSON.stringify({ query: `候補${index}` }) })) }), async () => ({ ok: true, items: [{ id: 'C1', label: '候補', type: 'middle' }] }), null, { maxToolCalls: 2 }]
  ];
  let mockTime = 0;
  for (const [name, request, searchClasses, now, limits] of scenarios) {
    const originalSnapshot = {
      selectedIds: ['local-a'], scopeSnapshot: {
        editableIds: ['local-a'], selectedIds: ['local-a'], targetTypes: ['class'],
        opaqueIdByLocalId: new Map([['local-a', 'C1']]), localIdByOpaqueId: new Map([['C1', 'local-a']]),
        context: { classes: [{ id: 'C1', label: '対象A', type: 'class', access: 'editable' }] }
      }
    };
    const orchestrator = createToolOrchestrator({
      client: { request }, getApiRequestConfig: () => ({ apiKey: 'key', model: 'test' }), searchClasses,
      ...(now ? { now } : {}), ...(limits ? { limits } : {})
    });
    let plannerSnapshot;
    let authorizationSnapshot;
    let workInput;
    const handle = createHandleTurn({
      featureFlags: { ...DEFAULT_CHAT_FEATURE_FLAGS, toolOrchestration: true, toolAdapterStage: 'small_moves' },
      toolOrchestrator: orchestrator,
      planTurn: async ({ uiSnapshot }) => { plannerSnapshot = uiSnapshot; return makeMovePlan(); },
      getConversationState: async () => ({ id: 'conversation-scope-check', activeWorkId: null, activeWork: null }),
      authorizeRequestedOperations: async ({ requestedOperations, uiSnapshot }) => {
        authorizationSnapshot = uiSnapshot;
        return requestedOperations.filter((item) => item === 'move_target_class');
      },
      createWorkContext: async ({ uiSnapshot, plan }) => ({ scopeSnapshot: uiSnapshot.scopeSnapshot, allowed: plan.effectiveOperations }),
      workCoordinator: {
        startWork: async (input) => { workInput = input; return { status: 'proposal_review' }; },
        continueWork: async () => ({ status: 'proposal_review' }), awaitUser: async () => ({ id: 'pending' })
      }
    });
    const result = await handle({ conversationId: 'conversation-scope-check', message: '選択対象を既存分類先へ移動する', uiSnapshot: originalSnapshot });
    assert.equal(result.status, 'proposal_review', name);
    assert.equal(plannerSnapshot, originalSnapshot, `${name}: planner sees original snapshot`);
    assert.deepEqual(authorizationSnapshot.scopeSnapshot.editableIds, ['local-a'], `${name}: authorization sees only original editable IDs`);
    assert.deepEqual(workInput.plan.effectiveOperations, ['move_target_class'], `${name}: only app-authorized operation survives`);
    assert.deepEqual(workInput.workContext.scopeSnapshot.editableIds, ['local-a'], `${name}: original editable IDs survive`);
  }
});

test('selected change tool executes proposal preparation and returns it without a second orchestration pass', async () => {
  let plannerCalls = 0;
  let proposalCalls = 0;
  const orchestrator = createToolOrchestrator({
    client: { request: async () => ({ output: [{ type: 'function_call', name: 'prepare_class_changes', arguments: JSON.stringify({ purpose: '選択範囲を整理' }) }] }) },
    getApiRequestConfig: () => ({ apiKey: 'key', model: 'test' }),
    searchClasses: async () => ({ ok: true })
  });
  const handle = createHandleTurn({
    featureFlags: { ...DEFAULT_CHAT_FEATURE_FLAGS, toolOrchestration: true, toolAdapterStage: 'small_moves' },
    toolOrchestrator: orchestrator,
    planTurn: async () => { plannerCalls += 1; return makeMovePlan(); },
    getConversationState: async () => ({ id: 'conversation-tool-execution', activeWorkId: null, activeWork: null }),
    authorizeRequestedOperations: async ({ requestedOperations }) => requestedOperations,
    createWorkContext: async ({ plan }) => ({ allowed: plan.effectiveOperations }),
    workCoordinator: {
      startWork: async () => { proposalCalls += 1; return { status: 'proposal_review', proposalCount: 1 }; }
    }
  });
  const result = await handle({ conversationId: 'conversation-tool-execution', message: '選択対象を整理する' });
  assert.equal(result.status, 'proposal_review');
  assert.equal(result.proposalCount, 1);
  assert.equal(result.toolSummary.calls.find((item) => item.name === 'prepare_class_changes').count, 1);
  assert.equal(plannerCalls, 1);
  assert.equal(proposalCalls, 1);
});

test('the generic change tool routes an uncapped reorganization to the work engine', async () => {
  let started;
  let awaitUserCalls = 0;
  const plan = {
    ...makeMovePlan(),
    structureMode: 'design', reorganizationStyle: 'rebuild_subclasses',
    changeOperations: ['move_target_class']
  };
  const orchestrator = createToolOrchestrator({
    client: { request: async () => ({ output: [{ type: 'function_call', name: 'prepare_class_changes', arguments: JSON.stringify({ purpose: '分類のまとまりを見直す' }) }] }) },
    getApiRequestConfig: () => ({ apiKey: 'key', model: 'test' }),
    searchClasses: async () => ({ ok: true })
  });
  const handle = createHandleTurn({
    featureFlags: { ...DEFAULT_CHAT_FEATURE_FLAGS, toolOrchestration: true, toolAdapterStage: 'small_moves' },
    toolOrchestrator: orchestrator,
    planTurn: async () => plan,
    getConversationState: async () => ({ id: 'conversation-tool-reorg', activeWorkId: null, activeWork: null }),
    authorizeRequestedOperations: async ({ requestedOperations }) => requestedOperations,
    createWorkContext: async ({ plan: executablePlan }) => ({
      scopeSnapshot: { editableIds: Array.from({ length: 166 }, (_, index) => `class-${index}`) },
      scope: { editableIds: Array.from({ length: 166 }, (_, index) => `class-${index}`) },
      allowed: executablePlan.effectiveOperations
    }),
    workCoordinator: {
      startWork: async (input) => { started = input; return { status: 'proposal_review' }; },
      awaitUser: async () => { awaitUserCalls += 1; throw new Error('reorganization must not request preflight confirmation'); }
    }
  });
  const result = await handle({
    conversationId: 'conversation-tool-reorg',
    message: '選択範囲の分類を作り直す'
  });
  assert.equal(result.status, 'proposal_review');
  assert.equal(started.plan.structureMode, 'design');
  assert.equal(started.workContext.scopeSnapshot.editableIds.length, 166);
  assert.equal(awaitUserCalls, 0);
});
