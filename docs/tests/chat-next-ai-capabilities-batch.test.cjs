const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '../web/js/editor/chat-next');
function load(relativePath, names, dependencies = {}) {
  const source = fs.readFileSync(path.join(root, relativePath), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/export async function /g, 'async function ')
    .replace(/export function /g, 'function ');
  return new Function(...Object.keys(dependencies), `${source}\nreturn { ${names.join(', ')} };`)(...Object.values(dependencies));
}

const { validateProposalResponse, createProposalValidationFailure } = load('proposals/proposal-contract.js', [
  'validateProposalResponse', 'createProposalValidationFailure'
]);
const { connectAlternativeGroups } = load('proposals/alternative-groups.js', ['connectAlternativeGroups']);
const { groupValidatedMovesByParent, mapBatchesConcurrent, splitTargetIds } = load('proposals/proposal-batching.js', ['groupValidatedMovesByParent', 'mapBatchesConcurrent', 'splitTargetIds']);
const { generateProposalWithSingleRepair } = load('proposals/generate-with-repair.js', ['generateProposalWithSingleRepair']);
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
    const parentOpaqueId = request.scope.editableClasses.length ? request.scope.editableClasses[0].parentId : null;
    const payload = {
      message: '各対象を既存の親へまとめる案です。',
      proposals: targets.length ? [{
        id: 'move-group', title: '移動案', summary: '既存の親へ移動', reason: '構成を整理',
        uncertainties: [], questions: [],
        operations: targets.map((item) => ({
          type: 'move_target_class', target: { kind: 'existing_class', classId: item.id, tempId: null },
          newParent: { kind: 'existing_class', classId: parentOpaqueId, tempId: null }, tempId: null, label: null
        }))
      }] : [],
      alternativeGroups: [],
      targetReviews: targets.map((item) => ({ targetId: item.id, disposition: 'move', reason: '移動先に適合' }))
    };
    return { response: { output: [{ content: [{ type: 'output_text', text: JSON.stringify(payload) }] }] } };
  };
  const { createAiCapabilities: makeCapabilities } = load('app/ai-capabilities.js', ['createAiCapabilities'], {
    DISCUSSION_SYSTEM_PROMPT: 'discussion', PROPOSAL_SYSTEM_PROMPT: 'proposal', PROPOSAL_RESPONSE_SCHEMA: {},
    validateProposalResponse, createProposalValidationFailure, connectAlternativeGroups, groupValidatedMovesByParent, mapBatchesConcurrent,
    splitTargetIds, generateProposalWithSingleRepair,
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
