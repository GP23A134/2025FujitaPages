const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/proposals/combined-reorganization-preview.js'), 'utf8')
  .replace(/export function /g, 'function ');
const { createCombinedReorganizationPreview } = new Function(`${source}\nreturn { createCombinedReorganizationPreview };`)();

const add = (temporaryId, label, parentId) => ({ type: 'addClass', classType: 'middle', temporaryId, label, parentId });
const move = (classId, destinationId) => ({ type: 'moveClass', classId, destinationId });
const item = (id, operations, editableIds) => ({
  proposal: { id, title: id, summary: id, reason: `理由${id}`, uncertainties: [] },
  operations, editableIds, availableIds: ['top-1'], operationPolicy: { allowMove: true },
  baseFingerprint: 'fingerprint-1', baseDataHash: 'hash-1', status: 'pending'
});

test('combines additions and moves into one preview item and orders nested additions before moves', () => {
  const applied = [];
  const editor = {
    getState: () => ({ classes: [{ id: 'top-1', type: 'top', label: '上位分類' }], relations: [] }),
    applyOperations: (...args) => { applied.push(args); return { candidate: true }; }
  };
  const proposals = [
    item('category-a', [add('reorg:parent', '親分類', 'top-1'), add('reorg:a', '分類A', 'reorg:parent'), move('class-a', 'reorg:a')], ['class-a']),
    item('category-b', [add('reorg:parent', '親分類', 'top-1'), add('reorg:b', '分類B', 'reorg:parent'), move('class-b', 'reorg:b')], ['class-b'])
  ];

  const combined = createCombinedReorganizationPreview(proposals, [], editor, 'work-1');
  assert.ok(combined);
  assert.equal(combined.stage, 'combined');
  assert.equal(combined.proposal.id, 'hierarchy_reorganization_work-1');
  assert.deepEqual(combined.operations.map((operation) => operation.temporaryId || operation.classId), [
    'reorg:parent', 'reorg:a', 'reorg:b', 'class-a', 'class-b'
  ]);
  assert.deepEqual(combined.editableIds, ['class-a', 'class-b']);
  assert.equal(applied.length, 1, '候補全体を一度のプレビュー検証に渡す');
  assert.equal(combined.candidate, undefined,
    'preview results retain operations but do not keep a second full candidate graph in memory');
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
