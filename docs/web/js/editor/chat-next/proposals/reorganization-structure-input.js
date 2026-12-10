export const REORGANIZATION_STRUCTURE_INPUT_PROFILES = Object.freeze([
  Object.freeze({ maxExamples: 300, maxGroups: 200, labelLength: 160 }),
  Object.freeze({ maxExamples: 160, maxGroups: 120, labelLength: 100 }),
  Object.freeze({ maxExamples: 80, maxGroups: 70, labelLength: 60 }),
  Object.freeze({ maxExamples: 30, maxGroups: 30, labelLength: 32 }),
  Object.freeze({ maxExamples: 0, maxGroups: 0, labelLength: 16 })
]);

export function createReorganizationStructureInputCandidates({
  objective, latestInstruction, targetTypes, summarizeTargets, previousStructure,
  existingStructureContext = null,
  revisionScope = 'initial', selectedStructureNodes = [],
  profiles = REORGANIZATION_STRUCTURE_INPUT_PROFILES
}) {
  const designInstruction = [
    '対象クラス全体を分類できる中間クラスの構造を設計し、categoriesだけを返します。',
    '構造は入力のtargetGroupsごとに設計します。各グループの最上位カテゴリではpにそのグループのkeyを指定し、子カテゴリではpをnull、qに親カテゴリのiを指定します。',
    '分類軸に意味上の上下関係がある場合は入れ子にし、関連する下位分類を根拠なく同列にしないでください。',
    existingStructureContext
      ? 'existingStructureContextは選択対象が現在属している階層と、その範囲内の既存候補です。旧構造を絶対条件にはせず、整理の参考にしてください。分類基準に合う既存中間クラスはexisting_middleとして再利用できます。選択対象外のクラスは構造案に含めないでください。'
      : '出力カテゴリはnew_middleだけにし、既存クラスIDを出力しないでください。同じ親の下で名称が既存クラスと一致した場合はアプリが自動で再利用します。',
    '各分類先に一意なi、簡潔な名詞句のn、短い分類基準rを付けてください。',
    '中点で無関係な概念を一つにまとめず、独立分類できる場合は分けるか共通概念名にしてください。',
    '個々の対象クラスの割り当ては後段で行います。説明文やIDを追加せず、指定JSONスキーマに従ってください。',
    ...(existingStructureContext ? [
      '既存分類先を使う場合はcにeligibleDestinationsのID、kにexisting_middleを指定します。新設分類先はnew_middleです。',
      '最上位カテゴリのpはtargetGroupsのkey、既存中間クラスのpは親変更時のeligibleParentsのID、qは新設親カテゴリのiです。親を変えない既存中間クラスではpとqをnullにします。'
    ] : [])
  ].join('\n');
  const revisionSafetyInstruction = previousStructure?.length
    ? '構造案の修正では修正後の構造案全体を返してください。revisionScopeがpartialの場合、selectedStructureNodesにないカテゴリの名称・分類基準・親子関係は維持し、省略しないでください。categoriesを空配列で返してはいけません。'
    : 'categoriesを空配列で返してはいけません。対象を分類できる中間クラスを含めてください。';
  return profiles.map((profile, index) => {
    const existingContext = existingStructureContext ? {
      sourceTopClasses: (existingStructureContext.sourceTopClasses || []).map((item) => ({
        ...item, label: String(item.label || '').slice(0, profile.labelLength)
      })),
      oldMiddleClasses: (existingStructureContext.oldMiddleClasses || []).slice(0, profile.maxGroups).map((item) => ({
        ...item, label: String(item.label || '').slice(0, profile.labelLength),
        examples: (item.examples || []).slice(0, 24).map((example) => ({
          ...example, label: String(example.label || '').slice(0, profile.labelLength)
        }))
      })),
      omittedOldMiddleClassCount: Math.max(0, (existingStructureContext.oldMiddleClasses || []).length - profile.maxGroups),
      eligibleParents: (existingStructureContext.eligibleParents || []).map((item) => ({
        ...item, label: String(item.label || '').slice(0, profile.labelLength)
      })),
      eligibleDestinations: (existingStructureContext.eligibleDestinations || []).map((item) => ({
        ...item, label: String(item.label || '').slice(0, profile.labelLength)
      }))
    } : null;
    const userPayload = {
      objective, latestInstruction, targetTypes, revisionScope,
      selectedStructureNodes: Array.isArray(selectedStructureNodes) ? selectedStructureNodes : [],
      selectedTargets: summarizeTargets({
        maxExamples: profile.maxExamples, maxGroups: profile.maxGroups, maxLabelLength: profile.labelLength
      }),
      ...(existingContext ? { existingStructureContext: existingContext } : {}),
      ...(Array.isArray(previousStructure) ? { previousStructure: previousStructure.map((item) => ({
        k: item.kind, c: item.classId || null, i: item.key || null, selectionKey: item.selectionKey || null,
        n: String(item.label || '').slice(0, profile.labelLength),
        p: item.parentId || null, q: item.parentKey || null, r: String(item.criteria || '').slice(0, profile.labelLength)
      })) } : {})
    };
    return Object.freeze({ profileIndex: index, input: Object.freeze([
      { role: 'system', content: designInstruction },
      { role: 'system', content: revisionSafetyInstruction },
      { role: 'user', content: JSON.stringify(userPayload) }
    ]) });
  });
}

export function selectReorganizationStructureInput(candidates, { maxBytes, measureBytes = (input) => new TextEncoder().encode(JSON.stringify(input)).byteLength }) {
  for (const candidate of candidates) {
    const requestBytes = measureBytes(candidate.input);
    if (requestBytes <= maxBytes) return Object.freeze({ ...candidate, requestBytes });
  }
  return null;
}
