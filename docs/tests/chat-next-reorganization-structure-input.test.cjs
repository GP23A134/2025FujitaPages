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

test('shrinks structure request content while preserving complete editable count and destination allowlist', () => {
  const destinations = Array.from({ length: 40 }, (_, index) => ({ id: `d-${index}`, label: `Destination ${index} ${'x'.repeat(100)}`, type: 'middle', parentId: 'top-1' }));
  const candidates = createReorganizationStructureInputCandidates({
    objective: '整理', latestInstruction: '再編', targetTypes: ['leaf'],
    sourceTopClasses: ['top-1'], eligibleParents: [{ id: 'top-1', label: 'Top', type: 'top', access: 'reference_only' }],
    summarizeTargets: ({ maxExamples, maxGroups }) => ({ editableCount: 1059, maxExamples, maxGroups, groups: Array.from({ length: maxGroups }, (_, i) => ({ examples: Array(maxExamples).fill(`target-${i}`) })) }),
    oldMiddleClasses: Array.from({ length: 20 }, (_, index) => ({ id: `old-${index}`, label: `Old ${index} ${'x'.repeat(100)}`, parentId: 'top-1' })),
    eligibleDestinations: destinations
  });
  const measureBytes = (input) => new TextEncoder().encode(JSON.stringify(input)).byteLength;
  const maxBytes = measureBytes(candidates[1].input);
  const selected = selectReorganizationStructureInput(candidates, { maxBytes, measureBytes });
  assert.ok(selected);
  assert.ok(measureBytes(candidates[0].input) > maxBytes);
  assert.ok(selected.profileIndex > 0);
  const payload = JSON.parse(selected.input.at(-1).content);
  assert.equal(payload.summary.editableCount, 1059);
  assert.equal(payload.referenceHierarchy, false, '参照範囲は構造案の生成対象にしない');
  assert.deepEqual(payload.eligibleDestinations.map((item) => item.id), destinations.map((item) => item.id));
  assert.ok(payload.eligibleDestinations.every((item) => item.label.length <= REORGANIZATION_STRUCTURE_INPUT_PROFILES[selected.profileIndex].destinationLabelLength));
  assert.match(selected.input[0].content, /上位・下位関係がある場合/u);
  assert.match(selected.input[0].content, /階層を平坦化しない/u);
});

test('returns no structure input when even the smallest profile exceeds the request limit', () => {
  const candidates = createReorganizationStructureInputCandidates({
    objective: 'x', latestInstruction: 'y', targetTypes: [], sourceTopClasses: [], eligibleParents: [], summarizeTargets: () => ({ editableCount: 1 }),
    oldMiddleClasses: [], eligibleDestinations: [{ id: 'd1', label: 'D', type: 'top' }]
  });
  assert.equal(selectReorganizationStructureInput(candidates, { maxBytes: 1 }), null);
});

test('revision input explicitly requires the complete structure and unchanged partial nodes', () => {
  const candidates = createReorganizationStructureInputCandidates({
    objective: '整理', latestInstruction: '選択した分類先を見直す', targetTypes: ['class'],
    sourceTopClasses: [], eligibleParents: [], eligibleDestinations: [], oldMiddleClasses: [],
    summarizeTargets: () => ({ editableCount: 1 }), revisionScope: 'partial',
    selectedStructureNodes: [{ key: 'new:selected' }],
    previousStructure: [{ kind: 'new_middle', key: 'new:untouched', selectionKey: 'new:new:untouched', label: '既存案', criteria: '基準' }]
  });
  const revisionInstruction = candidates[0].input.find((item) => item.role === 'system'
    && item.content.includes('categoriesを空配列で返してはいけません'))?.content || '';

  assert.match(revisionInstruction, /構造案全体を返してください/u);
  assert.match(revisionInstruction, /previousStructureのカテゴリを維持/u);
  assert.match(revisionInstruction, /未選択カテゴリ.*必ず出力/u);
});

test('structure revision fallback preserves a prior nonempty plan and restores omitted unselected nodes', () => {
  const source = fs.readFileSync(path.join(__dirname, '../web/js/editor/chat-next/app/ai-capabilities.js'), 'utf8');
  assert.match(source, /if \(!structureCategories\.length\) \{[\s\S]*?previousStructure\.map/u);
  assert.match(source, /const missingUnselected = previousStructure\.filter\([\s\S]*?!returnedKeys\.has\(item\.selectionKey\)/u);
  assert.match(source, /structureRevisionWasEmpty = true/u);
  assert.match(source, /preservedPreviousStructureCount = missingUnselected\.length/u);
  assert.match(source, /未選択カテゴリ\$\{preservedPreviousStructureCount\}件は前回案のまま維持/u);
});
