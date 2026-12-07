export const REORGANIZATION_STRUCTURE_INPUT_PROFILES = Object.freeze([
  Object.freeze({ maxExamples: 300, maxGroups: 200, maxOldMiddleClasses: 300, destinationLabelLength: 160, targetLabelLength: 160 }),
  Object.freeze({ maxExamples: 160, maxGroups: 120, maxOldMiddleClasses: 180, destinationLabelLength: 100, targetLabelLength: 100 }),
  Object.freeze({ maxExamples: 80, maxGroups: 70, maxOldMiddleClasses: 90, destinationLabelLength: 60, targetLabelLength: 60 }),
  Object.freeze({ maxExamples: 30, maxGroups: 30, maxOldMiddleClasses: 40, destinationLabelLength: 32, targetLabelLength: 32 }),
  Object.freeze({ maxExamples: 0, maxGroups: 0, maxOldMiddleClasses: 0, destinationLabelLength: 16, targetLabelLength: 16 })
]);

export function createReorganizationStructureInputCandidates({
  objective, latestInstruction, targetTypes, referenceHierarchy, summarizeTargets, oldMiddleClasses, eligibleDestinations,
  profiles = REORGANIZATION_STRUCTURE_INPUT_PROFILES
}) {
  return profiles.map((profile, index) => {
    const selectedOldMiddleClasses = oldMiddleClasses.slice(0, profile.maxOldMiddleClasses).map((item) => ({
      id: item.id, label: String(item.label || '').slice(0, profile.destinationLabelLength), parentId: item.parentId || null
    }));
    const userPayload = {
      objective, latestInstruction, targetTypes, referenceHierarchy: referenceHierarchy === true,
      summary: summarizeTargets({ maxExamples: profile.maxExamples, maxGroups: profile.maxGroups, maxLabelLength: profile.targetLabelLength }),
      oldMiddleClasses: selectedOldMiddleClasses,
      omittedOldMiddleClassCount: Math.max(0, oldMiddleClasses.length - selectedOldMiddleClasses.length),
      // Keep every eligible destination ID so shrinking cannot silently change the allowlist.
      eligibleDestinations: eligibleDestinations.map((item) => ({
        id: item.id, label: String(item.label || '').slice(0, profile.destinationLabelLength), type: item.type, access: item.access,
        ...(item.parentId ? { parentId: item.parentId } : {})
      }))
    };
    return Object.freeze({ profileIndex: index, input: Object.freeze([
      { role: 'system', content: 'あなたはクラス再編の全体構造設計担当です。対象全体の件数・旧中間クラスごとの要約・代表例を見て、バッチ間で共通に使う分類先と分類基準を設計してください。個々の対象への割り当ては行わず、分類先一覧だけを返します。既存の移動先はeligibleDestinationsに列挙された上位・中間クラスに限ります。referenceHierarchyがtrueの場合、eligibleDestinations内のreference_onlyクラスも読み取り専用の既存移動先として選べます。reference_onlyクラスを変更対象や移動元にしてはいけません。eligibleDestinationsにないクラスは選べません。oldMiddleClassesは再編対象の旧中間クラスなので、referenceHierarchyの値にかかわらず移動先に使いません。旧中間クラス配下の対象を上位クラス直下へ移して階層を粗くする案は作らず、適切な既存中間クラスがなければ新しい中間クラスを作ります。新設クラスには名称、親上位クラス、分類基準を記載します。既存分類先にも分類基準を記載します。各バッチは後でこの共通案に沿って対象を個別判定します。出力は指定JSONスキーマに従ってください。' },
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
