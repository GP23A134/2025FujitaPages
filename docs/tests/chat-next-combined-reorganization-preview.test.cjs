const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/proposals/combined-reorganization-preview.js'), 'utf8')
  .replace(/export function /g, 'function ');
const { createCombinedReorganizationPreview, createCombinedReorganizationPreviews } = new Function(`${source}\nreturn { createCombinedReorganizationPreview, createCombinedReorganizationPreviews };`)();

function loadProductionApplyOperations() {
  const eventsPath = path.join(__dirname, '../web/js/editor/events.js');
  const eventsSource = fs.readFileSync(eventsPath, 'utf8');
  const start = eventsSource.indexOf('  applyOperations(operations, expectedFingerprint');
  const end = eventsSource.indexOf('  commitCandidate(candidate, historyMetadata = {})', start);
  assert.ok(start >= 0 && end > start, 'production applyOperations method is present');
  const method = eventsSource.slice(start, end).trim().replace(/,$/, '');
  const kind = (id) => /^(?:new-)?t[_-]/u.test(String(id)) ? 'top'
    : /^(?:new-)?m[_-]/u.test(String(id)) ? 'middle' : 'class';
  const isUnclassified = (item) => kind(item.id) === 'top' && item.label === '未分類';
  return new Function('kind', 'isUnclassified', `return ({ ${method} }).applyOperations;`)(kind, isUnclassified);
}

const add = (temporaryId, label, parentId, description = '') => ({
  type: 'addClass', classType: 'middle', temporaryId, label, parentId, description
});
const move = (classId, destinationId) => ({ type: 'moveClass', classId, destinationId });
const item = (id, operations, editableIds = []) => ({
  proposal: { id, title: id, summary: id, reason: '理由は判定後に作成します。', uncertainties: [] },
  operations, editableIds, availableIds: ['top-1'], operationPolicy: { allowMove: true },
  baseFingerprint: 'fingerprint-1', baseDataHash: 'hash-1', status: 'pending'
});
const createEditor = (classes = [{ id: 'top-1', type: 'top', label: '上位分類' }], relations = []) => {
  const applied = [];
  return {
    applied,
    getState: () => ({ classes, relations }),
    applyOperations: (...args) => { applied.push(args); return { candidate: true }; }
  };
};

test('groups new classes with their moves and keeps nested structure cards dependent by parent', () => {
  const editor = createEditor();
  const fillerMoves = Array.from({ length: 98 }, (_, index) => move(`extra-${index}`, 'reorg:middle'));
  const proposals = [item('page-1', [
    add('reorg:middle', '中間分類', 'top-1', '中間分類の基準'),
    move('class-a', 'reorg:middle'),
    add('reorg:leaf', '下位分類', 'reorg:middle', '下位分類の基準'),
    move('class-b', 'reorg:leaf'),
    ...fillerMoves
  ], ['class-a', 'class-b', ...fillerMoves.map((operation) => operation.classId)])];

  const grouped = createCombinedReorganizationPreviews(proposals, [], editor, 'work-1', {
    categories: [
      { kind: 'new_middle', tempId: 'reorg:middle', label: '中間分類', parentId: 'top-1', criteria: '中間分類の基準' },
      { kind: 'new_middle', tempId: 'reorg:leaf', label: '下位分類', parentId: 'reorg:middle', criteria: '下位分類の基準' }
    ]
  });
  assert.equal(grouped.length, 2);
  const [parent, child] = grouped;
  assert.equal(parent.operations.length, 100);
  assert.deepEqual(parent.operations.slice(0, 2), [
    add('reorg:middle', '中間分類', 'top-1', '中間分類の基準'), move('class-a', 'reorg:middle')
  ]);
  assert.deepEqual(child.operations, [add('reorg:leaf', '下位分類', 'reorg:middle', '下位分類の基準'), move('class-b', 'reorg:leaf')]);
  assert.equal(parent.structureDependencyId, null);
  assert.equal(parent.choiceBundleMemberIds, undefined);
  assert.equal(child.structureDependencyId, parent.proposal.id);
  assert.equal(child.choiceBundleRootId, undefined);
  assert.equal(child.status, 'pending');
  assert.equal(editor.applied.length, 1, '依存のない親案だけを先に検証する');
  assert.equal(parent.candidate, null, '候補グラフを提案に保持しない');
});

test('bundles independent destination groups into one applicable reorganization plan', () => {
  const editor = createEditor([
    { id: 'top-1', type: 'top', label: '上位1' }, { id: 'top-2', type: 'top', label: '上位2' },
    { id: 'middle-1', type: 'middle', label: '分類1' }, { id: 'middle-2', type: 'middle', label: '分類2' },
    { id: 'class-a', type: 'class', label: '対象A' }, { id: 'class-b', type: 'class', label: '対象B' }
  ], [
    { child: 'middle-1', parent: 'top-1' }, { child: 'middle-2', parent: 'top-2' },
    { child: 'class-a', parent: 'top-1' }, { child: 'class-b', parent: 'top-2' }
  ]);
  const grouped = createCombinedReorganizationPreviews([
    item('move-a', [move('class-a', 'middle-1')], ['class-a']),
    item('move-b', [move('class-b', 'middle-2')], ['class-b'])
  ], [], editor, 'whole-reorganization');
  assert.equal(grouped.length, 2, '親ごとの確認カードを残す');
  const root = grouped.find((proposal) => proposal.choiceBundleMemberIds?.length);
  assert.ok(root, '一括適用する親カードを持つ');
  assert.equal(grouped.some((proposal) => proposal.status === 'waiting_structure'), false);
  assert.equal(root.choiceBundleMemberIds.length, 1);
  assert.equal(root.editableIds.includes('class-b'), true);
  assert.equal(grouped.find((proposal) => proposal.choiceBundleRootId === root.proposal.id)?.status, 'pending');
  assert.match(root.proposal.summary, /小規模な変更をまとめます/u);
});

test('after structure approval, splits each destination into linked cards without bundling different destinations', () => {
  const destinationA = { id: 'middle-a', type: 'middle', label: '移動先A' };
  const destinationB = { id: 'middle-b', type: 'middle', label: '移動先B' };
  const movesA = Array.from({ length: 101 }, (_, index) => move(`class-a-${index}`, destinationA.id));
  const movesB = [move('class-b-1', destinationB.id)];
  const source = item('moves-after-structure', [...movesA, ...movesB], [
    ...movesA.map((operation) => operation.classId), ...movesB.map((operation) => operation.classId)
  ]);
  source.availableIds = ['top-1', destinationA.id, destinationB.id];
  const editor = createEditor([
    { id: 'top-1', type: 'top', label: '上位分類' }, destinationA, destinationB,
    ...source.operations.map((operation) => ({ id: operation.classId, type: 'class', label: operation.classId }))
  ], []);
  const grouped = createCombinedReorganizationPreviews([source], [], editor, 'after-structure', {
    additions: [], moves: [], categories: [], structureApplied: true
  });
  const destinationAProposals = grouped.filter((proposal) => proposal.parentGroupKey === destinationA.id);
  const destinationBProposals = grouped.filter((proposal) => proposal.parentGroupKey === destinationB.id);
  assert.equal(destinationAProposals.length, 2);
  assert.ok(destinationAProposals.every((proposal) => proposal.operations.length <= 100));
  assert.equal(destinationAProposals.filter((proposal) => proposal.choiceBundleMemberIds?.length).length, 1);
  assert.equal(destinationAProposals.filter((proposal) => proposal.choiceBundleRootId).length, 1);
  assert.equal(destinationBProposals.length, 1);
  assert.equal(destinationBProposals[0].choiceBundleId, undefined, '別移動先とは連動しない');
  assert.equal(destinationAProposals.find((proposal) => proposal.choiceBundleMemberIds?.length)
    .choiceBundleMemberIds.includes(destinationBProposals[0].proposal.id), false);
});

test('reuses a same-name existing middle class under the same parent without deleting it', () => {
  const existing = { id: 'middle-existing', type: 'middle', label: '既存分類' };
  const existingChild = { id: 'middle-child', type: 'middle', label: '配下分類' };
  const editor = createEditor([
    { id: 'top-1', type: 'top', label: '上位分類' }, existing, existingChild,
    { id: 'class-a', type: 'class', label: '対象' }, { id: 'class-b', type: 'class', label: '孫対象' }
  ], [
    { child: existing.id, parent: 'top-1' }, { child: 'class-a', parent: existing.id },
    { child: existingChild.id, parent: existing.id }, { child: 'class-b', parent: existingChild.id }
  ]);
  const proposal = item('replace-existing', [
    add('reorg:existing', '既存分類', 'top-1'), move('class-a', 'reorg:existing')
  ], ['class-a']);
  proposal.operationPolicy = { allowedTypes: ['moveClass'], moveSourceTypes: ['class'], allowDelete: false };
  const grouped = createCombinedReorganizationPreviews([proposal], [], editor, 'work-replace-existing', {
    additions: [{ temporaryId: 'reorg:existing', classType: 'middle', label: '既存分類', parentId: 'top-1' }],
    categories: [{ kind: 'new_middle', tempId: 'reorg:existing', label: '既存分類', parentId: 'top-1' }]
  });
  assert.equal(grouped.length, 1);
  assert.deepEqual(grouped[0].operations, [move('class-a', 'middle-existing')]);
  assert.equal(grouped[0].editableIds.includes('middle-existing'), false, '既存中間クラス自体を変更しない');
  const realEditor = {
    getState: () => ({
      classes: [
        { id: 'top-1', type: 'top', label: '上位分類' }, existing, existingChild,
        { id: 'class-a', type: 'class', label: '対象' }, { id: 'class-b', type: 'class', label: '孫対象' }
      ],
      relations: [
        { child: 'middle-existing', parent: 'top-1' }, { child: 'class-a', parent: 'middle-existing' },
        { child: 'middle-child', parent: 'middle-existing' }, { child: 'class-b', parent: 'middle-child' }
      ]
    }),
    applyOperations: loadProductionApplyOperations()
  };
  const state = realEditor.getState();
  const candidate = realEditor.applyOperations(grouped[0].operations,
    JSON.stringify({ classes: state.classes, relations: state.relations }), grouped[0].editableIds,
    grouped[0].availableIds, grouped[0].operationPolicy);
  assert.equal(candidate.classes.some((item) => item.id === 'middle-existing'), true);
  assert.equal(candidate.relations.find((relation) => relation.child === 'class-a')?.parent, 'middle-existing');
  assert.equal(candidate.relations.find((relation) => relation.child === 'middle-child')?.parent, 'middle-existing');
  assert.equal(candidate.relations.find((relation) => relation.child === 'class-b')?.parent, 'middle-child');
});

test('keeps old middle classes when their descendants are reorganized', () => {
  const classes = [
    { id: 'top-1', type: 'top', label: '上位分類' },
    { id: 'middle-old', type: 'middle', label: '旧分類' },
    { id: 'class-hold', type: 'class', label: '保留対象' },
    { id: 'class-move', type: 'class', label: '移動対象' }
  ];
  const editor = createEditor(classes, [
    { child: 'middle-old', parent: 'top-1' },
    { child: 'class-hold', parent: 'middle-old' },
    { child: 'class-move', parent: 'middle-old' }
  ]);
  const grouped = createCombinedReorganizationPreviews([
    item('reorganization', [
      add('reorg:new-middle', '新分類', 'top-1'),
      move('class-move', 'reorg:new-middle')
    ], ['class-move'])
  ], [], editor, 'cleanup-reorganization', {
    additions: [{ temporaryId: 'reorg:new-middle', classType: 'middle', label: '新分類', parentId: 'top-1' }],
    cleanupMoves: [move('class-hold', 'top-1')],
    excludedOldMiddleIds: ['middle-old'],
    categories: [{ kind: 'new_middle', tempId: 'reorg:new-middle', label: '新分類', parentId: 'top-1' }]
  });

  assert.equal(grouped.length, 1);
  assert.deepEqual(grouped[0].operations.map((operation) => operation.type), ['addClass', 'moveClass', 'moveClass']);
  assert.ok(grouped[0].operations.some((operation) => operation.type === 'moveClass'
    && operation.classId === 'class-hold' && operation.destinationId === 'top-1'));
  assert.equal(grouped[0].operations.some((operation) => operation.type === 'deleteClass'), false);
  assert.equal(grouped[0].operations.some((operation) => operation.type === 'deleteClass'), false);
});

test('does not delete an old middle class reused by a same-parent new category', () => {
  const editor = createEditor([
    { id: 'top-1', type: 'top', label: '上位分類' },
    { id: 'middle-existing', type: 'middle', label: '再利用分類' },
    { id: 'class-a', type: 'class', label: '対象' }
  ], [
    { child: 'middle-existing', parent: 'top-1' },
    { child: 'class-a', parent: 'middle-existing' }
  ]);
  const [proposal] = createCombinedReorganizationPreviews([
    item('reuse-with-cleanup', [
      add('reorg:reuse', '再利用分類', 'top-1'),
      move('class-a', 'reorg:reuse')
    ], ['class-a'])
  ], [], editor, 'reuse-with-cleanup', {
    additions: [{ temporaryId: 'reorg:reuse', classType: 'middle', label: '再利用分類', parentId: 'top-1' }],
    excludedOldMiddleIds: ['middle-existing'],
    categories: [{ kind: 'new_middle', tempId: 'reorg:reuse', label: '再利用分類', parentId: 'top-1' }]
  });

  assert.equal(proposal.operations.some((operation) => operation.type === 'deleteClass'), false);
  assert.ok(proposal.operations.some((operation) => operation.type === 'moveClass'
    && operation.destinationId === 'middle-existing'));
});

test('does not delete an old middle class or reparent its other descendants', () => {
  const classes = [
    { id: 't_1', type: 'top', label: '上位分類' },
    { id: 'm_1', type: 'middle', label: '旧分類' },
    { id: 'c_1', type: 'class', label: '移動対象' },
    { id: 'c_2', type: 'class', label: '同じ選択範囲の配下' }
  ];
  const relations = [
    { child: 'm_1', parent: 't_1', relation: 'subClassOf' },
    { child: 'c_1', parent: 'm_1', relation: 'subClassOf' },
    { child: 'c_2', parent: 'm_1', relation: 'subClassOf' }
  ];
  const editor = { getState: () => ({ classes, relations }), applyOperations: loadProductionApplyOperations() };
  const fingerprint = JSON.stringify({ classes, relations });
  const [moveProposal] = createCombinedReorganizationPreviews([
    { ...item('scope-aware-delete', [move('c_1', 't_1')], ['c_1']), baseFingerprint: fingerprint,
      availableIds: ['t_1', 'm_1', 'c_1', 'c_2'] }
  ], [], editor, 'scope-aware-delete', {
    additions: [], cleanupEditableIds: ['c_1', 'c_2'], excludedOldMiddleIds: ['m_1'], categories: []
  });

  assert.equal(moveProposal.operations.some((operation) => operation.type === 'deleteClass'), false);
  const candidate = editor.applyOperations(moveProposal.operations, fingerprint,
    moveProposal.editableIds, moveProposal.availableIds, moveProposal.operationPolicy);
  assert.equal(candidate.classes.some((item) => item.id === 'm_1'), true);
  assert.equal(candidate.relations.find((relation) => relation.child === 'c_1')?.parent, 't_1');
  assert.equal(candidate.relations.find((relation) => relation.child === 'c_2')?.parent, 'm_1');
});

test('does not replace a same-name middle class under a different parent', () => {
  const existing = { id: 'middle-existing', type: 'middle', label: '既存分類' };
  const editor = createEditor([
    { id: 'top-1', type: 'top', label: '上位分類' }, { id: 'top-2', type: 'top', label: '別の上位分類' },
    existing, { id: 'class-a', type: 'class', label: '対象' }
  ], [{ child: existing.id, parent: 'top-2' }, { child: 'class-a', parent: 'top-1' }]);
  assert.throws(() => createCombinedReorganizationPreviews([item('replace-other-parent', [
    add('reorg:new', '既存分類', 'top-1'), move('class-a', 'reorg:new')
  ], ['class-a'])], [], editor, 'work-replace-other-parent', {
    additions: [{ temporaryId: 'reorg:new', classType: 'middle', label: '既存分類', parentId: 'top-1' }],
    categories: [{ kind: 'new_middle', tempId: 'reorg:new', label: '既存分類', parentId: 'top-1' }]
  }), /別の親の同名クラスとの衝突/u);
});

test('applies an explicitly selected existing middle class parent move with the combined proposal', () => {
  const editor = createEditor([
    { id: 'top-1', type: 'top', label: '上位分類' }, { id: 'top-2', type: 'top', label: '別の上位分類' },
    { id: 'middle-existing', type: 'middle', label: '既存分類' },
    { id: 'class-a', type: 'class', label: '対象' }
  ], [{ child: 'middle-existing', parent: 'top-2' }, { child: 'class-a', parent: 'middle-existing' }]);
  editor.applyOperations = loadProductionApplyOperations();
  const state = editor.getState();
  const source = item('move-child', [move('class-a', 'middle-existing')], ['class-a']);
  source.baseFingerprint = JSON.stringify({ classes: state.classes, relations: state.relations });
  source.availableIds = state.classes.map((entry) => entry.id);
  source.operationPolicy = { allowedTypes: ['moveClass'], moveSourceTypes: ['class'], allowDelete: false };
  const proposals = createCombinedReorganizationPreviews([source], [], editor, 'work-existing-parent-move', {
    additions: [],
    moves: [{ type: 'moveClass', classId: 'middle-existing', destinationId: 'top-1' }],
    categories: [{ kind: 'existing_middle', classId: 'middle-existing', parentId: 'top-1', currentParentId: 'top-2' }],
    targetIds: ['class-a']
  });
  const combined = proposals[0];
  const members = proposals.filter((proposal) => proposal.choiceBundleRootId === combined.proposal.id);
  const operations = [...(combined.proposal.operations || []), ...members.flatMap((proposal) => proposal.proposal.operations || [])];
  assert.ok(operations.some((operation) => operation.type === 'moveClass'
    && operation.classId === 'middle-existing' && operation.destinationId === 'top-1'));
  assert.deepEqual(new Set(combined.operationPolicy.moveSourceTypes), new Set(['class', 'middle']));
  const candidate = editor.applyOperations(operations, JSON.stringify({ classes: state.classes, relations: state.relations }),
    combined.editableIds, combined.availableIds, combined.operationPolicy);
  assert.equal(candidate.relations.find((relation) => relation.child === 'middle-existing')?.parent, 'top-1');
});

test('reports the target and fixed structure destination when a page move conflicts with the structure plan', () => {
  const editor = createEditor([
    { id: 'top-1', type: 'top', label: '構造案の親' }, { id: 'top-2', type: 'top', label: 'ページ判定の親' },
    { id: 'class-a', type: 'class', label: '対象クラス' }
  ], []);
  assert.throws(() => createCombinedReorganizationPreviews([
    item('conflicting-move', [move('class-a', 'top-2')], ['class-a'])
  ], [], editor, 'work-conflicting-move', {
    additions: [],
    moves: [move('class-a', 'top-1')],
    categories: []
  }), (error) => {
    assert.match(error.message, /同じクラスに複数の移動先/u);
    assert.equal(error.diagnosticContext?.failureKind, 'conflicting_move_destinations');
    assert.equal(error.diagnosticContext?.classId, 'class-a');
    assert.equal(error.diagnosticContext?.fixedStructureDestinationId, 'top-1');
    assert.deepEqual(error.repairContext?.editableIds, ['class-a']);
    return true;
  });
});

test('rejects conflicting destinations inside the fixed structure plan instead of overwriting one', () => {
  const editor = createEditor([
    { id: 'top-1', type: 'top', label: '構造案の親' }, { id: 'top-2', type: 'top', label: '整理移動先' },
    { id: 'middle-a', type: 'middle', label: '対象中間クラス' }
  ], [{ child: 'middle-a', parent: 'top-1' }]);
  assert.throws(() => createCombinedReorganizationPreviews([], [], editor, 'conflicting-fixed-moves', {
    additions: [],
    moves: [move('middle-a', 'top-1')],
    cleanupMoves: [move('middle-a', 'top-2')],
    categories: []
  }), /構造案内でクラス「middle-a」に複数の移動先/u);
});

test('uses the ancestor cleanup move for selected unchanged or held targets', () => {
  const editor = createEditor([
    { id: 'top-1', type: 'top', label: '現在の上位' }, { id: 'top-2', type: 'top', label: '構造案の上位' },
    { id: 'middle-a', type: 'middle', label: '対象中間クラス' }
  ], [{ child: 'middle-a', parent: 'top-1' }]);
  const [proposal] = createCombinedReorganizationPreviews([], [], editor, 'target-cleanup-owner', {
    additions: [], targetIds: ['middle-a'],
    moves: [move('middle-a', 'top-2')], cleanupMoves: [move('middle-a', 'top-1')], categories: []
  });
  assert.deepEqual(proposal.operations, [move('middle-a', 'top-1')]);
});

test('resolves fixed structure-plan temporary parent IDs to the same canonical IDs used by paged proposals', () => {
  const editor = createEditor();
  const canonical = (label, parentId) => {
    let hash = 2166136261;
    const value = JSON.stringify(['middle', label.normalize('NFKC').trim().toLocaleLowerCase(), parentId]);
    for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
    return `reorg:${(hash >>> 0).toString(16)}`;
  };
  const parentId = canonical('親分類', 'top-1');
  const childId = canonical('子分類', parentId);
  const grouped = createCombinedReorganizationPreviews([item('nested-fixed-plan', [
    add(parentId, '親分類', 'top-1', '親の基準'),
    move('class-a', parentId),
    add(childId, '子分類', parentId, '子の基準'),
    move('class-b', childId)
  ], ['class-a', 'class-b'])], [], editor, 'work-fixed-plan', {
    additions: [
      { temporaryId: 'N1', classType: 'middle', label: '親分類', parentId: 'top-1', description: '親の基準' },
      { temporaryId: 'N2', classType: 'middle', label: '子分類', parentId: 'N1', description: '子の基準' }
    ],
    categories: [
      { kind: 'new_middle', tempId: 'N1', label: '親分類', parentId: 'top-1', criteria: '親の基準' },
      { kind: 'new_middle', tempId: 'N2', label: '子分類', parentId: 'N1', criteria: '子の基準' }
    ]
  });

  const parent = grouped.find((proposal) => proposal.operations.some((operation) => operation.temporaryId === parentId));
  const child = grouped.find((proposal) => proposal.operations.some((operation) => operation.temporaryId === childId));
  assert.ok(parent);
  assert.ok(child);
  assert.equal(child.operations.find((operation) => operation.type === 'addClass').parentId, parentId);
  assert.equal(child.choiceBundleRootId, undefined);
  assert.equal(child.structureDependencyId, parent.proposal.id);
});

test('allows only fixed-plan class additions during combined validation when page policy allows moves only', () => {
  const editor = createEditor();
  let hash = 2166136261;
  const signature = JSON.stringify(['middle', '承認済み分類', 'top-1']);
  for (let index = 0; index < signature.length; index += 1) hash = Math.imul(hash ^ signature.charCodeAt(index), 16777619);
  const canonicalId = `reorg:${(hash >>> 0).toString(16)}`;
  const proposal = item('fixed-addition', [
    add(canonicalId, '承認済み分類', 'top-1', '承認済み基準'),
    move('class-a', canonicalId)
  ], ['class-a']);
  proposal.operationPolicy = { allowedTypes: ['moveClass'], moveSourceTypes: ['class'], allowDelete: false };
  createCombinedReorganizationPreviews([proposal], [], editor, 'work-approved-addition', {
    additions: [{ temporaryId: canonicalId, classType: 'middle', label: '承認済み分類', parentId: 'top-1' }],
    categories: [{ kind: 'new_middle', tempId: canonicalId, label: '承認済み分類', parentId: 'top-1', criteria: '承認済み基準' }]
  });

  assert.deepEqual(editor.applied[0][0].map((operation) => operation.type), ['addClass', 'moveClass']);
  assert.deepEqual(editor.applied[0][4].allowedTypes, ['moveClass', 'addClass']);
  assert.deepEqual(editor.applied[0][4].addClassTypes, ['middle']);
  assert.equal(editor.applied[0][4].allowDelete, false);
});

test('validates the combined approved addition and move with the production applyOperations policy', () => {
  const classes = [
    { id: 't_1', type: 'top', label: '上位分類' },
    { id: 'c_1', type: 'class', label: '対象分類' }
  ];
  const relations = [{ child: 'c_1', parent: 't_1', relation: 'subClassOf' }];
  const editor = {
    getState: () => ({ classes, relations }),
    applyOperations: loadProductionApplyOperations()
  };
  const baseFingerprint = JSON.stringify({ classes, relations });
  const temporaryId = 'reorg:approved-middle';
  const proposal = {
    ...item('real-policy', [
      add(temporaryId, '承認済み分類', 't_1', '分類基準'),
      move('c_1', temporaryId)
    ], ['c_1']),
    availableIds: ['t_1', 'c_1'],
    baseFingerprint,
    operationPolicy: { allowedTypes: ['moveClass'], moveSourceTypes: ['class'], allowDelete: false }
  };

  const [combined] = createCombinedReorganizationPreviews([proposal], [], editor, 'work-real-policy', {
    additions: [{ temporaryId, classType: 'middle', label: '承認済み分類', parentId: 't_1', description: '分類基準' }],
    categories: [{ kind: 'new_middle', tempId: temporaryId, label: '承認済み分類', parentId: 't_1', criteria: '分類基準' }]
  });

  assert.equal(combined.operations.length, 2);
  assert.equal(combined.operations.some((operation) => operation.type === 'addClass'), true);
  assert.equal(combined.operations.some((operation) => operation.type === 'moveClass'), true);
});

test('groups each new middle class separately, including classes without moved descendants', () => {
  const editor = createEditor();
  const operations = [
    add('reorg:new-parent', '新設親', 'top-1', '親の基準'),
    add('reorg:child', '直下分類', 'reorg:new-parent', '子の基準'),
    add('reorg:unused', '未使用分類', 'top-1', '未使用の基準')
  ];
  const all = createCombinedReorganizationPreviews([item('nested', operations, ['class-a'])], [], editor, 'work-2', {
    categories: [
      { kind: 'new_middle', tempId: 'reorg:new-parent', label: '新設親', parentId: 'top-1', criteria: '親の基準' },
      { kind: 'new_middle', tempId: 'reorg:child', label: '直下分類', parentId: 'reorg:new-parent', criteria: '子の基準' },
      { kind: 'new_middle', tempId: 'reorg:unused', label: '未使用分類', parentId: 'top-1', criteria: '未使用の基準' }
    ]
  });
  assert.equal(all.length, 3);
  const parent = all.find((proposal) => proposal.operations.some((operation) => operation.temporaryId === 'reorg:new-parent'));
  const child = all.find((proposal) => proposal.operations.some((operation) => operation.temporaryId === 'reorg:child'));
  const unused = all.find((proposal) => proposal.operations.some((operation) => operation.temporaryId === 'reorg:unused'));
  assert.deepEqual(parent.operations.map((operation) => operation.temporaryId), ['reorg:new-parent']);
  assert.deepEqual(child.operations.map((operation) => operation.temporaryId), ['reorg:child']);
  assert.equal(child.choiceBundleRootId, undefined);
  assert.equal(child.structureDependencyId, parent.proposal.id);
  assert.deepEqual(unused.operations.map((operation) => operation.temporaryId), ['reorg:unused']);
  assert.equal(parent.proposal.reason, '親の基準');
});

test('creates all approved additions from the structure plan even when no move proposal exists', () => {
  const editor = createEditor();
  const grouped = createCombinedReorganizationPreviews([], [], editor, 'work-empty-moves', {
    sourceFingerprint: 'fingerprint-1', targetIds: [],
    additions: [
      { temporaryId: 'reorg:unused-a', classType: 'middle', label: '分類A', parentId: 'top-1', description: '分類Aの基準' },
      { temporaryId: 'reorg:unused-b', classType: 'middle', label: '分類B', parentId: 'top-1', description: '分類Bの基準' }
    ],
    categories: [
      { kind: 'new_middle', tempId: 'reorg:unused-a', label: '分類A', parentId: 'top-1', criteria: '分類Aの基準' },
      { kind: 'new_middle', tempId: 'reorg:unused-b', label: '分類B', parentId: 'top-1', criteria: '分類Bの基準' }
    ]
  });
  assert.equal(grouped.length, 2);
  assert.deepEqual(grouped.map((proposal) => proposal.operations[0].temporaryId), ['reorg:unused-a', 'reorg:unused-b']);
  assert.deepEqual(grouped.map((proposal) => proposal.proposal.reason), ['分類Aの基準', '分類Bの基準']);
});

test('splits over-100 operations at subclass branches before subdividing within a branch', () => {
  const classes = [
    { id: 'top-1', type: 'top', label: '上位分類' },
    { id: 'middle-old', type: 'middle', label: '旧中間' },
    ...Array.from({ length: 140 }, (_, index) => ({
      id: `class-${index}`, type: 'class', label: `対象${index}`, parentId: 'middle-old'
    }))
  ];
  const relations = [
    { child: 'middle-old', parent: 'top-1' },
    ...classes.filter((item) => item.type === 'class').map((item) => ({ child: item.id, parent: 'middle-old' }))
  ];
  const editor = createEditor(classes, relations);
  const categoryA = 'reorg:subclass-a';
  const categoryB = 'reorg:subclass-b';
  const operations = [
    add('reorg:parent', '親分類', 'top-1'),
    add(categoryA, 'サブクラスA', 'reorg:parent'),
    add(categoryB, 'サブクラスB', 'reorg:parent'),
    ...Array.from({ length: 70 }, (_, index) => move(`class-${index}`, categoryA)),
    ...Array.from({ length: 70 }, (_, index) => move(`class-${index + 70}`, categoryB))
  ];
  const results = createCombinedReorganizationPreviews([
    item('branch-split', operations, classes.filter((item) => item.type === 'class').map((item) => item.id))
  ], [], editor, 'branch-split', {
    additions: [
      { temporaryId: 'reorg:parent', classType: 'middle', label: '親分類', parentId: 'top-1' },
      { temporaryId: categoryA, classType: 'middle', label: 'サブクラスA', parentId: 'reorg:parent' },
      { temporaryId: categoryB, classType: 'middle', label: 'サブクラスB', parentId: 'reorg:parent' }
    ],
    categories: [
      { kind: 'new_middle', tempId: 'reorg:parent', label: '親分類', parentId: 'top-1' },
      { kind: 'new_middle', tempId: categoryA, label: 'サブクラスA', parentId: 'reorg:parent' },
      { kind: 'new_middle', tempId: categoryB, label: 'サブクラスB', parentId: 'reorg:parent' }
    ]
  });

  assert.equal(results.length, 2);
  assert.ok(results.every((proposal) => proposal.operations.length <= 100));
  assert.equal(results[0].operations.some((operation) => operation.temporaryId === 'reorg:parent'), true);
  assert.equal(results[0].operations.some((operation) => operation.destinationId === categoryA), true);
  assert.equal(results[0].operations.some((operation) => operation.destinationId === categoryB), false);
  assert.equal(results[1].operations.every((operation) => operation.type === 'addClass'
    ? operation.temporaryId === categoryB
    : operation.destinationId === categoryB), true);
  assert.equal(results[1].structureDependencyId, results[0].proposal.id);
});

test('subdivides one subclass again when that subclass alone exceeds 100 operations', () => {
  const classes = [
    { id: 'top-1', type: 'top', label: '上位分類' },
    { id: 'middle-old', type: 'middle', label: '旧中間' },
    ...Array.from({ length: 120 }, (_, index) => ({
      id: `class-${index}`, type: 'class', label: `対象${index}`, parentId: 'middle-old'
    }))
  ];
  const relations = [
    { child: 'middle-old', parent: 'top-1' },
    ...classes.filter((item) => item.type === 'class').map((item) => ({ child: item.id, parent: 'middle-old' }))
  ];
  const editor = createEditor(classes, relations);
  const destinationId = 'reorg:subclass';
  const operations = [
    add('reorg:parent', '親分類', 'top-1'),
    add(destinationId, 'サブクラス', 'reorg:parent'),
    ...Array.from({ length: 120 }, (_, index) => move(`class-${index}`, destinationId))
  ];
  const results = createCombinedReorganizationPreviews([
    item('leaf-split', operations, classes.filter((item) => item.type === 'class').map((item) => item.id))
  ], [], editor, 'leaf-split', {
    additions: [
      { temporaryId: 'reorg:parent', classType: 'middle', label: '親分類', parentId: 'top-1' },
      { temporaryId: destinationId, classType: 'middle', label: 'サブクラス', parentId: 'reorg:parent' }
    ],
    categories: [
      { kind: 'new_middle', tempId: 'reorg:parent', label: '親分類', parentId: 'top-1' },
      { kind: 'new_middle', tempId: destinationId, label: 'サブクラス', parentId: 'reorg:parent' }
    ]
  });

  assert.equal(results.length, 2);
  assert.ok(results.every((proposal) => proposal.operations.length <= 100));
  assert.equal(results[0].operations.some((operation) => operation.temporaryId === 'reorg:parent'), true);
  assert.equal(results[0].operations.some((operation) => operation.temporaryId === destinationId), true);
  assert.equal(results[1].operations.some((operation) => operation.type === 'addClass'), false);
  assert.equal(results[1].structureDependencyId, results[0].proposal.id);
});

test('splits more than 100 moves to one existing middle class and chains the chunks', () => {
  const classes = [{ id: 'top-1', type: 'top', label: '上位分類' }, { id: 'middle-1', type: 'middle', label: '既存分類' }];
  const editor = createEditor(classes, [{ child: 'middle-1', parent: 'top-1' }]);
  const operations = Array.from({ length: 150 }, (_, index) => move(`class-${index}`, 'middle-1'));
  const [first, second] = createCombinedReorganizationPreviews([item('many', operations,
    Array.from({ length: 150 }, (_, index) => `class-${index}`))], [], editor, 'work-large');
  assert.equal(first.operations.length, 75);
  assert.equal(second.operations.length, 75);
  assert.equal(first.operations.every((operation) => operation.type === 'moveClass'), true);
  assert.equal(second.choiceBundleRootId, undefined);
  assert.equal(second.structureDependencyId, first.proposal.id);
  assert.equal(second.status, 'pending');
});

test('balances movement chunks while counting the new middle class operation', () => {
  const editor = createEditor();
  const operations = [add('reorg:destination-101', '新設分類', 'top-1'),
    ...Array.from({ length: 101 }, (_, index) => move(`class-${index}`, 'reorg:destination-101'))];
  const results = createCombinedReorganizationPreviews([item('many-new-101', operations,
    Array.from({ length: 101 }, (_, index) => `class-${index}`))], [], editor, 'work-many-new-101');
  assert.equal(results.length, 2);
  assert.equal(results[0].operations.length, 51);
  assert.equal(results[0].operations.filter((operation) => operation.type === 'moveClass').length, 50);
  assert.equal(results[1].operations.length, 51);
  assert.equal(results[1].operations.every((operation) => operation.type === 'moveClass'), true);
  assert.equal(results[1].choiceBundleRootId, undefined);
  assert.equal(results[1].structureDependencyId, results[0].proposal.id);
});

test('keeps additions in the first chunk and bundles later move chunks under it', () => {
  const editor = createEditor();
  const operations = [add('reorg:destination', '新設分類', 'top-1'),
    ...Array.from({ length: 150 }, (_, index) => move(`class-${index}`, 'reorg:destination'))];
  const results = createCombinedReorganizationPreviews([item('many-new', operations,
    Array.from({ length: 150 }, (_, index) => `class-${index}`))], [], editor, 'work-many-new');
  assert.equal(results.length, 2);
  assert.equal(results[0].operations.length, 76);
  assert.equal(results[1].operations.length, 75);
  assert.equal(results[0].operations.filter((operation) => operation.type === 'addClass').length, 1);
  assert.equal(results[1].operations.some((operation) => operation.type === 'addClass'), false);
  assert.equal(results[1].choiceBundleRootId, undefined);
  assert.equal(results[1].structureDependencyId, results[0].proposal.id);
});

test('deeply nested structure proposals remain separated with parent dependencies', () => {
  const editor = createEditor();
  const fillerMoves = Array.from({ length: 96 }, (_, index) => move(`class-extra-${index}`, 'reorg:grandchild'));
  const results = createCombinedReorganizationPreviews([item('nested-large', [
    add('reorg:parent', '親分類', 'top-1'),
    add('reorg:child', '子分類', 'reorg:parent'),
    move('class-a', 'reorg:child'),
    add('reorg:grandchild', '孫分類', 'reorg:child'),
    move('class-b', 'reorg:grandchild'),
    ...fillerMoves
  ], ['class-a', 'class-b', ...fillerMoves.map((operation) => operation.classId)])], [], editor, 'work-nested');
  assert.equal(results.length, 3);
  const root = results[0];
  const child = results[1];
  const grandchild = results[2];
  assert.equal(root.operations.some((operation) => operation.temporaryId === 'reorg:parent'), true);
  assert.equal(root.operations.some((operation) => operation.temporaryId === 'reorg:child'), false);
  assert.equal(child.operations.some((operation) => operation.temporaryId === 'reorg:child'), true);
  assert.equal(child.operations.some((operation) => operation.classId === 'class-a'), true);
  assert.equal(grandchild.operations.some((operation) => operation.temporaryId === 'reorg:grandchild'), true);
  assert.equal(grandchild.operations.some((operation) => operation.classId === 'class-b'), true);
  assert.equal(root.choiceBundleMemberIds, undefined);
  assert.equal(child.choiceBundleRootId, undefined);
  assert.equal(grandchild.choiceBundleRootId, undefined);
  assert.equal(child.structureDependencyId, root.proposal.id);
  assert.equal(grandchild.structureDependencyId, child.proposal.id);
});

test('preserves each alternative choice as one integrated addition-and-move proposal', () => {
  const editor = createEditor();
  const alternatives = [
    item('one-structure', [add('reorg:middle-a', '分類A', 'top-1')]),
    item('one-move', [move('class-a', 'reorg:middle-a')], ['class-a']),
    item('two-structure', [add('reorg:middle-b', '分類B', 'top-1')]),
    item('two-move', [move('class-a', 'reorg:middle-b')], ['class-a'])
  ];
  const grouped = createCombinedReorganizationPreviews(alternatives, [{ id: 'alt', proposalIds: [
    'one-structure', 'one-move', 'two-structure', 'two-move'
  ], choices: [
    { id: 'option-a', proposalIds: ['one-structure', 'one-move'] },
    { id: 'option-b', proposalIds: ['two-structure', 'two-move'] }
  ] }], editor, 'work');
  assert.equal(grouped.length, 2);
  assert.equal(grouped.alternativeGroups.length, 1);
  const choices = grouped.alternativeGroups[0].proposalIds.map((id) => grouped.find((proposal) => proposal.proposal.id === id));
  assert.equal(choices.every((proposal) => proposal.operations.some((operation) => operation.type === 'addClass')
    && proposal.operations.some((operation) => operation.type === 'moveClass')), true);
  assert.equal(choices.every((proposal) => proposal.status === 'pending' && !proposal.structureDependencyId), true);
  assert.equal(choices.every((proposal) => proposal.alternativeGroupId === grouped.alternativeGroups[0].id), true);
});

test('keeps every over-100-operation alternative card within the 100-operation cap', () => {
  const classes = [
    { id: 'top-1', type: 'top', label: '上位分類' },
    { id: 'middle-a', type: 'middle', label: '分類A' },
    { id: 'middle-b', type: 'middle', label: '分類B' }
  ];
  const editor = createEditor(classes, [{ child: 'middle-a', parent: 'top-1' }, { child: 'middle-b', parent: 'top-1' }]);
  const aMoves = Array.from({ length: 150 }, (_, index) => move(`a-${index}`, 'middle-a'));
  const bMoves = Array.from({ length: 150 }, (_, index) => move(`b-${index}`, 'middle-b'));
  const grouped = createCombinedReorganizationPreviews([
    item('option-a', aMoves, aMoves.map((operation) => operation.classId)),
    item('option-b', bMoves, bMoves.map((operation) => operation.classId))
  ], [{ id: 'alt-large', proposalIds: ['option-a', 'option-b'] }], editor, 'work-large');
  const roots = grouped.alternativeGroups[0].proposalIds.map((id) => grouped.find((proposal) => proposal.proposal.id === id));
  assert.equal(roots.length, 2);
  for (const root of roots) {
    assert.equal(root.proposal.operations.length, 75);
    assert.equal(root.choiceBundleMemberIds.length, 1);
    const member = grouped.find((proposal) => proposal.proposal.id === root.choiceBundleMemberIds[0]);
    assert.equal(member.proposal.operations.length, 75);
    assert.equal(member.choiceBundleRootId, root.proposal.id);
    assert.equal(member.status, 'pending', '分割カードは閲覧可能なまま残す');
    assert.equal(root.status, 'pending');
    assert.equal(root.structureDependencyId, null);
  }
});

test('throws an actionable error when combined validation rejects instead of returning a silent fallback signal', () => {
  const rejects = createEditor();
  rejects.applyOperations = () => { throw new Error('candidate rejected'); };
  assert.throws(() => createCombinedReorganizationPreview(
    [item('one', [move('class-a', 'middle-a')], ['class-a'])], [], rejects, 'work'
  ), { code: 'REORGANIZATION_PROPOSAL_ASSEMBLY_FAILED', message: /事前検証に失敗/u });
});
