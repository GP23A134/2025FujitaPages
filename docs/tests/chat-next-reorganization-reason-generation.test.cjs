const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname,
  '../web/js/editor/chat-next/proposals/reorganization-reason-generation.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { buildReorganizationReasonGroups, applyReorganizationReasons } = new Function(
  `${source}\nreturn { buildReorganizationReasonGroups, applyReorganizationReasons };`
)();

test('builds one reason group per move destination and combines them on the parent proposal', () => {
  const proposal = {
    proposal: { id: 'parent-proposal', reason: 'criteria text' },
    operations: [
      { type: 'addClass', temporaryId: 'new-a', label: '新分類A', parentId: 'parent' },
      { type: 'moveClass', classId: 'target-a', destinationId: 'new-a' },
      { type: 'moveClass', classId: 'target-b', destinationId: 'existing-b' }
    ]
  };
  const groups = buildReorganizationReasonGroups([proposal], [
    { id: 'target-a', label: '対象A' }, { id: 'target-b', label: '対象B' },
    { id: 'existing-b', label: '既存分類B', criteria: '基準B' }
  ], { categories: [{ kind: 'new_middle', tempId: 'new-a', label: '新分類A', criteria: '基準A' }] });
  assert.deepEqual(groups.map((group) => group.label), ['新分類A', '既存分類B']);
  assert.deepEqual(groups.map((group) => group.targetCount), [1, 1]);
  assert.deepEqual(groups.map((group) => group.proposalIds), [['parent-proposal'], ['parent-proposal']]);

  const updated = applyReorganizationReasons([proposal], groups, new Map([
    [groups[0].group, '対象Aを新分類Aへ移します。'],
    [groups[1].group, '対象Bを既存分類Bへ移します。']
  ]))[0];
  assert.match(updated.proposal.reason, /新分類A/);
  assert.match(updated.proposal.reason, /既存分類B/);
  assert.equal(updated.operations, proposal.operations, '理由の反映で操作配列を変更しない');
});

test('keeps approved criteria on proposals without moves and does not request reasons for them', () => {
  const proposal = {
    proposal: { id: 'structure-only', reason: '承認済みの分類基準です。' },
    operations: [{ type: 'addClass', temporaryId: 'new-a', label: '新分類A', parentId: 'parent' }]
  };
  const groups = buildReorganizationReasonGroups([proposal]);
  assert.deepEqual(groups, []);
  const updated = applyReorganizationReasons([proposal], groups, new Map())[0];
  assert.equal(updated.proposal.reason, '承認済みの分類基準です。');
});
