const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/adapters/editor/editor-context.js');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/^export function /gm, 'function ');
const { createEditorContext } = new Function(`${source}\nreturn { createEditorContext };`)();
const restoreSource = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/work/reorganization-scope-restoration.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { restoreConfirmedReorganizationScope } = new Function(`${restoreSource}\nreturn { restoreConfirmedReorganizationScope };`)();

test('descendant targeting includes only allowed types below selected roots', () => {
  const classes = [
    { id: 'top-1', type: 'top', label: '対策' },
    { id: 'middle-1', type: 'middle', label: '防止' },
    { id: 'target-1', type: 'class', label: '予防' },
    { id: 'middle-sibling', type: 'middle', label: '対応' },
    { id: 'target-sibling', type: 'class', label: '避難' },
    { id: 'top-outside', type: 'top', label: '別分野' },
    { id: 'middle-outside', type: 'middle', label: '別分類' }
  ];
  const relations = [
    { parent: 'top-1', child: 'middle-1' },
    { parent: 'middle-1', child: 'target-1' },
    { parent: 'top-1', child: 'middle-sibling' },
    { parent: 'middle-sibling', child: 'target-sibling' },
    { parent: 'top-outside', child: 'middle-outside' }
  ];
  const editor = { getState: () => ({ classes, relations, counts: {} }), applyOperations() {} };
  const context = createEditorContext(editor, () => ({}));

  const ordinaryScope = context.createSnapshot({ message: '', selectedIds: ['top-1'], targetTypes: ['middle', 'class'] });
  const reorganizationScope = context.createSnapshot({
    message: '', selectedIds: ['top-1'], targetTypes: ['middle', 'class'], includeDescendantTargets: true
  });

  assert.deepEqual(ordinaryScope.editableIds, []);
  assert.deepEqual(reorganizationScope.scope.rootIds, ['top-1']);
  assert.deepEqual(reorganizationScope.editableIds, ['middle-1', 'middle-sibling', 'target-1', 'target-sibling']);
  assert.deepEqual(reorganizationScope.referenceClasses.map((item) => item.id), [
    'top-1', 'middle-1', 'target-1', 'middle-sibling', 'target-sibling'
  ]);
  assert.ok(!reorganizationScope.editableIds.includes('middle-outside'));
});

test('structure approval restores the saved descendant targets instead of the selected parent', () => {
  const classes = [
    { id: 'top-1', type: 'top', label: '災害' },
    { id: 'middle-1', type: 'middle', label: '現象' },
    { id: 'class-1', type: 'class', label: '豪雨' },
    { id: 'class-2', type: 'class', label: '暴風' },
    { id: 'middle-2', type: 'middle', label: '被害' },
    { id: 'class-3', type: 'class', label: '浸水' }
  ];
  const relations = [
    { parent: 'top-1', child: 'middle-1' },
    { parent: 'middle-1', child: 'class-1' },
    { parent: 'middle-1', child: 'class-2' },
    { parent: 'top-1', child: 'middle-2' },
    { parent: 'middle-2', child: 'class-3' }
  ];
  const editor = { getState: () => ({ classes, relations, counts: {} }), applyOperations() {} };
  const context = createEditorContext(editor, () => ({}));
  const original = context.createSnapshot({
    message: '', selectedIds: ['top-1'], targetTypes: ['class'], includeDescendantTargets: true
  });
  const result = restoreConfirmedReorganizationScope({
    editorContext: context,
    savedScope: { rootIds: ['top-1'], editableIds: ['class-1', 'class-2', 'class-3'], referenceIds: [], referenceHierarchy: false, stateSignature: original.scope.stateSignature },
    savedStructure: {
      targetIds: ['class-1', 'class-2', 'class-3'], targetTypes: ['class'],
      sourceFingerprint: 'legacy-fingerprint-truncated-by-storage', sourceStateSignature: original.scope.stateSignature
    },
    targetTypes: ['class'], referenceHierarchy: false
  });

  assert.equal(result.status, 'restored');
  assert.deepEqual([...result.scopeSnapshot.editableIds].sort(), ['class-1', 'class-2', 'class-3']);
  assert.equal(result.structureTargetsDiffer, false);
});

test('structure approval returns a scope choice instead of silently expanding a changed target set', () => {
  const classes = [
    { id: 'top-1', type: 'top', label: '災害' },
    { id: 'class-1', type: 'class', label: '豪雨' },
    { id: 'class-2', type: 'class', label: '暴風' }
  ];
  const relations = [{ parent: 'top-1', child: 'class-1' }, { parent: 'top-1', child: 'class-2' }];
  const editor = { getState: () => ({ classes, relations, counts: {} }), applyOperations() {} };
  const context = createEditorContext(editor, () => ({}));
  const current = context.createSnapshot({
    message: '', selectedIds: ['top-1'], targetTypes: ['class'], includeDescendantTargets: true
  });
  const result = restoreConfirmedReorganizationScope({
    editorContext: context,
    savedScope: { rootIds: ['top-1'], editableIds: ['class-1'], referenceIds: [], referenceHierarchy: false },
    savedStructure: { targetIds: ['class-1'], targetTypes: ['class'], sourceFingerprint: current.fingerprint },
    targetTypes: ['class'], referenceHierarchy: false
  });

  assert.equal(result.status, 'scope_mismatch');
  assert.equal(result.approvedTargetCount, 1);
  assert.equal(result.savedScopeTargetCount, 1);
  assert.equal(result.currentTargetCount, 2);
  assert.deepEqual([...result.scopeSnapshot.editableIds].sort(), ['class-1', 'class-2']);
});

test('legacy subclass-rebuild work with a changed leaf target set requires explicit replanning', () => {
  const classes = [
    { id: 'middle-1', type: 'middle', label: '旧分類' },
    { id: 'class-1', type: 'class', label: '対象A' },
    { id: 'class-2', type: 'class', label: '対象B' }
  ];
  const relations = [
    { parent: 'middle-1', child: 'class-1' },
    { parent: 'middle-1', child: 'class-2' }
  ];
  const editor = { getState: () => ({ classes, relations, counts: {} }), applyOperations() {} };
  const context = createEditorContext(editor, () => ({}));
  const current = context.createSnapshot({
    message: '', selectedIds: ['middle-1'], targetTypes: ['class'], includeDescendantTargets: true
  });
  const result = restoreConfirmedReorganizationScope({
    editorContext: context,
    savedScope: { rootIds: ['middle-1'], editableIds: ['middle-1'], referenceIds: [], referenceHierarchy: false },
    savedStructure: {
      targetIds: ['middle-1'], targetTypes: ['middle'],
      sourceFingerprint: current.fingerprint, sourceStateSignature: current.scope.stateSignature
    },
    targetTypes: ['middle'], referenceHierarchy: false, reorganizationStyle: 'rebuild_subclasses'
  });

  assert.equal(result.status, 'scope_mismatch');
  assert.equal(result.approvedTargetCount, 1);
  assert.equal(result.currentTargetCount, 2);
  assert.deepEqual([...result.scopeSnapshot.editableIds].sort(), ['class-1', 'class-2']);
});

test('does not restore subclass-rebuild work when the selected root has no leaf targets', () => {
  const classes = [{ id: 'middle-1', type: 'middle', label: '旧分類' }];
  const editor = { getState: () => ({ classes, relations: [], counts: {} }), applyOperations() {} };
  const context = createEditorContext(editor, () => ({}));
  const result = restoreConfirmedReorganizationScope({
    editorContext: context,
    savedScope: { rootIds: ['middle-1'], editableIds: ['middle-1'], referenceIds: [], referenceHierarchy: false },
    savedStructure: { targetIds: ['middle-1'], targetTypes: ['middle'] },
    targetTypes: ['middle'], referenceHierarchy: false, reorganizationStyle: 'rebuild_subclasses'
  });

  assert.deepEqual(result, { status: 'stale', reason: 'missing_descendant_targets' });
});

test('structure approval refuses restoration after the hierarchy fingerprint changes', () => {
  const classes = [{ id: 'top-1', type: 'top', label: '災害' }, { id: 'class-1', type: 'class', label: '豪雨' }];
  const relations = [{ parent: 'top-1', child: 'class-1' }];
  const editor = { getState: () => ({ classes, relations, counts: {} }), applyOperations() {} };
  const context = createEditorContext(editor, () => ({}));
  classes.push({ id: 'class-2', type: 'class', label: '暴風' });
  relations.push({ parent: 'top-1', child: 'class-2' });
  const result = restoreConfirmedReorganizationScope({
    editorContext: context,
    savedScope: { rootIds: ['top-1'], referenceIds: [], referenceHierarchy: false },
    savedStructure: { targetIds: ['class-1'], targetTypes: ['class'], sourceFingerprint: 'old-fingerprint' },
    targetTypes: ['class'], referenceHierarchy: false
  });

  assert.deepEqual(result, { status: 'stale', reason: 'fingerprint_changed' });
});

test('pending structure approval is wired through the saved-scope restoration helper', () => {
  const entry = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/entry.js'), 'utf8');
  assert.match(entry, /restoreConfirmedReorganizationScope\(\{\s*editorContext, savedScope, savedStructure/u);
  assert.match(entry, /reorganizationStyle: work\.reorganizationStyle/u);
  assert.match(entry, /restored\.status === 'scope_mismatch'/u);
  assert.match(entry, /id: 'reorganization-scope-mismatch'/u);
  assert.match(entry, /現在の対象範囲で構造案を作り直す/u);
  assert.match(entry, /isScopeMismatchReplan/u);
  assert.match(entry, /revisionCount >= 2/u);
  assert.match(entry, /previousTargetCount: savedStructure\?\.targetIds\?\.length/u);
  const page = fs.readFileSync(path.join(__dirname, '../edit.html'), 'utf8');
  assert.match(page, /entry\.js\?v=[^'"\s]+/u);
  const capabilities = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/app/ai-capabilities.js'), 'utf8');
  assert.match(capabilities, /ユーザーが確認・承認した全体再編構造案/u);
  assert.match(capabilities, /scopeRestorationNotice\.previousTargetCount/u);
});
