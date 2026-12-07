const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/proposals/proposal-batching.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/^export const /gm, 'const ')
  .replace(/^export (async )?function /gm, '$1function ');
const { splitTargetIds, mapBatchesConcurrent, groupValidatedMovesByParent } = new Function(`${source}\nreturn { splitTargetIds, mapBatchesConcurrent, groupValidatedMovesByParent };`)();

test('splits a large selection into stable bounded units without losing or duplicating targets', () => {
  const ids = Array.from({ length: 205 }, (_, index) => `class-${index}`);
  const batches = splitTargetIds(ids);
  assert.deepEqual(batches.map((batch) => batch.length), [100, 100, 5]);
  assert.deepEqual(batches.flat(), ids);
});

test('runs no more than five batches concurrently and preserves result order', async () => {
  let active = 0;
  let peak = 0;
  const results = await mapBatchesConcurrent(['a', 'b', 'c', 'd', 'e'], async (value, index) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, (5 - index) * 2));
    active -= 1;
    return value.toUpperCase();
  }, 5);
  assert.equal(peak, 5);
  assert.deepEqual(results, ['A', 'B', 'C', 'D', 'E']);
});

test('combines validated moves by parent and splits a parent group at the operation limit', () => {
  const makeItem = (id, classId, destinationId) => ({
    proposal: { id, title: '移動案', operations: [] },
    operations: [{ type: 'moveClass', classId, destinationId }],
    editableIds: [classId], availableIds: [classId, destinationId],
    baseFingerprint: 'fp', operationPolicy: { allowedTypes: ['moveClass'] }
  });
  const items = Array.from({ length: 205 }, (_, index) => makeItem(`p-${index}`, `class-${index}`, 'middle-1'));
  const applied = [];
  const editor = {
    getState: () => ({ classes: [{ id: 'middle-1', label: '既存親' }] }),
    applyOperations: (operations, fingerprint, editableIds, availableIds, policy) => {
      applied.push({ operations, fingerprint, editableIds, availableIds, policy });
      return { operations };
    }
  };

  const grouped = groupValidatedMovesByParent(items, [], editor, 100);
  assert.deepEqual(grouped.map((item) => item.operations.length), [100, 100, 5]);
  assert.equal(grouped.reduce((count, item) => count + item.editableIds.length, 0), 205);
  assert.ok(grouped.every((item) => item.proposal.title.includes('既存親')));
  assert.deepEqual(applied.map((item) => item.operations.length), [100, 100, 5]);
});

test('does not combine alternative proposals or proposals with dependent non-move operations', () => {
  const move = {
    proposal: { id: 'move-choice', title: '候補', questions: [], operations: [] },
    operations: [{ type: 'moveClass', classId: 'class-1', destinationId: 'middle-1' }],
    editableIds: ['class-1'], availableIds: ['class-1', 'middle-1'], baseFingerprint: 'fp', operationPolicy: {}
  };
  const dependent = {
    ...move,
    proposal: { ...move.proposal, id: 'create-and-move' },
    operations: [{ type: 'addClass', temporaryId: 'new-1' }, { type: 'moveClass', classId: 'class-2', destinationId: 'new-1' }]
  };
  const editor = { getState: () => ({ classes: [] }), applyOperations: () => ({}) };
  const result = groupValidatedMovesByParent([move, dependent], [{ id: 'choice', proposalIds: ['move-choice', 'other-choice'] }], editor);
  assert.deepEqual(result.map((item) => item.proposal.id), ['move-choice', 'create-and-move']);
});
