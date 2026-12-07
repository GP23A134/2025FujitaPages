const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const disasterCase = require('./fixtures/reorganization/disaster-case.json');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/proposals/reorganization-loop.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/export const /g, 'const ')
  .replace(/export function /g, 'function ');
const { createReorganizationFeedback, getReorganizationSignature, MAX_REORGANIZATION_REVISIONS } =
  new Function(`${source}\nreturn { createReorganizationFeedback, getReorganizationSignature, MAX_REORGANIZATION_REVISIONS };`)();

test('keeps temporary-class proposal signatures stable across generated IDs', () => {
  const makeResult = (proposalId, temporaryId) => ({ proposals: [{
    proposal: { id: proposalId },
    operations: [
      { type: 'addClass', classType: 'middle', temporaryId, label: '分類先', parentId: 'top-1' },
      { type: 'moveClass', classId: 'class-1', destinationId: temporaryId }
    ]
  }] });
  assert.equal(getReorganizationSignature(makeResult('proposal-a', 'work-a:proposal-a:temp')),
    getReorganizationSignature(makeResult('proposal-b', 'work-b:proposal-b:temp')));
});

test('revision feedback includes only affected assignments and caps revisions', () => {
  const result = {
    structureAssessment: { needsRevision: true, reason: '共通する分類先が不足しています。', affectedTargetIds: ['class-1'] },
    proposals: [{ operations: [
      { type: 'addClass', classType: 'middle', temporaryId: 'temporary-1', label: '分類先', parentId: 'top-1' },
      { type: 'moveClass', classId: 'class-1', destinationId: 'temporary-1' },
      { type: 'moveClass', classId: 'class-2', destinationId: 'middle-1' }
    ] }],
    targetReviews: [
      { targetId: 'class-1', targetLabel: '対象1', disposition: 'move', reason: '', destinationLabel: '分類先' },
      { targetId: 'class-2', targetLabel: '対象2', disposition: 'move', reason: '', destinationLabel: '既存分類' }
    ]
  };
  const feedback = createReorganizationFeedback(result, [
    { id: 'class-1', label: '対象1' }, { id: 'class-2', label: '対象2' }, { id: 'top-1', label: '上位' }
  ], 1);
  assert.equal(feedback.round, 1);
  assert.equal(feedback.reason, '共通する分類先が不足しています。');
  assert.deepEqual(feedback.affectedTargets.map((item) => item.target), ['対象1']);
  assert.equal(feedback.currentStructure[0].structure, '新設中間クラス「分類先」');
  assert.equal(MAX_REORGANIZATION_REVISIONS, 2);
});

test('uses disaster-domain labels to scope revision feedback to the affected assignments', () => {
  const scenario = disasterCase.revisionScenario;
  const affected = new Set(scenario.initialAssessment.affectedTargetIds);
  const result = {
    structureAssessment: scenario.initialAssessment,
    proposals: [{ operations: [
      ...scenario.initialProposedStructure.map((item) => ({
        type: 'addClass', classType: 'middle', temporaryId: `temp-${item.id}`, label: item.label, parentId: item.parentId
      })),
      ...disasterCase.targets.map((item) => ({
        type: 'moveClass', classId: item.id, destinationId: `temp-${scenario.initialProposedStructure[0].id}`
      }))
    ] }],
    targetReviews: disasterCase.targets.map((item) => ({
      targetId: item.id, targetLabel: item.label, disposition: 'move', reason: '',
      destinationLabel: '災害対応'
    }))
  };
  const feedback = createReorganizationFeedback(result, disasterCase.targets, 1);

  assert.deepEqual(feedback.affectedTargets.map((item) => item.target), ['道路災害', '災害リスク']);
  assert.equal(feedback.affectedTargets.some((item) => item.target === '除雪作業'), false);
  assert.equal(feedback.currentStructure.some((item) => item.structure === '新設中間クラス「災害対応」'), true);
});
