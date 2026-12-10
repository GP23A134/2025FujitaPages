const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/proposals/reorganization-structure-summary.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { reorganizationStructureSummary } = new Function(`${source}\nreturn { reorganizationStructureSummary };`)();

test('structure generation summarizes only selected targets without exposing other classes', () => {
  const snapshot = { context: { referenceHierarchy: true, classes: [
    { id: 'top-a', type: 'top', label: '上位A', access: 'reference_only' },
    { id: 'middle-a', type: 'middle', label: '旧中間A', parentId: 'top-a', access: 'reference_only' },
    { id: 'middle-b', type: 'middle', label: '旧中間B', parentId: 'top-a', access: 'reference_only' },
    { id: 'target-a', type: 'class', label: '対象A', parentId: 'middle-a', access: 'editable' },
    { id: 'target-b', type: 'class', label: '対象B', parentId: 'middle-b', access: 'editable' },
    { id: 'reference-target', type: 'class', label: '参照クラス', parentId: 'middle-a', access: 'reference_only' }
  ] } };

  const summary = reorganizationStructureSummary(snapshot, { rootGroupKeyByTopId: new Map([['top-a', 'R1']]) });
  assert.equal(summary.editableCount, 2);
  assert.deepEqual(summary.targetGroups, [{
    key: 'R1', targetCount: 2,
    examples: [
      { id: 'target-a', type: 'class', label: '対象A' },
      { id: 'target-b', type: 'class', label: '対象B' }
    ]
  }]);
  assert.doesNotMatch(JSON.stringify(summary), /上位A|旧中間|参照クラス/u);
  assert.equal(Object.hasOwn(summary, 'referenceHierarchy'), false);
});
