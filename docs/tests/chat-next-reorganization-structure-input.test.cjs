const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourcePath = path.join(__dirname, '../web/js/editor/chat-next/proposals/reorganization-structure-input.js');
const source = fs.readFileSync(sourcePath, 'utf8')
  .replace(/^export const /gm, 'const ')
  .replace(/^export function /gm, 'function ');
const { REORGANIZATION_STRUCTURE_INPUT_PROFILES, createReorganizationStructureInputCandidates, selectReorganizationStructureInput } = new Function(
  `${source}\nreturn { REORGANIZATION_STRUCTURE_INPUT_PROFILES, createReorganizationStructureInputCandidates, selectReorganizationStructureInput };`
)();

test('preserves every clustered target label across input profiles while shrinking existing context', () => {
  const selectedTargets = {
    editableCount: 1059,
    targetGroups: Array.from({ length: 3 }, (_, index) => ({ key: `R${index + 1}`, targetCount: 353,
      clusters: [{ key: `R${index + 1}-C1`, targetCount: 353,
        members: Array.from({ length: 353 }, (_, memberIndex) => ({ type: 'class', label: `対象${index}-${memberIndex}` })) }] }))
  };
  const candidates = createReorganizationStructureInputCandidates({
    objective: '整理', latestInstruction: '再編', targetTypes: ['leaf'],
    summarizeTargets: () => selectedTargets,
    existingStructureContext: {
      sourceTopClasses: [{ id: 'top', label: '上'.repeat(160) }],
      oldMiddleClasses: Array.from({ length: 3 }, (_, index) => ({ id: `middle-${index}`, label: `中間${index}`,
        targetCount: 353, examples: selectedTargets.targetGroups[index].clusters[0].members })),
      eligibleParents: [{ id: 'top', label: '上'.repeat(160), type: 'top' }],
      eligibleDestinations: [{ id: 'middle-1', label: '中間'.repeat(160), type: 'middle', parentId: 'top' }]
    }
  });
  const measureBytes = (input) => new TextEncoder().encode(JSON.stringify(input)).byteLength;
  const maxBytes = measureBytes(candidates[1].input);
  const selected = selectReorganizationStructureInput(candidates, { maxBytes, measureBytes });
  assert.ok(selected);
  assert.ok(measureBytes(candidates[0].input) > maxBytes);
  assert.ok(selected.profileIndex > 0);
  const payload = JSON.parse(selected.input.at(-1).content);
  assert.equal(payload.selectedTargets.editableCount, 1059);
  assert.deepEqual(payload.selectedTargets, selectedTargets);
  assert.equal(payload.selectedTargets.targetGroups.length, 3);
  assert.equal(payload.selectedTargets.targetGroups.reduce((sum, group) => sum + group.clusters
    .reduce((count, cluster) => count + cluster.members.length, 0), 0), 1059);
  assert.equal(payload.existingStructureContext.oldMiddleClasses.length, 3);
  assert.equal(Object.hasOwn(payload.existingStructureContext.oldMiddleClasses[0].examples[0], 'id'), false);
  assert.equal(Object.hasOwn(payload, 'referenceHierarchy'), false);
  assert.match(selected.input[0].content, /意味の上下/u);
  assert.match(selected.input[0].content, /入れ子/u);
  assert.match(selected.input[0].content, /既存構造は参考情報/u);
  assert.match(selected.input[0].content, /ローカルの参考グループ/u);
  assert.match(selected.input[0].content, /分割・統合・無視/u);
  assert.match(candidates[0].input[0].content, /中点「・」は、同じ分類軸/u);
  assert.match(candidates[0].input[0].content, /別カテゴリに分けてください/u);
  assert.match(candidates.at(-1).input[0].content, /中点「・」で独立分類できる別概念を一つにまとめず/u);
});

test('returns no structure input when even the smallest profile exceeds the request limit', () => {
  const candidates = createReorganizationStructureInputCandidates({
    objective: 'x', latestInstruction: 'y', targetTypes: [], summarizeTargets: () => ({ editableCount: 1 })
  });
  assert.equal(selectReorganizationStructureInput(candidates, { maxBytes: 1 }), null);
});

test('includes existing class context only when the organizer mode is selected', () => {
  const existingStructureContext = {
    sourceTopClasses: [{ id: 'top-1', label: '上位' }],
    oldMiddleClasses: [{ id: 'middle-1', label: '既存中間', targetCount: 1, examples: [{ id: 'target-1', label: '対象' }] }],
    eligibleParents: [{ id: 'top-1', label: '上位', type: 'top' }],
    eligibleDestinations: [{ id: 'middle-1', label: '既存中間', type: 'middle', parentId: 'top-1' }]
  };
  const build = (context) => createReorganizationStructureInputCandidates({
    objective: '整理', latestInstruction: '分類を見直す', targetTypes: ['class'],
    summarizeTargets: () => ({ editableCount: 1, targetGroups: [{ key: 'R1', targetCount: 1, examples: [{ id: 'target-1', label: '対象' }] }] }),
    ...(context ? { existingStructureContext: context } : {})
  })[0].input;
  const freshInput = build(null);
  const organizeInput = build(existingStructureContext);
  const freshPayload = JSON.parse(freshInput.at(-1).content);
  const organizePayload = JSON.parse(organizeInput.at(-1).content);

  assert.equal(Object.hasOwn(freshPayload, 'existingStructureContext'), false);
  assert.equal(organizePayload.existingStructureContext.oldMiddleClasses[0].label, '既存中間');
  assert.equal(organizePayload.existingStructureContext.eligibleDestinations[0].id, 'middle-1');
  assert.match(organizeInput[0].content, /existing_middle/u);
  assert.match(organizeInput[0].content, /選択対象外のクラスは構造案に含めない/u);
  assert.match(freshInput[0].content, /new_middleだけ/u);
  assert.match(freshInput[0].content, /既存クラスIDを出力しない/u);
});

test('revision input explicitly requires the complete structure and unchanged partial nodes', () => {
  const candidates = createReorganizationStructureInputCandidates({
    objective: '整理', latestInstruction: '選択した分類先を見直す', targetTypes: ['class'],
    summarizeTargets: () => ({ editableCount: 1 }), revisionScope: 'partial',
    selectedStructureNodes: [{ key: 'new:selected' }],
    previousStructure: [{ kind: 'new_middle', key: 'new:untouched', selectionKey: 'new:new:untouched', label: '既存案', criteria: '基準' }]
  });
  const revisionInstruction = candidates[0].input.find((item) => item.role === 'system'
    && item.content.includes('categoriesを空配列で返してはいけません'))?.content || '';

  assert.match(revisionInstruction, /構造案全体を返してください/u);
  assert.match(revisionInstruction, /分類基準・親子関係は維持/u);
  assert.match(revisionInstruction, /省略しない/u);
});

test('structure revision resets draft new categories and retains omitted existing categories', () => {
  const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/app/ai-capabilities.js'), 'utf8');
  assert.match(source, /resetDraftNewStructureCategories\(\s*structureCategories, previousStructure, revisionScope, selectedStructureNodes\s*\)/u);
  assert.match(source, /preservedPreviousStructureCount = resetDraft\.preservedExistingCount/u);
  assert.match(source, /前回の新設案は再利用せず、既存クラス\$\{preservedPreviousStructureCount\}件を維持/u);
  assert.match(source, /未選択カテゴリ\$\{preservedPreviousStructureCount\}件は前回案のまま維持/u);
});

test('does not cap the number of locally clustered target names', () => {
  const summarySource = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/proposals/reorganization-structure-summary.js'), 'utf8')
    .replace(/^export function /gm, 'function ');
  const { reorganizationStructureSummary } = new Function(`${summarySource}\nreturn { reorganizationStructureSummary };`)();
  const targets = Array.from({ length: 640 }, (_, index) => ({
    id: `opaque-${index}`, type: 'class', label: index % 2 ? `水質保全 対象${index}` : `河川保全 対象${index}`,
    access: 'editable', parentId: 'top'
  }));
  const summary = reorganizationStructureSummary({ context: { classes: [
    { id: 'top', type: 'top', label: '環境', access: 'reference_only' }, ...targets
  ] } });
  const members = summary.targetGroups.flatMap((group) => group.clusters.flatMap((cluster) => cluster.members));
  assert.equal(summary.editableCount, 640);
  assert.equal(members.length, 640);
  assert.equal(members.some((member) => Object.hasOwn(member, 'id')), false);
  assert.ok(summary.targetGroups[0].clusters.length < 640, '関連ラベルをローカルでまとめる');
});
