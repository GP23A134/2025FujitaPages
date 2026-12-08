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
  return new Function(...Object.keys(dependencies), `${source}\nreturn { ${names.join(', ')} };`)(...Object.values(dependencies));
}

const { validateProposalResponse, createProposalValidationFailure } = load('proposals/proposal-contract.js', [
  'validateProposalResponse', 'createProposalValidationFailure'
]);
const { connectAlternativeGroups } = load('proposals/alternative-groups.js', ['connectAlternativeGroups']);
const { groupValidatedMovesByParent, mapBatchesConcurrent, splitTargetIds, TARGET_BATCH_SIZE } = load('proposals/proposal-batching.js', ['groupValidatedMovesByParent', 'mapBatchesConcurrent', 'splitTargetIds', 'TARGET_BATCH_SIZE']);
const { generateProposalWithSingleRepair } = load('proposals/generate-with-repair.js', ['generateProposalWithSingleRepair']);
const { expandCompactProposalOperations } = load('proposals/compact-proposal-operations.js', ['expandCompactProposalOperations']);
const { stageDesignProposals } = load('proposals/staged-reorganization.js', ['stageDesignProposals']);
const { createReorganizationPages, mergeReorganizationPageResults, summarizeReorganizationPage, verifyPageCoverage } = load('proposals/paged-reorganization.js', [
  'createReorganizationPages', 'mergeReorganizationPageResults', 'summarizeReorganizationPage', 'verifyPageCoverage'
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
const { createCombinedReorganizationPreview } = load('proposals/combined-reorganization-preview.js', [
  'createCombinedReorganizationPreview'
]);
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
    expandCompactProposalOperations, completeFixedReorganizationProposals, createCombinedReorganizationPreview,
    createReorganizationStructureInputCandidates, selectReorganizationStructureInput,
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

  assert.equal(aiCalls, 2);
  assert.equal(result.status, 'proposal_review');
  assert.equal(result.targetReviews.length, 142);
  assert.equal(result.proposals.length, 2);
  assert.deepEqual(result.proposals.map((item) => item.proposal.operations.length), [100, 42]);
  assert.equal(result.proposals[0].proposal.title, '移動案（既存の親） 1');
});
test('design reorganization splits oversized pages, stores checkpoints, and verifies all targets', async () => {
  const classes = [
    { id: 'top-1', type: 'top', label: '分類領域' },
    { id: 'middle-1', type: 'middle', label: '旧分類', parentId: 'top-1' },
    { id: 'top-2', type: 'top', label: '別分類領域' },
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
    const localIds = [...new Set([...ids, 'middle-1', 'middle-2', 'top-1', 'top-2'])];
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
    const [targetId] = targets[0];
    const destinationId = request.categories[0][1];
    return { response: { output: [{ content: [{ type: 'output_text', text: JSON.stringify({
      message: '既存の親へ移動します。', structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
      proposals: [{ id: `move-${targetId}`, title: '移動案', summary: '既存の親へ移動', reason: '分類整理', uncertainties: [], questions: [],
        operations: [['m', targetId, destinationId]] }], alternativeGroups: [], targetReviews: { unchangedIds: [], holds: [] }
    }) }] }] } };
  };
  const { createAiCapabilities: makeCapabilities } = load('app/ai-capabilities.js', ['createAiCapabilities'], {
    DISCUSSION_SYSTEM_PROMPT: 'discussion', PROPOSAL_SYSTEM_PROMPT: 'proposal', PROPOSAL_RESPONSE_SCHEMA: {},
    validateProposalResponse, createProposalValidationFailure, connectAlternativeGroups, groupValidatedMovesByParent, mapBatchesConcurrent,
    expandCompactProposalOperations, completeFixedReorganizationProposals, createCombinedReorganizationPreview,
    createReorganizationStructureInputCandidates, selectReorganizationStructureInput,
    splitTargetIds, TARGET_BATCH_SIZE, generateProposalWithSingleRepair,
    createReorganizationPages, mergeReorganizationPageResults, summarizeReorganizationPage, verifyPageCoverage, createReorganizationFeedback,
    getReorganizationSignature, MAX_REORGANIZATION_REVISIONS, stageDesignProposals,
    createScopedClassTools: () => ({ definitions: [], execute: async () => ({}) }), runScopedAgentLoop
  });
  const editorContext = { editor, createSnapshot: ({ selectedIds }) => snapshot(selectedIds), getFingerprint: () => fingerprint };
  const client = {
    request: async ({ input, onRequest }) => {
      structurePlanCalls += 1;
      onRequest?.({ requestBytes: 128, attempt: 0 });
      structureInputSizes.push(input[1].content.length);
      if (structurePlanCalls === 1) {
        const tooLarge = new Error('provider input too large');
        tooLarge.code = 'request_too_large';
        throw tooLarge;
      }
      const request = JSON.parse(input[1].content);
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
    work: { id: 'design-work', objective: '再編', policy: '構造設計', structureMode: 'design', scope: { editableIds: targets, dataVersion: 'v1' } },
    plan: { effectiveOperations: ['move_target_class'], structureMode: 'design', reorganizationStyle: 'rebuild_subclasses', targetTypes: ['class'], scopeNeeds: {}, dataNeeds: {} },
    message: '再編案', workContext: { scopeSnapshot: snapshot(targets), expandedScopeSnapshot: null, scope: { editableIds: targets, dataVersion: 'v1' } },
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });

  assert.equal(initial.status, 'awaiting_user');
  assert.equal(initial.pendingInteraction?.id, 'reorganization-cost-confirmation');
  assert.match(initial.pendingInteraction.question, /対象は2件、100件ずつ1ページ/u);
  assert.match(initial.pendingInteraction.question, /合計約2回/u);
  assert.equal(structurePlanCalls, 0, '事前確認の回答前は構造案のAI呼び出しをしない');
  const confirmedCheckpoint = {
    ...initial.checkpoint,
    reorganizationPreflight: { ...initial.checkpoint.reorganizationPreflight, confirmed: true }
  };
  const structureApproval = await capabilities.buildProposal({
    work: { id: 'design-work', objective: '再編', policy: '構造設計', structureMode: 'design', scope: { editableIds: targets, dataVersion: 'v1' },
      checkpoint: initial.checkpoint, pendingInteraction: initial.pendingInteraction },
    plan: { effectiveOperations: ['move_target_class'], structureMode: 'design', reorganizationStyle: 'rebuild_subclasses', targetTypes: ['class'], scopeNeeds: {}, dataNeeds: {} },
    message: '続行する', workContext: { scopeSnapshot: snapshot(targets), expandedScopeSnapshot: null, scope: { editableIds: targets, dataVersion: 'v1' } },
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });
  assert.equal(structureApproval.status, 'awaiting_user');
  assert.equal(structureApproval.pendingInteraction?.id, 'reorganization-structure-approval');
  assert.equal(structurePlanCalls, 2, '確認後にのみ構造案を作る');
  const result = await capabilities.buildProposal({
    work: { id: 'design-work', objective: '再編', policy: '構造設計', structureMode: 'design', scope: { editableIds: targets, dataVersion: 'v1' },
      checkpoint: { ...confirmedCheckpoint, ...(checkpoints.at(-1) || {}), reorganizationPreflight: confirmedCheckpoint.reorganizationPreflight },
      pendingInteraction: structureApproval.pendingInteraction },
    plan: { effectiveOperations: ['move_target_class'], structureMode: 'design', reorganizationStyle: 'rebuild_subclasses', targetTypes: ['class'], scopeNeeds: {}, dataNeeds: {} },
    message: 'この構造案で続ける', workContext: { scopeSnapshot: snapshot(targets), expandedScopeSnapshot: null, scope: { editableIds: targets, dataVersion: 'v1' } },
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });

  assert.equal(aiCalls, 3);
  assert.equal(result.status, 'proposal_review');
  assert.equal(structurePlanCalls, 2);
  assert.ok(structureInputSizes[1] < structureInputSizes[0]);
  assert.deepEqual(result.targetReviews.map((review) => review.targetId).sort(), targets);
  assert.equal(verifyPageCoverage(targets, result.checkpoint.pagedReorganization.pages.map((page) => page.result)).valid, true);
  assert.ok(checkpoints.some((checkpoint) => checkpoint.stage === 'reorganization_pages_resized'));
});

test('stops after the first 200 targets when at least 90 percent are held', async () => {
  const targets = Array.from({ length: 201 }, (_, index) => `class-${String(index + 1).padStart(3, '0')}`);
  const classes = [
    { id: 'top-1', type: 'top', label: '元の分類' },
    { id: 'middle-1', type: 'middle', label: '旧分類', parentId: 'top-1' },
    { id: 'top-2', type: 'top', label: '別の分類' },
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
  const snapshot = (ids) => ({
    editableIds: ids,
    referenceIds: classes.map((item) => item.id).filter((id) => !ids.includes(id)),
    targetTypes: ['class'], opaqueIdByLocalId, localIdByOpaqueId, fingerprint, dataVersion: 'v1',
    context: { referenceHierarchy: true, classes: classes.map((item) => ({
      id: opaqueIdByLocalId.get(item.id), type: item.type, label: item.label,
      access: ids.includes(item.id) ? 'editable' : 'reference_only',
      ...(item.parentId ? { parentId: opaqueIdByLocalId.get(item.parentId) } : {})
    })) }
  });
  let structureCalls = 0;
  let pageCalls = 0;
  let emittedOneMove = false;
  const pageCallTargetIds = [];
  const runScopedAgentLoop = async ({ input }) => {
    pageCalls += 1;
    const request = JSON.parse(input.at(-1).content);
    assert.ok(Array.isArray(request.targets), JSON.stringify(request));
    const ids = request.targets.map(([id]) => id);
    pageCallTargetIds.push(ids);
    const destinationId = request.categories[0][1];
    const movedId = emittedOneMove ? null : ids[0];
    if (movedId) emittedOneMove = true;
    return { response: { output: [{ content: [{ type: 'output_text', text: JSON.stringify({
      message: '判定済みの対象を移動します。', structureAssessment: { needsRevision: false, reason: '', affectedTargetIds: [] },
      proposals: movedId ? [{ id: `move-${movedId}`, title: '移動案', summary: '既存の受け皿へ移動', reason: '固定構造案に適合', uncertainties: [], questions: [],
        operations: [['m', movedId, destinationId]] }] : [], alternativeGroups: [],
      targetReviews: { unchangedIds: [], holds: ids.filter((id) => id !== movedId).map((id) => [id, '分類先を確定できません。']) }
    }) }] }] } };
  };
  const { createAiCapabilities: makeCapabilities } = load('app/ai-capabilities.js', ['createAiCapabilities'], {
    DISCUSSION_SYSTEM_PROMPT: 'discussion', PROPOSAL_SYSTEM_PROMPT: 'proposal', PROPOSAL_RESPONSE_SCHEMA: {},
    validateProposalResponse, createProposalValidationFailure, connectAlternativeGroups, groupValidatedMovesByParent,
    mapBatchesConcurrent, expandCompactProposalOperations, completeFixedReorganizationProposals,
    createCombinedReorganizationPreview, createReorganizationStructureInputCandidates, selectReorganizationStructureInput,
    splitTargetIds, TARGET_BATCH_SIZE, generateProposalWithSingleRepair, createReorganizationPages,
    mergeReorganizationPageResults, summarizeReorganizationPage, verifyPageCoverage, createReorganizationFeedback,
    getReorganizationSignature, MAX_REORGANIZATION_REVISIONS, stageDesignProposals,
    createScopedClassTools: () => ({ definitions: [], execute: async () => ({}) }), runScopedAgentLoop
  });
  const capabilities = makeCapabilities({
    client: { request: async ({ input }) => {
      structureCalls += 1;
      const request = JSON.parse(input[1].content);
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
  const workContext = { scopeSnapshot: snapshot(targets), scope: { editableIds: targets, dataVersion: 'v1' } };
  const preflight = await capabilities.buildProposal({
    work: { id: 'high-hold-work', objective: '再編', structureMode: 'design', scope: workContext.scope },
    plan, message: '再編する', workContext
  });
  assert.equal(preflight.status, 'awaiting_user');
  assert.match(preflight.pendingInteraction.question, /再編対象は201件、100件ずつ3ページ/u);
  assert.equal(structureCalls, 0);
  const cancelled = await capabilities.buildProposal({
    work: { id: 'high-hold-work', objective: '再編', structureMode: 'design', scope: workContext.scope,
      checkpoint: preflight.checkpoint, pendingInteraction: preflight.pendingInteraction },
    plan, message: '再編を中止する', workContext
  });
  assert.equal(cancelled.status, 'completed');
  assert.match(cancelled.message, /再編を中止しました/u);
  assert.equal(structureCalls, 0, '中止では構造案を生成しない');
  const checkpoints = [];
  const confirmed = await capabilities.buildProposal({
    work: { id: 'high-hold-work', objective: '再編', structureMode: 'design', scope: workContext.scope,
      checkpoint: { ...preflight.checkpoint, reorganizationPreflight: {
        ...preflight.checkpoint.reorganizationPreflight, confirmed: true
      } }, pendingInteraction: preflight.pendingInteraction },
    plan, message: '続行する', workContext,
    onCheckpoint: async (checkpoint) => checkpoints.push(checkpoint)
  });
  assert.equal(confirmed.status, 'awaiting_user');
  const result = await capabilities.buildProposal({
    work: { id: 'high-hold-work', objective: '再編', structureMode: 'design', scope: workContext.scope,
      checkpoint: { ...preflight.checkpoint, ...checkpoints.at(-1), reorganizationPreflight: {
        ...preflight.checkpoint.reorganizationPreflight, confirmed: true
      } }, pendingInteraction: confirmed.pendingInteraction },
    plan, message: 'この構造案で続ける', workContext
  });

  assert.equal(structureCalls, 1);
  assert.ok(pageCalls >= 2);
  assert.equal(pageCallTargetIds.some((ids) => ids.includes(targets[200])), false, '3ページ目の対象はAIへ送らない');
  assert.equal(result.status, 'proposal_review', result.message);
  assert.match(result.message, /最初の200件で199\/200件が保留/u);
  assert.match(result.message, /AI明示199件/u);
  assert.match(result.message, /その他199件/u);
  assert.match(result.message, /その他199件（例：対象2/u);
  assert.equal(result.proposals.length, 1, '判定済みの移動をプレビュー用の変更案にする');
  assert.equal(result.proposals[0].proposal.operations.filter((item) => item.type === 'moveClass').length, 1);
  assert.equal(result.partialReorganization.remainingIds.length, 200, '保留と未処理を次の作業に残す');
  assert.deepEqual(result.checkpoint.partialReorganization.remainingIds, result.partialReorganization.remainingIds);
  assert.equal(result.checkpoint.stage, 'reorganization_partial_proposal_review');
  assert.deepEqual(result.pendingInteraction.options, ['残りも続ける', '対象を絞ってやり直す', '再編を中止する']);
  assert.equal(result.targetReviews.filter((item) => item.disposition === 'move').length, 1);
  assert.equal(result.targetReviews.filter((item) => item.disposition === 'hold').length, 199);
  assert.equal(result.targetReviews.filter((item) => item.disposition === 'unprocessed').length, 1);
  assert.equal(result.checkpoint.stage, 'reorganization_partial_proposal_review');
  const continued = await capabilities.buildProposal({
    work: { id: 'high-hold-work', objective: '再編', structureMode: 'design', scope: workContext.scope,
      checkpoint: { ...result.checkpoint, reorganizationPreflight: {
        ...preflight.checkpoint.reorganizationPreflight, confirmed: true
      } }, pendingInteraction: result.pendingInteraction },
    plan, message: '残りも続ける', workContext
  });
  assert.equal(continued.status, 'proposal_review', continued.message);
  assert.equal(continued.targetReviews.length, 201);
  assert.equal(continued.targetReviews.filter((item) => item.disposition === 'unprocessed').length, 0);
  assert.equal(pageCallTargetIds.some((ids) => ids.includes(opaqueIdByLocalId.get(targets[200]))), true,
    '明示的に続行した後は残りのページを判定する');
});
