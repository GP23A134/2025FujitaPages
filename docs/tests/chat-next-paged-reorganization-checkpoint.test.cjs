const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/work/paged-reorganization-checkpoint.js'), 'utf8')
  .replace(/^export function /gm, 'function ');
const { buildPagedReorganizationCheckpoint } = new Function(`${source}\nreturn { buildPagedReorganizationCheckpoint };`)();

test('builds the existing paged reorganization checkpoint shape from completed page results', () => {
  const first = { id: 'page-1', status: 'completed', targetIds: ['a', 'b'], result: null };
  const second = { id: 'page-2', status: 'pending', targetIds: ['c'], result: null };
  const resultA = { targetReviews: [{ targetId: 'a' }, { targetId: 'b' }] };
  const pageResultMap = new Map([['page-1', resultA]]);
  const plan = { categories: [{ label: '既存先' }] };
  const checkpoint = buildPagedReorganizationCheckpoint({
    stage: 'reorganization_page_completed', pageResultMap, orderedTargetIds: ['a', 'b', 'c'],
    dataVersion: 'data-v1', scopeSignature: 'scope-signature', sourceFingerprint: 'fingerprint',
    sourceStateSignature: 'state-signature', pageSize: 100, revisionCount: 1,
    structurePlan: plan, structureApproval: 'approved', pages: [first, second]
  });

  assert.deepEqual(checkpoint, {
    stage: 'reorganization_page_completed', cursor: 2, completedIds: ['a', 'b'], remainingIds: ['c'],
    dataVersion: 'data-v1',
    pagedReorganization: {
      version: 'fixed-structure-paged-reorganization-v8', scopeSignature: 'scope-signature',
      sourceFingerprint: 'fingerprint', sourceStateSignature: 'state-signature',
      pageSize: 100, revisionCount: 1, structurePlan: plan, structureApproval: 'approved',
      pages: [
        { ...first, result: resultA },
        { ...second, result: null }
      ]
    }
  });
  assert.equal(first.result, null, '保存用ページ複製の組み立てで元ページを変更しない');
});
