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

test('shrinks structure request content while preserving selected targets and target groups', () => {
  const candidates = createReorganizationStructureInputCandidates({
    objective: '整理', latestInstruction: '再編', targetTypes: ['leaf'],
    summarizeTargets: ({ maxExamples, maxGroups }) => ({ editableCount: 1059, maxExamples, maxGroups,
      targetGroups: Array.from({ length: maxGroups }, (_, index) => ({ key: `R${index + 1}`, targetCount: maxExamples,
        examples: Array(maxExamples).fill(null).map((_, exampleIndex) => ({ id: `target-${index}-${exampleIndex}`, label: '対象' })) })) })
  });
  const measureBytes = (input) => new TextEncoder().encode(JSON.stringify(input)).byteLength;
  const maxBytes = measureBytes(candidates[1].input);
  const selected = selectReorganizationStructureInput(candidates, { maxBytes, measureBytes });
  assert.ok(selected);
  assert.ok(measureBytes(candidates[0].input) > maxBytes);
  assert.ok(selected.profileIndex > 0);
  const payload = JSON.parse(selected.input.at(-1).content);
  assert.equal(payload.selectedTargets.editableCount, 1059);
  assert.equal(payload.selectedTargets.targetGroups.length, REORGANIZATION_STRUCTURE_INPUT_PROFILES[selected.profileIndex].maxGroups);
  assert.equal(Object.hasOwn(payload, 'referenceHierarchy'), false);
  assert.equal(Object.hasOwn(payload, 'sourceTopClasses'), false);
  assert.equal(Object.hasOwn(payload, 'eligibleParents'), false);
  assert.equal(Object.hasOwn(payload, 'eligibleDestinations'), false);
  assert.equal(Object.hasOwn(payload, 'oldMiddleClasses'), false);
  assert.match(selected.input[0].content, /上下関係がある場合/u);
  assert.match(selected.input[0].content, /入れ子/u);
  assert.match(selected.input[0].content, /既存クラスIDを出力しない/u);
});

test('returns no structure input when even the smallest profile exceeds the request limit', () => {
  const candidates = createReorganizationStructureInputCandidates({
    objective: 'x', latestInstruction: 'y', targetTypes: [], summarizeTargets: () => ({ editableCount: 1 })
  });
  assert.equal(selectReorganizationStructureInput(candidates, { maxBytes: 1 }), null);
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

test('structure revision fallback preserves a prior nonempty plan and restores omitted unselected nodes', () => {
  const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/app/ai-capabilities.js'), 'utf8');
  assert.match(source, /if \(!structureCategories\.length\) \{[\s\S]*?previousStructure\.map/u);
  assert.match(source, /const missingUnselected = previousStructure\.filter\([\s\S]*?!returnedKeys\.has\(item\.selectionKey\)/u);
  assert.match(source, /structureRevisionWasEmpty = true/u);
  assert.match(source, /preservedPreviousStructureCount = missingUnselected\.length/u);
  assert.match(source, /未選択カテゴリ\$\{preservedPreviousStructureCount\}件は前回案のまま維持/u);
});
