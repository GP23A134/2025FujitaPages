const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/proposals/combined-reorganization-preview.js'), 'utf8')
  .replace(/export function /g, 'function ');
const { createCombinedReorganizationPreview, createCombinedReorganizationPreviews } = new Function(`${source}\nreturn { createCombinedReorganizationPreview, createCombinedReorganizationPreviews };`)();

const add = (temporaryId, label, parentId) => ({ type: 'addClass', classType: 'middle', temporaryId, label, parentId });
const move = (classId, destinationId) => ({ type: 'moveClass', classId, destinationId });
const item = (id, operations, editableIds) => ({
  proposal: { id, title: id, summary: id, reason: `理由${id}`, uncertainties: [] },
  operations, editableIds, availableIds: ['top-1'], operationPolicy: { allowMove: true },
  baseFingerprint: 'fingerprint-1', baseDataHash: 'hash-1', status: 'pending'
});

test('groups by destination and makes child destinations depend on the parent addition', () => {
  const applied = [];
  const editor = {
    getState: () => ({ classes: [{ id: 'top-1', type: 'top', label: '上位分類' }], relations: [] }),
    applyOperations: (...args) => { applied.push(args); return { candidate: true }; }
  };
  const proposals = [
    item('category-a', [add('reorg:parent', '親分類', 'top-1'), add('reorg:a', '分類A', 'reorg:parent'), move('class-a', 'reorg:a')], ['class-a']),
    item('category-b', [add('reorg:parent', '親分類', 'top-1'), add('reorg:b', '分類B', 'reorg:parent'), move('class-b', 'reorg:b')], ['class-b'])
  ];

  const combined = createCombinedReorganizationPreviews(proposals, [], editor, 'work-1');
  assert.equal(combined.length, 3);
  const [parent, categoryA, categoryB] = combined;
  assert.deepEqual(parent.operations.map((operation) => operation.temporaryId || operation.classId), ['reorg:parent']);
  assert.equal(parent.operations[0].temporaryId, 'reorg:parent');
  assert.deepEqual(categoryA.operations.map((operation) => operation.temporaryId || operation.classId), ['reorg:a', 'class-a']);
  assert.deepEqual(categoryB.operations.map((operation) => operation.temporaryId || operation.classId), ['reorg:b', 'class-b']);
  assert.equal(categoryA.structureDependencyId, parent.proposal.id);
  assert.equal(categoryB.structureDependencyId, parent.proposal.id);
  assert.equal(categoryA.status, 'waiting_structure');
  assert.equal(categoryB.status, 'waiting_structure');
  assert.equal(applied.length, 1, '依存のない親追加だけを先に検証する');
  assert.equal(parent.candidate, null,
    'preview results retain operations but do not keep a second full candidate graph in memory');
});

test('splits more than 100 moves to a new destination and adds the class only in the first proposal', () => {
  const operations = [add('reorg:new-destination', '新分類', 'top-1'),
    ...Array.from({ length: 150 }, (_, index) => move(`class-${index}`, 'reorg:new-destination'))];
  const editor = {
    getState: () => ({ classes: [{ id: 'top-1', type: 'top', label: '上位分類' }], relations: [] }),
    applyOperations: () => ({})
  };
  const [first, second] = createCombinedReorganizationPreviews([item('many', operations,
    Array.from({ length: 150 }, (_, index) => `class-${index}`))], [], editor, 'work-large');
  assert.equal(first.operations.length, 100);
  assert.equal(first.operations.filter((operation) => operation.type === 'addClass').length, 1);
  assert.equal(second.operations.length, 51);
  assert.equal(second.operations.some((operation) => operation.type === 'addClass'), false);
  assert.equal(second.structureDependencyId, first.proposal.id);
  assert.equal(second.status, 'waiting_structure');
});

test('child destination depends on the first chunk that creates its oversized parent', () => {
  const operations = [add('reorg:parent', '親分類', 'top-1'), add('reorg:child', '子分類', 'reorg:parent'),
    ...Array.from({ length: 150 }, (_, index) => move(`parent-class-${index}`, 'reorg:parent')),
    move('child-class', 'reorg:child')];
  const editor = {
    getState: () => ({ classes: [{ id: 'top-1', type: 'top', label: '上位分類' }], relations: [] }),
    applyOperations: () => ({})
  };
  const results = createCombinedReorganizationPreviews([item('nested-large', operations,
    [...Array.from({ length: 150 }, (_, index) => `parent-class-${index}`), 'child-class'])], [], editor, 'work-nested');
  const parentFirst = results.find((proposal) => proposal.operations.some((operation) => operation.temporaryId === 'reorg:parent'));
  const parentSecond = results.find((proposal) => proposal.operations.some((operation) => operation.classId === 'parent-class-99'));
  const child = results.find((proposal) => proposal.operations.some((operation) => operation.temporaryId === 'reorg:child'));
  assert.ok(parentFirst && parentSecond && child);
  assert.equal(parentFirst.operations.length, 100);
  assert.equal(parentSecond.structureDependencyId, parentFirst.proposal.id);
  assert.equal(child.structureDependencyId, parentFirst.proposal.id,
    'child waits specifically for the parent proposal that contains addClass');
});

test('resolves a dependent child proposal parent temporary ID to the applied real ID', () => {
  const previewSource = fs.readFileSync(path.join(__dirname,
    '../web/js/editor/chat-next/ui/proposal-review/proposal-preview.js'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export function /gm, 'function ')
    .replace(/^export const /gm, 'const ');
  const { resolveTemporaryClassReferences } = new Function(`${previewSource}\nreturn { resolveTemporaryClassReferences };`)();
  const result = resolveTemporaryClassReferences(
    [{ type: 'addClass', temporaryId: 'reorg:parent', classType: 'middle', label: '親分類', parentId: 'top-1' }],
    [{ id: 'real-parent-42', type: 'middle', label: '親分類' }],
    [add('reorg:child', '子分類', 'reorg:parent'), move('class-a', 'reorg:child')]
  );
  assert.equal(result.unresolved, false);
  assert.equal(result.temporaryToReal.get('reorg:parent'), 'real-parent-42');
  assert.deepEqual(result.operations.map((operation) => operation.parentId || operation.destinationId),
    ['real-parent-42', 'reorg:child']);
});

test('keeps alternate or conflicting destinations out of the combined preview', () => {
  const editor = { getState: () => ({ classes: [], relations: [] }), applyOperations: () => ({}) };
  const items = [item('one', [move('class-a', 'middle-a')], ['class-a']), item('two', [move('class-a', 'middle-b')], ['class-a'])];
  assert.equal(createCombinedReorganizationPreview(items, [{ id: 'alt', proposalIds: ['one', 'two'] }], editor, 'work'), null);
  assert.equal(createCombinedReorganizationPreview(items, [], editor, 'work'), null);
});

test('falls back when the editor rejects the combined candidate', () => {
  const items = [item('one', [add('reorg:a', '分類', 'top-1'), move('class-a', 'reorg:a')], ['class-a'])];
  const editor = {
    getState: () => ({ classes: [{ id: 'top-1', type: 'top', label: '上位分類' }], relations: [] }),
    applyOperations: () => { throw new Error('combined candidate rejected'); }
  };
  assert.equal(createCombinedReorganizationPreview(items, [], editor, 'work'), null);
});
