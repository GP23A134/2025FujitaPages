const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '../web/js/editor/chat-next');
const clusteringSource = fs.readFileSync(path.join(root, 'proposals/move-target-clustering.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { clusterEquivalentMoveTargets, expandClusteredMoveResponse } = new Function(
  `${clusteringSource}\nreturn { clusterEquivalentMoveTargets, expandClusteredMoveResponse };`
)();
const structureCategorySource = fs.readFileSync(path.join(root, 'proposals/reorganization-structure-category-validation.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { reuseSameParentStructureCategories, resetDraftNewStructureCategories } = new Function(
  `${structureCategorySource}\nreturn { reuseSameParentStructureCategories, resetDraftNewStructureCategories };`
)();
function load(relativePath, names, dependencies = {}) {
  const source = fs.readFileSync(path.join(root, relativePath), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/export async function /g, 'async function ')
    .replace(/export function /g, 'function ')
    .replace(/export const /g, 'const ');
  const diagnosticDependencies = {
    clusterEquivalentMoveTargets,
    expandClusteredMoveResponse,
    reuseSameParentStructureCategories,
    resetDraftNewStructureCategories,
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
const { reorganizationStructureSummary } = load('proposals/reorganization-structure-summary.js', ['reorganizationStructureSummary']);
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
  assert.match(source, /failure\?\.cause\?\.message/u);
  assert.match(source, /const pauseWithSavedPages = async \(reason, failure = assemblyError\)/u);
  assert.match(source, /console\.error\('\[AIチャット 再編案の修復未完了\]', failure\)/u);
  assert.doesNotMatch(source, /console\.error\('\[AIチャット 再編案の組み立て失敗\]'/u,
    '修復を試す前の一時的な競合を失敗ログとして記録しない');
  assert.match(source, /既存クラスを使う場合は、そのクラスを選択範囲または共有範囲に含めてから再依頼してください/u);
  assert.match(source, /checkpoint\.lastFailure = \{/u);
  assert.match(source, /nonAiElapsedMs: assemblyMeasurement\s*\?[^:]+:\s*null/u);
  assert.match(source, /message: actionableReason \|\| reason/u);
  assert.match(source, /reorganization_plan_ready/u);
  assert.match(source, /reorganization_structure_awaiting_approval/u);
  assert.match(source, /applyDirectStructureLabelOverrides\(structureCategories, selectedStructureNodes, previousStructure\)/u);
  assert.match(entry, /ai-structure-plan-duplicate-warning/u);
  assert.match(entry, /ai-structure-plan-label-input/u);
  assert.match(entry, /ai-structure-plan-edit-label/u);
  assert.match(entry, /名称を編集/u);
  assert.match(entry, /この構造案で続ける/u, '既存の保存済み確認状態は復元できる');
  assert.match(entry, /requestsStructureLabelRevision/u);
  assert.match(entry, /labelInput\.addEventListener\('keydown'/u);
  assert.match(entry, /labelInput\.select\(\)/u);
  assert.match(entry, /labelValidation\.textContent/u);
  assert.doesNotMatch(entry, /continueButton|replanButton|ai-structure-plan-replan/u);
  assert.match(source, /directStructureLabelAction === 'continue'/u);
  assert.doesNotMatch(source, /if \(!categories\.length && rejectedCategories\.length\) structureApproval = 'approved'/u);
  assert.match(source, /savedStructure\.categories\.length > 0/u, '空の保存済み構造案は再利用しない');
  assert.match(source, /reorganization_structure_validation_failed/u);
  assert.match(source, /if \(!fixedStructurePlan\.categories\.length && !reorganizationMoveDestinations\.length\)/u,
    '構造案も参照移動先も空ならページ判定前に停止する');
  assert.match(source, /referenceDestinations: \(workContext\.reorganizationMoveDestinations \|\| \[\]\)/u);
  assert.match(source, /移動先はcategoriesまたはreferenceDestinationsにある分類先だけ/u,
    '参照先も移動先の許可リストとして明示する');
  assert.doesNotMatch(source, /移動先はcategoriesにある分類先だけです/u,
    'categoriesだけを移動先にする古い制約を残さない');
  assert.match(source, /const appliedIds = new Set\(savedStructure\.structureApplied \? \(savedStructure\.appliedClassIds \|\| \[\]\) : \[\]\)/u,
    '構造適用後に確定した参照先IDを保存する');
  assert.match(source, /externalReferenceIds\.has\(category\.classId\) && !appliedIds\.has\(category\.classId\)/u,
    '構造適用前は外部参照先を含む保存済み構造案を再利用しない');
  assert.match(entry, /appendReorganizationStructureCard\(result\)/u,
    '構造案の確認待ちでは既存の編集可能なカードを表示する');
});

test('structure proposal generation stops before any request when saved and approved target IDs differ', async () => {
  let requests = 0;
  let checkpoints = 0;
  const { createAiCapabilities: makeCapabilities } = load('app/ai-capabilities.js', ['createAiCapabilities'], {
    TARGET_BATCH_SIZE
  });
  const capabilities = makeCapabilities({
    client: { request: async () => { requests += 1; throw new Error('must not request'); } },
    getApiRequestConfig: () => ({ apiKey: 'key', model: 'test' }),
    editorContext: { editor: { getState: () => ({ classes: [] }) } }
  });
  const result = await capabilities.buildProposal({
    work: { id: 'scope-mismatch-work', structureMode: 'design', scope: { editableIds: ['approved-id'] } },
    plan: { structureMode: 'design', effectiveOperations: [] },
    message: 'この構造案で続ける',
    workContext: {
      scopeSnapshot: { editableIds: ['current-id'], referenceIds: [] },
      expandedScopeSnapshot: null
    },
    onCheckpoint: async () => { checkpoints += 1; }
  });
  assert.equal(result.status, 'stale');
  assert.match(result.message, /作業範囲.*構造案の対象範囲.*一致しない/u);
  assert.equal(requests, 0);
  assert.equal(checkpoints, 0);
});

test('explicit structure approval never generates a replacement plan when the saved plan cannot be reused', async () => {
  let requests = 0;
  const { createAiCapabilities: makeCapabilities } = load('app/ai-capabilities.js', ['createAiCapabilities'], {
    TARGET_BATCH_SIZE
  });
  const capabilities = makeCapabilities({
    client: { request: async () => { requests += 1; throw new Error('must not request'); } },
    getApiRequestConfig: () => ({ apiKey: 'key', model: 'test' }),
    editorContext: { editor: { getState: () => ({ classes: [], relations: [] }) } }
  });
  const snapshot = {
    editableIds: ['target-1'], referenceIds: [], targetTypes: ['class'], fingerprint: 'same-state',
    scope: { stateSignature: 'same-state' },
    context: { referenceHierarchy: false, classes: [] }
  };
  const result = await capabilities.buildProposal({
    work: {
      id: 'approved-work', structureMode: 'design', reorganizationStyle: 'rebuild_subclasses',
      targetTypes: ['class'], scope: {
        editableIds: ['target-1'], referenceIds: [], referenceHierarchy: false, stateSignature: 'same-state'
      },
      pendingInteraction: { id: 'reorganization-structure-approval' },
      checkpoint: { pagedReorganization: { structurePlan: { version: 'obsolete', targetIds: ['target-1'] } } }
    },
    plan: { structureMode: 'design', reorganizationStyle: 'rebuild_subclasses', effectiveOperations: [] },
    message: 'この構造案で続ける', workContext: { scopeSnapshot: snapshot, expandedScopeSnapshot: null }
  });
  assert.equal(result.status, 'stale');
  assert.match(result.message, /確認済みの構造案を現在の対象範囲で再利用できない/u);
  assert.equal(requests, 0);
});

test('empty structure plan responses are retried once and remain empty only after the retry', async () => {
  let requests = 0;
  const result = await requestReorganizationStructurePlan({
    client: { request: async () => { requests += 1; return JSON.stringify({ categories: [] }); } },
    config: { model: 'test-model' },
    candidates: [{ profileIndex: 0, input: [{ role: 'user', content: 'plan' }] }],
    responseSchema: {}, maxRequestBytes: 10000, requireText: (value) => value,
    selectReorganizationStructureInput: undefined,
    findInvalidDestinations: () => []
  });
  assert.equal(requests, 2);
  assert.deepEqual(result.rawPlan, { categories: [] });
  assert.equal(result.error, null);
  assert.match(result.selectedInput.input.at(-1).content, /新設クラス案を作り直し/u);
  assert.match(result.selectedInput.input.at(-1).content, /new_middleをそのまま引き継がない/u);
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
    createReorganizationStructureInputCandidates, reorganizationStructureSummary, selectReorganizationStructureInput, ...noReasonGeneration,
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
test('design reorganization keeps target coverage after reference-only retries on split pages', async () => {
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
  const structureInstructionSizes = [];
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
    const destinationId = request.referenceDestinations.find((item) => item.label === '既存の受け皿')?.id;
    const shouldMove = Boolean(destinationId) && targetLabel.startsWith('対象A');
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
    createReorganizationStructureInputCandidates, reorganizationStructureSummary, selectReorganizationStructureInput, ...noReasonGeneration,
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
      structureInstructionSizes.push(input[0].content.length);
      if (structurePlanCalls === 1) {
        const tooLarge = new Error('provider input too large');
        tooLarge.code = 'request_too_large';
        throw tooLarge;
      }
      const request = JSON.parse([...input].reverse().find((item) => item.role === 'user'
        && item.content.trim().startsWith('{'))?.content || input.at(-1).content);
      assert.equal(request.latestInstruction, '中間クラスの部分から作り直し',
        '構造案の初回生成では確認応答でなく元の依頼を渡す');
      assert.equal(Object.hasOwn(request, 'referenceHierarchy'), false);
      assert.equal(Object.hasOwn(request, 'eligibleDestinations'), false);
      assert.equal(Object.hasOwn(request, 'eligibleParents'), false);
      assert.equal(Object.hasOwn(request, 'oldMiddleClasses'), false);
      assert.equal(JSON.stringify(request).includes('既存の受け皿'), false,
        '構造生成AIには選択対象以外のクラスを渡さない');
      return { output: [{ content: [{ type: 'output_text', text: JSON.stringify({
        message: '参照先は移動候補として扱います。', rationale: '構造案に参照先を含めないため', categories: []
      }) }] }] };
    }
  };
  const capabilities = makeCapabilities({ client, getApiRequestConfig: () => ({ apiKey: 'key', model: 'test', maxOutputTokens: 1000 }),
    editorContext, getCurrentDataHash: async () => 'preview-data-hash' });
  const targets = ['class-a', 'class-b'];
  const checkpoints = [];
  const initial = await capabilities.buildProposal({
    work: { id: 'design-work', objective: '中間クラスの部分から作り直し', policy: '構造設計', structureMode: 'design', scope: { editableIds: targets, dataVersion: 'v1' } },
    plan: { effectiveOperations: ['move_target_class'], structureMode: 'design', reorganizationStyle: 'rebuild_subclasses', targetTypes: ['class'], scopeNeeds: {}, dataNeeds: {} },
    message: '再編案', workContext: { scopeSnapshot: snapshot(targets), expandedScopeSnapshot: null, scope: { editableIds: targets, dataVersion: 'v1' } },
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });

  assert.equal(initial.status, 'awaiting_user', initial.message);
  assert.equal(initial.pendingInteraction.id, 'reorganization-structure-approval');
  assert.equal(structurePlanCalls, 3, 'サイズ超過時の縮小と空構造案の再試行を行う');
  const result = await capabilities.buildProposal({
    work: { id: 'design-work', objective: '中間クラスの部分から作り直し', policy: '構造設計', structureMode: 'design',
      scope: { editableIds: targets, dataVersion: 'v1' }, checkpoint: { ...(initial.checkpoint || {}), ...checkpoints.at(-1) },
      pendingInteraction: initial.pendingInteraction },
    plan: { effectiveOperations: ['move_target_class'], structureMode: 'design', reorganizationStyle: 'rebuild_subclasses',
      targetTypes: ['class'], scopeNeeds: {}, dataNeeds: {} },
    message: 'この構造案で続ける', workContext: {
      scopeSnapshot: snapshot(targets), expandedScopeSnapshot: null, scope: { editableIds: targets, dataVersion: 'v1' }
    }, onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });

  assert.equal(aiCalls, 9, '分割後の初回ページ判定、参照先だけの未解決対象判定と検証時の再試行を処理する');
  assert.equal(result.status, 'proposal_review');
  assert.ok(result.proposals.every((item) => item.baseDataHash === 'preview-data-hash'),
    'reorganization previews use the same data hash as the preview validator');
  assert.equal(structurePlanCalls, 3);
  assert.equal(structureInputSizes[1], structureInputSizes[0], '入力サイズ対応でも対象クラス名は省略しない');
  assert.ok(structureInstructionSizes[1] < structureInstructionSizes[0], 'サイズ超過時は指示文を短くして全対象を保つ');
  assert.ok(result.checkpoint.pagedReorganization.structurePlan.categories.length === 0,
    '参照先候補があれば空の構造案でも移動判定を続ける');
  assert.ok(aiCalls >= 3);
  assert.deepEqual(result.targetReviews.map((review) => review.targetId).sort(), targets);
  assert.ok(result.proposals.length <= 1, '再判定で確定できた移動案だけを残す');
  assert.equal(verifyPageCoverage(targets, result.checkpoint.pagedReorganization.pages.map((page) => page.result)).valid, true);
  assert.ok(checkpoints.some((checkpoint) => checkpoint.stage === 'reorganization_pages_resized'));
});

test('fixed reorganization reevaluates only unresolved IDs and keeps first-pass moves', async () => {
  const classes = [
    { id: 'top-source', type: 'top', label: '元の分類' },
    { id: 'middle-old', type: 'middle', label: '旧分類', parentId: 'top-source' },
    { id: 'middle-sibling', type: 'middle', label: '同じ上位の参照候補', parentId: 'top-source' },
    { id: 'top-destination', type: 'top', label: '受け皿分類' },
    { id: 'unclassified', type: 'top', label: '未分類' },
    { id: 'middle-destination', type: 'middle', label: '受け皿', parentId: 'top-destination' },
    { id: 'class-a', type: 'class', label: '対象A' },
    { id: 'class-b', type: 'class', label: '対象B' }
  ];
  const relations = [
    { child: 'middle-old', parent: 'top-source' },
    { child: 'middle-sibling', parent: 'top-source' },
    { child: 'middle-destination', parent: 'top-destination' },
    { child: 'class-a', parent: 'middle-old' },
    { child: 'class-b', parent: 'middle-old' }
  ];
  const fingerprint = JSON.stringify({ classes, relations });
  const editor = { getState: () => ({ classes, relations }), applyOperations: (operations) => ({ classes, relations, operations }) };
  const snapshot = (ids, referenceHierarchy = true) => {
    const localIds = [...new Set([...ids, 'middle-old', 'middle-sibling', 'middle-destination', 'top-source', 'top-destination', 'unclassified'])];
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
    const request = JSON.parse([...input].reverse().find((item) => item.role === 'user'
      && item.content.trim().startsWith('{'))?.content || input.at(-1).content);
    const ids = request.targets.map((item) => Array.isArray(item) ? item[0] : item.id);
    requestTargetIds.push(ids);
    pageRequests.push(request);
    pageCalls += 1;
    const targetId = ids[0];
    const destinationId = request.referenceDestinations.find((item) => item.label === '受け皿')?.id;
    const shouldMove = Boolean(destinationId);
    const deferringTargetIds = shouldMove ? [] : request.targets.map((target) => Array.isArray(target) ? target[0] : target.id);
    return { response: { output: [{ content: [{ type: 'output_text', text: JSON.stringify({
      message: '確定済みの受け皿へ移動します。',
      structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
      proposals: shouldMove ? request.targets.map((target, index) => {
        const id = Array.isArray(target) ? target[0] : target.id;
        return { id: `move-${pageCalls}-${index}`, title: '移動案', summary: '受け皿へ移動', reason: '分類整理',
          uncertainties: [], questions: [], operations: [['m', id, destinationId]] };
      }) : [],
      alternativeGroups: [], targetReviews: { unchangedIds: [], holds: deferringTargetIds.map((id) => [id, 'no_matching_category']) }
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
    createReorganizationStructureInputCandidates, reorganizationStructureSummary, selectReorganizationStructureInput, ...noReasonGeneration,
    splitTargetIds, TARGET_BATCH_SIZE, generateProposalWithSingleRepair,
    createReorganizationPages, mergeReorganizationPageResults, resolveUnresolvedStructureTargets, summarizeReorganizationPage, verifyPageCoverage, createReorganizationFeedback,
    getReorganizationSignature, MAX_REORGANIZATION_REVISIONS, stageDesignProposals,
    createScopedClassTools: () => ({ definitions: [], execute: async () => ({}) }), runScopedAgentLoop
  });
  const client = { request: async ({ input }) => {
    structureCalls += 1;
    const request = JSON.parse([...input].reverse().find((item) => item.role === 'user'
      && item.content.trim().startsWith('{'))?.content || input.at(-1).content);
    assert.equal(Object.hasOwn(request, 'referenceHierarchy'), false);
    assert.equal(Object.hasOwn(request, 'eligibleDestinations'), false);
    assert.equal(Object.hasOwn(request, 'eligibleParents'), false);
    assert.equal(JSON.stringify(request).includes('受け皿'), false);
    assert.equal(JSON.stringify(request).includes('同じ上位の参照候補'), false);
    return { output: [{ content: [{ type: 'output_text', text: JSON.stringify({
      message: '参照先を移動候補として使います。', rationale: '参照先は構造案から分離します。', categories: []
    }) }] }] };
  } };
  const editorContext = { editor, createSnapshot: ({ selectedIds }) => snapshot(selectedIds), getFingerprint: () => fingerprint };
  const capabilities = makeCapabilities({ client, getApiRequestConfig: () => ({ apiKey: 'key', model: 'test', maxOutputTokens: 1000 }), editorContext });
  const plan = { effectiveOperations: ['move_target_class'], structureMode: 'design', reorganizationStyle: 'rebuild_subclasses',
    targetTypes: ['class'], scopeNeeds: {}, dataNeeds: {} };
  const scope = { editableIds: targets, dataVersion: 'v1' };
  const workContext = { scopeSnapshot: snapshot(targets), expandedScopeSnapshot: null, scope };
  const checkpoints = [];
  const initialProgressEvents = [];
  const initial = await capabilities.buildProposal({
    work: { id: 'retry-work', objective: '中間クラスを再編', policy: '構造設計', structureMode: 'design', scope },
    plan, message: '再編案', workContext,
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint),
    onProgress: async (event) => initialProgressEvents.push(event)
  });
  assert.equal(initial.status, 'awaiting_user', initial.message);
  assert.equal(initial.pendingInteraction.id, 'reorganization-structure-approval');
  assert.equal(initial.pendingInteraction.structureItems[0].kind, '情報', '空の構造案も画面で説明する');
  assert.equal(initialProgressEvents.some((event) => event.type === 'reorganization_page'), false,
    '構造案の確認が終わるまで対象クラスの移動判定を始めない');
  const result = await capabilities.buildProposal({
    work: { id: 'retry-work', objective: '再編', policy: '構造設計', structureMode: 'design', scope,
      checkpoint: { ...(initial.checkpoint || {}), ...checkpoints.at(-1) }, pendingInteraction: initial.pendingInteraction },
    plan, message: 'この構造案で続ける', workContext,
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });

  assert.equal(structureCalls, 2, result.message);
  assert.equal(pageCalls, 2);
  const opaqueIds = snapshot(targets).opaqueIdByLocalId;
  assert.deepEqual(requestTargetIds[0], targets.map((id) => opaqueIds.get(id)));
  assert.deepEqual(requestTargetIds[1], targets.map((id) => opaqueIds.get(id)), '二回目は初回で保留した対象だけを判定する');
  assert.equal(pageRequests[1].targets[0].currentParent.label, '旧分類', '移動先判定には対象の現在の親クラスを文脈として渡す');
  assert.equal(pageRequests[1].targets[0].currentParent.type, 'middle');
  assert.equal(pageRequests[0].referenceDestinations.length, 0, '初回は構造案の分類先だけを使う');
  assert.ok(pageRequests[1].referenceDestinations.some((item) => item.label === '受け皿'),
    '二回目の判定では参照範囲の既存クラスを移動先候補として渡す');
  assert.ok(pageRequests[1].referenceDestinations.some((item) => item.label === '同じ上位の参照候補'),
    '対象の祖先でない参照クラスは同じ上位クラス配下でも移動先候補として渡す');
  assert.equal(pageRequests[1].categories.some((item) => item.destinationId === pageRequests[1].targets[0].currentParent.id), false,
    '現在の親クラスは構造案で許可された移動先でない限り移動先候補にしない');
  assert.equal(pageRequests[1].reorganizationPlanStatus, 'ready');
  assert.equal(pageRequests[1].categories.length, 0, '二回目は構造案の分類先を使わない');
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
    const destinationId = request.referenceDestinations.find((item) => item.label === '既存の受け皿')?.id;
    const movedId = destinationId && !emittedOneMove ? ids[0] : null;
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
    createCombinedReorganizationPreviews, createReorganizationStructureInputCandidates, reorganizationStructureSummary, selectReorganizationStructureInput,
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
      const request = JSON.parse([...input].reverse().find((item) => item.role === 'user'
        && item.content.trim().startsWith('{'))?.content || input.at(-1).content);
      assert.equal(Object.hasOwn(request, 'referenceHierarchy'), false);
      assert.equal(Object.hasOwn(request, 'eligibleDestinations'), false);
      assert.equal(Object.hasOwn(request, 'eligibleParents'), false);
      assert.equal(JSON.stringify(request).includes('middle-2'), false,
        '構造生成AIに非選択クラスを渡さない');
      return { output: [{ content: [{ type: 'output_text', text: JSON.stringify({
        message: '構造案に参照先を含めません。', rationale: '参照先は移動先候補です。', categories: []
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
  const initial = await capabilities.buildProposal({
    work: { id: 'high-hold-work', objective: '再編', structureMode: 'design', scope: workContext.scope },
    plan, message: '再編する', workContext,
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });
  assert.equal(initial.status, 'awaiting_user', initial.message);
  assert.equal(initial.pendingInteraction.id, 'reorganization-structure-approval');
  const result = await capabilities.buildProposal({
    work: { id: 'high-hold-work', objective: '再編', structureMode: 'design', scope: workContext.scope,
      checkpoint: { ...(initial.checkpoint || {}), ...checkpoints.at(-1) }, pendingInteraction: initial.pendingInteraction },
    plan, message: 'この構造案で続ける', workContext,
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });
  assert.equal(result.status, 'proposal_review', result.message);
  assert.equal(result.pendingInteraction, undefined, '構造案確認後、全ページの移動判定まで終えてから一度にプレビューする');
  assert.equal(structureCalls, 2, '空の構造案を一度だけ再試行し、参照先を分離して判定する');

  assert.equal(structureCalls, 2);
  assert.equal(pageCalls, 7, '初回3ページと参照先だけの再判定ページを評価する');
  assert.deepEqual(pageCallTargetIds.slice(3).map((ids) => ids.length), [100, 100, 1],
    '保留対象を元ページごとではなく全体から集約して再判定する');
  assert.equal(pageCallTargetIds.some((ids) => ids.includes(opaqueIdByLocalId.get(targets[200]))), true, '3ページ目もAIへ送る');
  assert.equal(result.status, 'proposal_review', result.message);
  assert.equal(result.pendingInteraction, undefined);
  assert.equal(result.proposals.length, 3, '中間クラス単位の移動案を100操作以内に分割する');
  assert.equal(result.targetReviews.length, 201);
  assert.equal(result.targetReviews.filter((item) => item.disposition === 'move').length, 1);
  assert.equal(result.targetReviews.filter((item) => item.disposition === 'hold').length, 200);
  const finalOperations = result.proposals.flatMap((item) => item.proposal.operations);
  assert.equal(finalOperations.filter((operation) => operation.type === 'moveClass'
    && operation.destinationId === 'top-1').length, 200, '保留対象は旧中間クラスから上位クラスへ移す');
  assert.equal(result.targetReviews.filter((item) => item.cleanupDestinationId === 'top-1').length, 200);
  assert.match(result.message, /現状維持・保留のうち200件を上位クラスへ整理移動/u);
  assert.equal(finalOperations.filter((operation) => operation.type === 'deleteClass').length, 0, '旧中間クラスは削除しない');
  assert.equal(finalOperations.some((operation) => operation.type === 'moveClass'
    && operation.destinationId === 'unclassified'), false, '未分類を退避先として使わない');
  assert.ok(result.proposals.every((item) => item.proposal.operations.length <= 100));
  assert.equal(result.targetReviews.filter((item) => item.disposition === 'unprocessed').length, 0);
  assert.equal(checkpoints.filter((checkpoint) => checkpoint.stage === 'reorganization_page_batch_completed').length, 1,
    '並行で完了した3ページは1回の保存にまとめる');
});
