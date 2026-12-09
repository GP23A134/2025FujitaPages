const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '../web/js/editor/chat-next');
function load(relativePath, names, dependencies = {}) {
  const source = fs.readFileSync(path.join(root, relativePath), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/export async function /g, 'async function ')
    .replace(/export function /g, 'function ')
    .replace(/export const /g, 'const ');
  const diagnosticDependencies = {
    isReorganizationDiagnosticsEnabled: () => false,
    recordReorganizationPerformanceValues: () => {},
    reportReorganizationMeasurement: () => {},
    startReorganizationMeasurement: () => null
  };
  return new Function(...Object.keys({ ...diagnosticDependencies, ...dependencies }), `${source}\nreturn { ${names.join(', ')} };`)(...Object.values({ ...diagnosticDependencies, ...dependencies }));
}

const { validateProposalResponse, createProposalValidationFailure } = load('proposals/proposal-contract.js', [
  'validateProposalResponse', 'createProposalValidationFailure'
]);
const { connectAlternativeGroups } = load('proposals/alternative-groups.js', ['connectAlternativeGroups']);
const { groupValidatedMovesByParent, mapBatchesConcurrent, splitTargetIds, TARGET_BATCH_SIZE } = load('proposals/proposal-batching.js', ['groupValidatedMovesByParent', 'mapBatchesConcurrent', 'splitTargetIds', 'TARGET_BATCH_SIZE']);
const { generateProposalWithSingleRepair } = load('proposals/generate-with-repair.js', ['generateProposalWithSingleRepair']);
const { expandCompactProposalOperations } = load('proposals/compact-proposal-operations.js', ['expandCompactProposalOperations']);
const { stageDesignProposals } = load('proposals/staged-reorganization.js', ['stageDesignProposals']);
const { createReorganizationPages, mergeReorganizationPageResults, resolveUnresolvedStructureTargets, summarizeReorganizationPage, verifyPageCoverage } = load('proposals/paged-reorganization.js', [
  'createReorganizationPages', 'mergeReorganizationPageResults', 'resolveUnresolvedStructureTargets', 'summarizeReorganizationPage', 'verifyPageCoverage'
], { splitTargetIds, TARGET_BATCH_SIZE });
const { createReorganizationFeedback, getReorganizationSignature, MAX_REORGANIZATION_REVISIONS } = load('proposals/reorganization-loop.js', [
  'createReorganizationFeedback', 'getReorganizationSignature', 'MAX_REORGANIZATION_REVISIONS'
]);
const { createReorganizationStructureInputCandidates, selectReorganizationStructureInput } = load('proposals/reorganization-structure-input.js', [
  'createReorganizationStructureInputCandidates', 'selectReorganizationStructureInput'
]);
const { completeFixedReorganizationProposals } = load('proposals/fixed-reorganization-proposals.js', [
  'completeFixedReorganizationProposals'
]);
const { createCombinedReorganizationPreviews } = load('proposals/combined-reorganization-preview.js', [
  'createCombinedReorganizationPreviews'
]);
const reorganizationProposalStaging = load('proposals/reorganization-proposal-staging.js', [
  'stageReorganizationProposals', 'attachStructureProposalDependencies',
  'groupReorganizationReviewProposals', 'prepareReviewableReorganizationProposals'
], { stageDesignProposals, createCombinedReorganizationPreviews, groupValidatedMovesByParent });
const { buildPagedReorganizationCheckpoint } = load('work/paged-reorganization-checkpoint.js', [
  'buildPagedReorganizationCheckpoint'
]);
const { requestReorganizationStructurePlan } = load('proposals/request-reorganization-structure-plan.js', [
  'requestReorganizationStructurePlan'
], { selectReorganizationStructureInput });
const { createReorganizationPageRunner } = load('work/run-reorganization-page.js', ['createReorganizationPageRunner']);
const noReasonGeneration = {
  applyReorganizationReasons: (proposals) => proposals,
  buildReorganizationReasonGroups: () => [],
  createReorganizationReasonBatches: () => [],
  parseReorganizationReasons: () => new Map()
};

test('reorganization assembly failures surface and persist the underlying validation reason', () => {
  const source = fs.readFileSync(path.join(root, 'app/ai-capabilities.js'), 'utf8');
  const entry = fs.readFileSync(path.join(root, 'entry.js'), 'utf8');
  assert.match(source, /assemblyError\?\.cause\?\.message/u);
  assert.match(source, /既存クラスを使う場合は、そのクラスを選択範囲または共有範囲に含めてから再依頼してください/u);
  assert.match(source, /checkpoint\.lastFailure = \{/u);
  assert.match(source, /nonAiElapsedMs: assemblyMeasurement\s*\?[^:]+:\s*null/u);
  assert.match(source, /message: actionableReason \|\| reason/u);
  assert.match(source, /duplicateWarnings: duplicateMatches\.map/u);
  assert.match(source, /applyDirectStructureLabelOverrides\(structureCategories, selectedStructureNodes, previousStructure\)/u);
  assert.match(entry, /ai-structure-plan-duplicate-warning/u);
  assert.match(entry, /ai-structure-plan-label-input/u);
  assert.match(entry, /ai-structure-plan-edit-label/u);
  assert.match(entry, /名称を編集/u);
  assert.match(entry, /この構造案で続ける/u);
  assert.match(entry, /編集したラベルで再計画/u);
  assert.match(entry, /requestsStructureLabelRevision/u);
  assert.match(entry, /labelInput\.addEventListener\('keydown'/u);
  assert.match(entry, /labelInput\.select\(\)/u);
  assert.match(entry, /labelValidation\.textContent/u);
  assert.doesNotMatch(entry, /continueButton|replanButton|ai-structure-plan-replan/u);
  assert.match(source, /directStructureLabelAction === 'continue'/u);
  assert.match(source, /利用可能な分類先が0件でした/u);
  assert.doesNotMatch(source, /if \(!categories\.length && rejectedCategories\.length\) structureApproval = 'approved'/u);
});

test('large move selections run in bounded units, retain all target reviews, and combine by parent', async () => {
  const classes = [
    { id: 'middle-1', type: 'middle', label: '既存の親' },
    ...Array.from({ length: 142 }, (_, index) => ({ id: `class-${index + 1}`, type: 'class', label: `対象${index + 1}` }))
  ];
  const relations = classes.slice(1).map((item) => ({ child: item.id, parent: 'middle-1' }));
  const selectedIds = classes.slice(1).map((item) => item.id);
  const fingerprint = JSON.stringify({ classes: classes.map(({ id, type, label }) => ({ id, type, label })), relations });
  const editor = {
    getState: () => ({ classes, relations }),
    applyOperations: (operations) => ({ operations })
  };
  const snapshot = (ids, referenceHierarchy = false) => {
    const localIds = [...new Set([...ids, 'middle-1'])];
    const opaqueIdByLocalId = new Map(localIds.map((id, index) => [id, `C${index + 1}`]));
    const localIdByOpaqueId = new Map([...opaqueIdByLocalId].map(([local, opaque]) => [opaque, local]));
    return {
      editableIds: ids, referenceIds: localIds.filter((id) => !ids.includes(id)), targetTypes: ['class'],
      opaqueIdByLocalId, localIdByOpaqueId, fingerprint, dataVersion: 'v1',
      context: { referenceHierarchy, classes: localIds.map((id) => ({
        id: opaqueIdByLocalId.get(id), type: classes.find((item) => item.id === id).type,
        label: classes.find((item) => item.id === id).label,
        access: ids.includes(id) ? 'editable' : 'reference_only',
        ...(id !== 'middle-1' ? { parentId: opaqueIdByLocalId.get('middle-1') } : {})
      })) }
    };
  };
  let aiCalls = 0;
  const runScopedAgentLoop = async ({ input }) => {
    aiCalls += 1;
    const request = JSON.parse(input[1].content);
    const targets = request.scope.editableClasses;
    const parentOpaqueId = request.scope.editableClasses.length ? request.scope.editableClasses[0][3] : null;
    const payload = {
      message: '各対象を既存の親へまとめる案です。',
      structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
      proposals: targets.length ? [{
        id: 'move-group', title: '移動案', summary: '既存の親へ移動', reason: '構成を整理',
        uncertainties: [], questions: [],
        operations: targets.map(([id]) => ['m', id, parentOpaqueId])
      }] : [],
      alternativeGroups: [],
      targetReviews: { unchangedIds: [], holds: [] }
    };
    return { response: { output: [{ content: [{ type: 'output_text', text: JSON.stringify(payload) }] }] } };
  };
  const { createAiCapabilities: makeCapabilities } = load('app/ai-capabilities.js', ['createAiCapabilities'], {
    DISCUSSION_SYSTEM_PROMPT: 'discussion', PROPOSAL_SYSTEM_PROMPT: 'proposal', PROPOSAL_RESPONSE_SCHEMA: {},
    validateProposalResponse, createProposalValidationFailure, connectAlternativeGroups, groupValidatedMovesByParent, mapBatchesConcurrent,
    expandCompactProposalOperations, completeFixedReorganizationProposals, createCombinedReorganizationPreviews,
    ...reorganizationProposalStaging,
    buildPagedReorganizationCheckpoint,
    requestReorganizationStructurePlan,
    createReorganizationPageRunner,
    createReorganizationStructureInputCandidates, selectReorganizationStructureInput, ...noReasonGeneration,
    splitTargetIds, TARGET_BATCH_SIZE, generateProposalWithSingleRepair,
    createScopedClassTools: () => ({ definitions: [], execute: async () => ({}) }), runScopedAgentLoop
  });
  const editorContext = {
    editor, createSnapshot: ({ selectedIds, referenceHierarchy }) => snapshot(selectedIds, referenceHierarchy),
    getFingerprint: () => fingerprint
  };
  const capabilities = makeCapabilities({
    client: {}, getApiRequestConfig: () => ({ apiKey: 'key', model: 'test', maxOutputTokens: 1000 }), editorContext
  });
  const fullSnapshot = snapshot(selectedIds);
  const result = await capabilities.buildProposal({
    work: { id: 'work-1', objective: '整理', policy: '移動案', structureMode: 'existing', scope: { editableIds: selectedIds, dataVersion: 'v1' } },
    plan: { effectiveOperations: ['move_target_class'], structureMode: 'existing', reorganizationStyle: 'targeted_adjustment', targetTypes: ['class'], scopeNeeds: {}, dataNeeds: {} },
    message: '移動案を作成', workContext: { scopeSnapshot: fullSnapshot, expandedScopeSnapshot: null, scope: { editableIds: selectedIds, dataVersion: 'v1' } }
  });

  assert.equal(aiCalls, 3, '2ページの判定に加え、確定結果の全体説明を1回生成する');
  assert.equal(result.status, 'proposal_review');
  assert.equal(result.targetReviews.length, 142);
  assert.equal(result.proposals.length, 2);
  assert.deepEqual(result.proposals.map((item) => item.proposal.operations.length), [100, 42]);
  assert.equal(result.proposals[0].proposal.title, '移動案（既存の親） 1');
});
test('design reorganization keeps valid moves and holds missing decisions after splitting oversized pages', async () => {
  const classes = [
    { id: 'top-1', type: 'top', label: '分類領域' },
    { id: 'middle-1', type: 'middle', label: '旧分類', parentId: 'top-1' },
    { id: 'top-2', type: 'top', label: '別分類領域' },
    { id: 'unclassified', type: 'top', label: '未分類' },
    { id: 'middle-2', type: 'middle', label: '既存の受け皿', parentId: 'top-2' },
    { id: 'class-a', type: 'class', label: '対象A'.padEnd(240, 'A') },
    { id: 'class-b', type: 'class', label: '対象B' }
  ];
  const relations = [
    { child: 'middle-1', parent: 'top-1' },
    { child: 'middle-2', parent: 'top-2' },
    { child: 'class-a', parent: 'middle-1' },
    { child: 'class-b', parent: 'middle-1' }
  ];
  const fingerprint = JSON.stringify({ classes: classes.map(({ id, type, label }) => ({ id, type, label })), relations });
  const editor = { getState: () => ({ classes, relations }), applyOperations: (operations) => ({ classes, relations, operations }) };
  const snapshot = (ids, referenceHierarchy = true) => {
    const localIds = [...new Set([...ids, 'middle-1', 'middle-2', 'top-1', 'top-2', 'unclassified'])];
    const opaqueIdByLocalId = new Map(localIds.map((id, index) => [id, `C${index + 1}`]));
    const parentByChild = new Map(relations.map(({ child, parent }) => [child, parent]));
    return {
      editableIds: ids, referenceIds: localIds.filter((id) => !ids.includes(id)), targetTypes: ['class'],
      opaqueIdByLocalId, localIdByOpaqueId: new Map([...opaqueIdByLocalId].map(([local, opaque]) => [opaque, local])),
      fingerprint, dataVersion: 'v1', context: { referenceHierarchy, classes: localIds.map((id) => ({
        id: opaqueIdByLocalId.get(id), type: classes.find((item) => item.id === id).type,
        label: classes.find((item) => item.id === id).label, access: ids.includes(id) ? 'editable' : 'reference_only',
        ...(parentByChild.has(id) ? { parentId: opaqueIdByLocalId.get(parentByChild.get(id)) } : {})
      })) }
    };
  };
  let aiCalls = 0;
  let structurePlanCalls = 0;
  const structureInputSizes = [];
  const runScopedAgentLoop = async ({ input }) => {
    aiCalls += 1;
    const payloadText = input.at(-1)?.content;
    const request = JSON.parse(payloadText);
    const targets = request.targets;
    if (targets.length > 1) {
      const error = new Error('request too large');
      error.code = 'request_too_large';
      throw error;
    }
    const targetId = Array.isArray(targets[0]) ? targets[0][0] : targets[0].id;
    const targetLabel = Array.isArray(targets[0]) ? targets[0][1] : targets[0].label;
    const destinationId = request.categories[0].destinationId || request.categories[0][1];
    const shouldMove = targetLabel.startsWith('対象A');
    return { response: { output: [{ content: [{ type: 'output_text', text: JSON.stringify({
      message: '既存の親へ移動します。', structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
      proposals: shouldMove ? [{ id: `move-${targetId}`, title: '移動案', summary: '既存の親へ移動', reason: '分類整理', uncertainties: [], questions: [],
        operations: [['m', targetId, destinationId]] }] : [], alternativeGroups: [], targetReviews: { unchangedIds: [], holds: [] }
    }) }] }] } };
  };
  const { createAiCapabilities: makeCapabilities } = load('app/ai-capabilities.js', ['createAiCapabilities'], {
    DISCUSSION_SYSTEM_PROMPT: 'discussion', PROPOSAL_SYSTEM_PROMPT: 'proposal', PROPOSAL_RESPONSE_SCHEMA: {},
    validateProposalResponse, createProposalValidationFailure, connectAlternativeGroups, groupValidatedMovesByParent, mapBatchesConcurrent,
    expandCompactProposalOperations, completeFixedReorganizationProposals, createCombinedReorganizationPreviews,
    ...reorganizationProposalStaging,
    buildPagedReorganizationCheckpoint,
    requestReorganizationStructurePlan,
    createReorganizationPageRunner,
    createReorganizationStructureInputCandidates, selectReorganizationStructureInput, ...noReasonGeneration,
    splitTargetIds, TARGET_BATCH_SIZE, generateProposalWithSingleRepair,
    createReorganizationPages, mergeReorganizationPageResults, resolveUnresolvedStructureTargets, summarizeReorganizationPage, verifyPageCoverage, createReorganizationFeedback,
    getReorganizationSignature, MAX_REORGANIZATION_REVISIONS, stageDesignProposals,
    createScopedClassTools: () => ({ definitions: [], execute: async () => ({}) }), runScopedAgentLoop
  });
  const editorContext = { editor, createSnapshot: ({ selectedIds }) => snapshot(selectedIds), getFingerprint: () => fingerprint };
  const client = {
    request: async ({ input, onRequest }) => {
      structurePlanCalls += 1;
      onRequest?.({ requestBytes: 128, attempt: 0 });
      structureInputSizes.push(input.at(-1).content.length);
      if (structurePlanCalls === 1) {
        const tooLarge = new Error('provider input too large');
        tooLarge.code = 'request_too_large';
        throw tooLarge;
      }
      const request = JSON.parse(input.at(-1).content);
      assert.equal(request.latestInstruction, '中間クラスの部分から作り直し',
        '構造案の初回生成では確認応答でなく元の依頼を渡す');
      const destination = request.eligibleDestinations.find((item) => item.label === '既存の受け皿');
      assert.ok(destination, '構造案入力には旧分類を除いた既存の中間クラスが含まれる');
      return { output: [{ content: [{ type: 'output_text', text: JSON.stringify({
        message: '既存の受け皿を共通分類先にします。', rationale: '分類領域が一致するため',
        categories: [{ k: 'existing_middle', c: destination.id, i: null,
          n: destination.label, p: null, q: null, r: '分類領域に属する対象' }]
      }) }] }] };
    }
  };
  const capabilities = makeCapabilities({ client, getApiRequestConfig: () => ({ apiKey: 'key', model: 'test', maxOutputTokens: 1000 }), editorContext });
  const targets = ['class-a', 'class-b'];
  const checkpoints = [];
  const initial = await capabilities.buildProposal({
    work: { id: 'design-work', objective: '中間クラスの部分から作り直し', policy: '構造設計', structureMode: 'design', scope: { editableIds: targets, dataVersion: 'v1' } },
    plan: { effectiveOperations: ['move_target_class'], structureMode: 'design', reorganizationStyle: 'rebuild_subclasses', targetTypes: ['class'], scopeNeeds: {}, dataNeeds: {} },
    message: '再編案', workContext: { scopeSnapshot: snapshot(targets), expandedScopeSnapshot: null, scope: { editableIds: targets, dataVersion: 'v1' } },
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });

  assert.equal(initial.status, 'awaiting_user', initial.message);
  assert.equal(initial.pendingInteraction?.id, 'reorganization-structure-approval');
  assert.equal(structurePlanCalls, 2, '再編開始時に構造案を作成し、サイズ超過時は縮小して再試行する');
  const result = await capabilities.buildProposal({
    work: { id: 'design-work', objective: '再編', policy: '構造設計', structureMode: 'design', scope: { editableIds: targets, dataVersion: 'v1' },
      checkpoint: { ...(initial.checkpoint || {}), ...(checkpoints.at(-1) || {}) },
      pendingInteraction: initial.pendingInteraction },
    plan: { effectiveOperations: ['move_target_class'], structureMode: 'design', reorganizationStyle: 'rebuild_subclasses', targetTypes: ['class'], scopeNeeds: {}, dataNeeds: {} },
    message: 'この構造案で続ける', workContext: { scopeSnapshot: snapshot(targets), expandedScopeSnapshot: null, scope: { editableIds: targets, dataVersion: 'v1' } },
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });

  assert.equal(aiCalls, 5, 'ページ判定と構造案生成に加え、確定結果の全体説明を1回生成する');
  assert.equal(result.status, 'proposal_review');
  assert.equal(structurePlanCalls, 2);
  assert.ok(structureInputSizes[1] < structureInputSizes[0]);
  assert.deepEqual(result.targetReviews.map((review) => review.targetId).sort(), targets);
  assert.equal(result.proposals.length, 1, '一部の対象判定が欠けても有効な移動案を残す');
  assert.equal(result.targetReviews.find((review) => review.targetId === 'class-b')?.disposition, 'unprocessed');
  assert.equal(verifyPageCoverage(targets, result.checkpoint.pagedReorganization.pages.map((page) => page.result)).valid, true);
  assert.ok(checkpoints.some((checkpoint) => checkpoint.stage === 'reorganization_pages_resized'));
});

test('fixed reorganization reevaluates only unresolved IDs and keeps first-pass moves', async () => {
  const classes = [
    { id: 'top-source', type: 'top', label: '元の分類' },
    { id: 'middle-old', type: 'middle', label: '旧分類', parentId: 'top-source' },
    { id: 'top-destination', type: 'top', label: '受け皿分類' },
    { id: 'unclassified', type: 'top', label: '未分類' },
    { id: 'middle-destination', type: 'middle', label: '受け皿', parentId: 'top-destination' },
    { id: 'class-a', type: 'class', label: '対象A' },
    { id: 'class-b', type: 'class', label: '対象B' }
  ];
  const relations = [
    { child: 'middle-old', parent: 'top-source' },
    { child: 'middle-destination', parent: 'top-destination' },
    { child: 'class-a', parent: 'middle-old' },
    { child: 'class-b', parent: 'middle-old' }
  ];
  const fingerprint = JSON.stringify({ classes, relations });
  const editor = { getState: () => ({ classes, relations }), applyOperations: (operations) => ({ classes, relations, operations }) };
  const snapshot = (ids, referenceHierarchy = true) => {
    const localIds = [...new Set([...ids, 'middle-old', 'middle-destination', 'top-source', 'top-destination', 'unclassified'])];
    const opaqueIdByLocalId = new Map(localIds.map((id, index) => [id, `C${index + 1}`]));
    const parentByChild = new Map(relations.map(({ child, parent }) => [child, parent]));
    return {
      editableIds: ids, referenceIds: localIds.filter((id) => !ids.includes(id)), targetTypes: ['class'],
      opaqueIdByLocalId, localIdByOpaqueId: new Map([...opaqueIdByLocalId].map(([local, opaque]) => [opaque, local])),
      fingerprint, dataVersion: 'v1', context: { referenceHierarchy, classes: localIds.map((id) => ({
        id: opaqueIdByLocalId.get(id), type: classes.find((item) => item.id === id).type,
        label: classes.find((item) => item.id === id).label, access: ids.includes(id) ? 'editable' : 'reference_only',
        ...(parentByChild.has(id) ? { parentId: opaqueIdByLocalId.get(parentByChild.get(id)) } : {})
      })) }
    };
  };
  const targets = ['class-a', 'class-b'];
  const requestTargetIds = [];
  const pageRequests = [];
  let pageCalls = 0;
  let structureCalls = 0;
  const runScopedAgentLoop = async ({ input }) => {
    const request = JSON.parse(input.at(-1).content);
    const ids = request.targets.map((item) => Array.isArray(item) ? item[0] : item.id);
    requestTargetIds.push(ids);
    pageRequests.push(request);
    pageCalls += 1;
    const targetId = ids[0];
    const destinationId = request.categories[0].destinationId;
    const shouldMove = pageCalls === 1 || pageCalls === 2;
    const deferringTarget = pageCalls === 1 ? request.targets[1] : null;
    const deferringTargetId = Array.isArray(deferringTarget) ? deferringTarget[0] : deferringTarget?.id;
    return { response: { output: [{ content: [{ type: 'output_text', text: JSON.stringify({
      message: '確定済みの受け皿へ移動します。',
      structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
      proposals: shouldMove ? [{ id: `move-${pageCalls}`, title: '移動案', summary: '受け皿へ移動', reason: '分類整理',
        uncertainties: [], questions: [], operations: [['m', targetId, destinationId]] }] : [],
      alternativeGroups: [], targetReviews: { unchangedIds: [], holds: deferringTargetId
        ? [[deferringTargetId, '中間クラス案の確認後に移動先を決定']] : [] }
    }) }] }] } };
  };
  const { createAiCapabilities: makeCapabilities } = load('app/ai-capabilities.js', ['createAiCapabilities'], {
    DISCUSSION_SYSTEM_PROMPT: 'discussion', PROPOSAL_SYSTEM_PROMPT: 'proposal', PROPOSAL_RESPONSE_SCHEMA: {},
    validateProposalResponse, createProposalValidationFailure, connectAlternativeGroups, groupValidatedMovesByParent, mapBatchesConcurrent,
    expandCompactProposalOperations, completeFixedReorganizationProposals, createCombinedReorganizationPreviews,
    ...reorganizationProposalStaging,
    buildPagedReorganizationCheckpoint,
    requestReorganizationStructurePlan,
    createReorganizationPageRunner,
    createReorganizationStructureInputCandidates, selectReorganizationStructureInput, ...noReasonGeneration,
    splitTargetIds, TARGET_BATCH_SIZE, generateProposalWithSingleRepair,
    createReorganizationPages, mergeReorganizationPageResults, resolveUnresolvedStructureTargets, summarizeReorganizationPage, verifyPageCoverage, createReorganizationFeedback,
    getReorganizationSignature, MAX_REORGANIZATION_REVISIONS, stageDesignProposals,
    createScopedClassTools: () => ({ definitions: [], execute: async () => ({}) }), runScopedAgentLoop
  });
  const client = { request: async ({ input }) => {
    structureCalls += 1;
    const request = JSON.parse(input.at(-1).content);
    const destination = request.eligibleDestinations.find((item) => item.label === '受け皿');
    return { output: [{ content: [{ type: 'output_text', text: JSON.stringify({
      message: '受け皿を共通分類先にします。', rationale: '構造案を固定します。',
      categories: [{ k: 'existing_middle', c: destination.id, i: null, n: destination.label, p: null, q: null, r: '対象を集約する分類先' }]
    }) }] }] };
  } };
  const editorContext = { editor, createSnapshot: ({ selectedIds }) => snapshot(selectedIds), getFingerprint: () => fingerprint };
  const capabilities = makeCapabilities({ client, getApiRequestConfig: () => ({ apiKey: 'key', model: 'test', maxOutputTokens: 1000 }), editorContext });
  const plan = { effectiveOperations: ['move_target_class'], structureMode: 'design', reorganizationStyle: 'rebuild_subclasses',
    targetTypes: ['class'], scopeNeeds: {}, dataNeeds: {} };
  const scope = { editableIds: targets, dataVersion: 'v1' };
  const workContext = { scopeSnapshot: snapshot(targets), expandedScopeSnapshot: null, scope };
  const checkpoints = [];
  const initial = await capabilities.buildProposal({
    work: { id: 'retry-work', objective: '中間クラスを再編', policy: '構造設計', structureMode: 'design', scope },
    plan, message: '再編案', workContext,
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });
  const result = await capabilities.buildProposal({
    work: { id: 'retry-work', objective: '再編', policy: '構造設計', structureMode: 'design', scope,
      checkpoint: { ...(initial.checkpoint || {}), ...checkpoints.at(-1) }, pendingInteraction: initial.pendingInteraction },
    plan, message: 'この構造案で続ける', workContext,
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });

  assert.equal(structureCalls, 1, result.message);
  assert.equal(pageCalls, 2);
  const opaqueIds = snapshot(targets).opaqueIdByLocalId;
  assert.deepEqual(requestTargetIds[0], targets.map((id) => opaqueIds.get(id)));
  assert.deepEqual(requestTargetIds[1], [opaqueIds.get('class-b')], '再判定入力に初回確定済みのIDを含めない');
  assert.equal(pageRequests[0].targets[0].currentParent.label, '旧分類', '移動先判定には対象の現在の親クラスを文脈として渡す');
  assert.equal(pageRequests[0].targets[0].currentParent.type, 'middle');
  assert.equal(pageRequests[0].categories.some((item) => item.destinationId === pageRequests[0].targets[0].currentParent.id), false,
    '現在の親クラスは構造案で許可された移動先でない限り移動先候補にしない');
  assert.equal(pageRequests[0].structureApproval, 'approved');
  assert.equal(pageRequests[1].structureApproval, 'approved');
  assert.match(pageRequests[1].reevaluationInstruction, /確認して承認済み/u);
  assert.equal(pageRequests[1].previousTargetReviews[0].disposition, 'unprocessed');
  assert.doesNotMatch(pageRequests[1].previousTargetReviews[0].reason, /確認後/u);
  assert.deepEqual(result.targetReviews.map((review) => [review.targetId, review.disposition]), [
    ['class-a', 'move'], ['class-b', 'move']
  ]);
  assert.deepEqual(result.proposals.flatMap((item) => item.proposal.operations)
    .filter((operation) => operation.type === 'moveClass').map((operation) => operation.classId).sort(), ['class-a', 'class-b']);
});

test('continues through every target even when the first 200 have a high hold rate', async () => {
  const targets = Array.from({ length: 201 }, (_, index) => `class-${String(index + 1).padStart(3, '0')}`);
  const classes = [
    { id: 'top-1', type: 'top', label: '元の分類' },
    { id: 'middle-1', type: 'middle', label: '旧分類', parentId: 'top-1' },
    { id: 'top-2', type: 'top', label: '別の分類' },
    { id: 'unclassified', type: 'top', label: '未分類' },
    { id: 'middle-2', type: 'middle', label: '既存の受け皿', parentId: 'top-2' },
    ...targets.map((id, index) => ({ id, type: 'class', label: `対象${index + 1}`, parentId: 'middle-1' }))
  ];
  const relations = [
    { child: 'middle-1', parent: 'top-1' }, { child: 'middle-2', parent: 'top-2' },
    ...targets.map((id) => ({ child: id, parent: 'middle-1' }))
  ];
  const fingerprint = JSON.stringify({ classes, relations });
  const opaqueIdByLocalId = new Map(classes.map((item, index) => [item.id, `C${index + 1}`]));
  const localIdByOpaqueId = new Map([...opaqueIdByLocalId].map(([local, opaque]) => [opaque, local]));
  const snapshot = (ids) => {
    const referenceIds = classes.map((item) => item.id).filter((id) => !ids.includes(id));
    return ({
    editableIds: ids,
    referenceIds,
    targetTypes: ['class'], opaqueIdByLocalId, localIdByOpaqueId, fingerprint, dataVersion: 'v1',
    scope: { rootIds: ['top-1'], editableIds: ids, referenceIds, referenceHierarchy: true, dataVersion: 'v1', stateSignature: '201-test-state' },
    context: { referenceHierarchy: true, classes: classes.map((item) => ({
      id: opaqueIdByLocalId.get(item.id), type: item.type, label: item.label,
      access: ids.includes(item.id) ? 'editable' : 'reference_only',
      ...(item.parentId ? { parentId: opaqueIdByLocalId.get(item.parentId) } : {})
    })) }
    });
  };
  let structureCalls = 0;
  let pageCalls = 0;
  let emittedOneMove = false;
  const pageCallTargetIds = [];
  const runScopedAgentLoop = async ({ input }) => {
    pageCalls += 1;
    const request = JSON.parse(input.at(-1).content);
    assert.ok(Array.isArray(request.targets), JSON.stringify(request));
    const ids = request.targets.map((item) => Array.isArray(item) ? item[0] : item.id);
    pageCallTargetIds.push(ids);
    const destinationId = request.categories[0].destinationId || request.categories[0][1];
    const movedId = emittedOneMove ? null : ids[0];
    if (movedId) emittedOneMove = true;
    return { response: { output: [{ content: [{ type: 'output_text', text: JSON.stringify({
      message: '判定済みの対象を移動します。', structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
      proposals: movedId ? [{ id: `move-${movedId}`, title: '移動案', summary: '既存の受け皿へ移動', reason: '固定構造案に適合', uncertainties: [], questions: [],
        operations: [['m', movedId, destinationId]] }] : [], alternativeGroups: [],
      targetReviews: { unchangedIds: [], holds: ids.filter((id) => id !== movedId).map((id) => [id, 'no_matching_category']) }
    }) }] }] } };
  };
  const { createAiCapabilities: makeCapabilities } = load('app/ai-capabilities.js', ['createAiCapabilities'], {
    DISCUSSION_SYSTEM_PROMPT: 'discussion', PROPOSAL_SYSTEM_PROMPT: 'proposal', PROPOSAL_RESPONSE_SCHEMA: {},
    validateProposalResponse, createProposalValidationFailure, connectAlternativeGroups, groupValidatedMovesByParent,
    mapBatchesConcurrent, expandCompactProposalOperations, completeFixedReorganizationProposals,
    createCombinedReorganizationPreviews, createReorganizationStructureInputCandidates, selectReorganizationStructureInput,
    ...reorganizationProposalStaging,
    buildPagedReorganizationCheckpoint,
    requestReorganizationStructurePlan,
    createReorganizationPageRunner,
    ...noReasonGeneration, splitTargetIds, TARGET_BATCH_SIZE, generateProposalWithSingleRepair, createReorganizationPages,
    mergeReorganizationPageResults, resolveUnresolvedStructureTargets, summarizeReorganizationPage, verifyPageCoverage, createReorganizationFeedback,
    getReorganizationSignature, MAX_REORGANIZATION_REVISIONS, stageDesignProposals,
    createScopedClassTools: () => ({ definitions: [], execute: async () => ({}) }), runScopedAgentLoop
  });
  const capabilities = makeCapabilities({
    client: { request: async ({ input }) => {
      structureCalls += 1;
      const request = JSON.parse(input.at(-1).content);
      const destination = request.eligibleDestinations.find((item) => item.label === '既存の受け皿');
      assert.ok(destination);
      return { output: [{ content: [{ type: 'output_text', text: JSON.stringify({
        message: '既存の受け皿を使用します。', rationale: '分類対象に適合するためです。', categories: [{ k: 'existing_middle', c: destination.id, i: null,
          n: destination.label, p: null, q: null, r: '既存の分類先' }]
      }) }] }] };
    } },
    getApiRequestConfig: () => ({ apiKey: 'key', model: 'test', maxOutputTokens: 1000 }),
    editorContext: {
      editor: { getState: () => ({ classes, relations }), applyOperations: () => ({ classes, relations }) },
      createSnapshot: ({ selectedIds }) => snapshot(selectedIds), getFingerprint: () => fingerprint
    }
  });
  const plan = { effectiveOperations: ['move_target_class'], structureMode: 'design',
    reorganizationStyle: 'rebuild_subclasses', targetTypes: ['class'], scopeNeeds: {}, dataNeeds: {} };
  const workContext = { scopeSnapshot: snapshot(targets), scope: snapshot(targets).scope };
  const checkpoints = [];
  const structureApproval = await capabilities.buildProposal({
    work: { id: 'high-hold-work', objective: '再編', structureMode: 'design', scope: workContext.scope },
    plan, message: '再編する', workContext,
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });
  assert.equal(structureApproval.status, 'awaiting_user', structureApproval.message);
  assert.equal(structureApproval.pendingInteraction?.id, 'reorganization-structure-approval');
  assert.equal(structureCalls, 1, '事前確認なしで構造案を作成する');
  const savedCheckpoint = JSON.parse(JSON.stringify(checkpoints.at(-1)));
  savedCheckpoint.pagedReorganization.sourceFingerprint = 'legacy-fingerprint-truncated-by-storage';
  savedCheckpoint.pagedReorganization.scopeSignature = 'legacy-scope-signature-truncated-by-storage';
  delete savedCheckpoint.pagedReorganization.sourceStateSignature;
  savedCheckpoint.pagedReorganization.structurePlan.sourceFingerprint = 'legacy-fingerprint-truncated-by-storage';
  savedCheckpoint.pagedReorganization.structurePlan.structureSignature = 'legacy-structure-signature-truncated-by-storage';
  delete savedCheckpoint.pagedReorganization.structurePlan.sourceStateSignature;
  const confirmed = await capabilities.buildProposal({
    work: { id: 'high-hold-work', objective: '再編', structureMode: 'design', scope: workContext.scope,
      checkpoint: { ...(structureApproval.checkpoint || {}), ...savedCheckpoint }, pendingInteraction: structureApproval.pendingInteraction },
    plan, message: 'この構造案で続ける', workContext,
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });
  const result = confirmed;

  assert.equal(structureCalls, 1);
  assert.equal(pageCalls, 6, '初回3ページ、再判定2ページ、全体説明を評価する');
  assert.deepEqual(pageCallTargetIds.slice(3).map((ids) => ids.length), [100, 100],
    '保留対象を元ページごとではなく全体から集約して再判定する');
  assert.equal(pageCallTargetIds.some((ids) => ids.includes(opaqueIdByLocalId.get(targets[200]))), true, '3ページ目もAIへ送る');
  assert.equal(result.status, 'proposal_review', result.message);
  assert.equal(result.pendingInteraction, undefined);
  assert.equal(result.proposals.length, 4, '移動先ごとに分割し、最後に依存する旧構造削除案を出す');
  assert.equal(result.targetReviews.length, 201);
  assert.equal(result.targetReviews.filter((item) => item.disposition === 'move').length, 201);
  assert.equal(result.targetReviews.filter((item) => item.disposition === 'hold').length, 0);
  const fallbackMoves = result.proposals.flatMap((item) => item.proposal.operations)
    .filter((operation) => operation.type === 'moveClass' && operation.destinationId === 'unclassified');
  assert.equal(fallbackMoves.length, 200, '保留対象は未分類へ移動する');
  const cleanup = result.proposals.find((item) => item.stage === 'cleanup');
  assert.ok(cleanup);
  assert.equal(cleanup.status, 'waiting_structure');
  assert.ok(cleanup.structureGateIds.length, '旧構造の削除は移動案の適用後に解放する');
  assert.ok(result.proposals.every((item) => item.proposal.operations.length <= 100));
  assert.equal(result.targetReviews.filter((item) => item.disposition === 'unprocessed').length, 0);
  assert.equal(checkpoints.filter((checkpoint) => checkpoint.stage === 'reorganization_page_batch_completed').length, 1,
    '並行で完了した3ページは1回の保存にまとめる');
});
