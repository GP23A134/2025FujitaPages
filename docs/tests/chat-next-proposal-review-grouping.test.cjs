const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/ui/proposal-review/review-grouping.js'), 'utf8')
  .replace(/export function /g, 'function ');
const { createPreviewReviewGroups } = new Function(`${source}\nreturn { createPreviewReviewGroups };`)();

test('reorganization previews show one unified change group regardless of parent destinations', () => {
  const operations = Array.from({ length: 84 }, (_, index) => ({ type: index < 13 ? 'addClass' : 'moveClass' }));
  const grouped = [
    { destinationId: 'destination-a', indexes: Array.from({ length: 22 }, (_, index) => index), title: '親クラス：A' },
    { destinationId: 'destination-b', indexes: Array.from({ length: 30 }, (_, index) => index + 22), title: '親クラス：B' },
    { destinationId: 'destination-c', indexes: Array.from({ length: 32 }, (_, index) => index + 52), title: '親クラス：C' }
  ];

  const result = createPreviewReviewGroups(operations, true, grouped);

  assert.equal(result.length, 1);
  assert.equal(result[0].title, 'すべての変更');
  assert.deepEqual(result[0].indexes, operations.map((_, index) => index));
});

test('ordinary proposal previews retain their parent grouping behavior', () => {
  const operations = Array.from({ length: 6 }, () => ({ type: 'moveClass' }));
  const grouped = [{ destinationId: 'destination-a', indexes: [0, 1, 2, 3, 4, 5], title: '親クラス：A' }];
  assert.equal(createPreviewReviewGroups(operations, false, grouped), grouped);
});

test('single-group previews do not require a parent accordion overview', () => {
  const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/ui/proposal-review/proposal-preview.js'), 'utf8');
  assert.match(source, /host\.hidden = previewGroups\.length <= 1/u);
  assert.match(source, /hint\.hidden = previewGroups\.length <= 1/u);
});

test('applying every proposal clears persisted pending interaction and temporary structure selection', () => {
  const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/entry.js'), 'utf8');
  assert.match(source, /\.\.\.\(allApplied \? \{ pendingInteraction: null \} : \{\}\)/u);
  assert.match(source, /if \(allApplied\) \{\s*clearPendingStructureSelection\(\);\s*setStructureReviewPromptExamples\(false\);/u);
});

test('work completion requires every ordinary proposal applied and one applied choice per alternative group', () => {
  const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/entry.js'), 'utf8');
  const helper = source.match(/function areProposalChoicesApplied\(proposals\) \{[\s\S]*?\n\}/u)?.[0];
  assert.ok(helper, 'completion predicate exists');
  const areProposalChoicesApplied = new Function(`${helper}; return areProposalChoicesApplied;`)();
  assert.equal(areProposalChoicesApplied([{ status: 'applied' }]), true);
  assert.equal(areProposalChoicesApplied([{ status: 'pending' }]), false, '部分適用は未完了');
  assert.equal(areProposalChoicesApplied([
    { alternativeGroupId: 'alt', status: 'applied' },
    { alternativeGroupId: 'alt', status: 'alternative-rejected' }
  ]), true);
  assert.equal(areProposalChoicesApplied([
    { alternativeGroupId: 'alt', status: 'alternative-rejected' },
    { alternativeGroupId: 'alt', status: 'alternative-rejected' }
  ]), false, '選ばれた代替案がない場合は未完了');
  assert.equal(areProposalChoicesApplied([
    { alternativeGroupId: 'alt', status: 'applied', choiceBundleMemberIds: ['a-2'] },
    { alternativeGroupId: 'alt', status: 'alternative-rejected', choiceBundleMemberIds: ['b-2'] },
    { choiceBundleRootId: 'a-1', status: 'applied' },
    { choiceBundleRootId: 'b-1', status: 'stale' }
  ]), true, '選ばれなかった連動分割カードは完了判定を妨げない');
  assert.equal(areProposalChoicesApplied([{ status: 'dismissed' }]), false);
});

test('bundle split cards stay viewable but cannot be applied independently and partial operations remain pending', () => {
  const preview = fs.readFileSync(path.join(__dirname,
    '../web/js/editor/chat-next/ui/proposal-review/proposal-preview.js'), 'utf8');
  assert.match(preview, /if \(currentProposal\.choiceBundleRootId\) \{\s*throw new Error/u);
  assert.match(preview, /Boolean\(proposalItem\.choiceBundleRootId\)/u);
  assert.match(preview, /if \(!allOperationsApplied\) \{\s*currentProposal\.status = 'pending'/u);
  assert.match(preview, /completedOperationIndexes\.forEach\(\(index\) => currentProposal\.excludedOperationIndexes\.add\(index\)\)/u);
});
