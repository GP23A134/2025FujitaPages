const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/adapters/editor/editor-context.js');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/^export function /gm, 'function ');
const { createEditorContext } = new Function(`${source}\nreturn { createEditorContext };`)();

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
