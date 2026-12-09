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
  assert.match(source, /\.\.\.\(allApplied \|\| partial \? \{ pendingInteraction: null \} : \{\}\)/u);
  assert.match(source, /if \(allApplied\) \{\s*clearPendingStructureSelection\(\);\s*setStructureReviewPromptExamples\(false\);/u);
});
