export const REORGANIZATION_STRUCTURE_INPUT_PROFILES = Object.freeze([
  Object.freeze({ maxExamples: 300, maxGroups: 200, maxOldMiddleClasses: 300, destinationLabelLength: 160, targetLabelLength: 160 }),
  Object.freeze({ maxExamples: 160, maxGroups: 120, maxOldMiddleClasses: 180, destinationLabelLength: 100, targetLabelLength: 100 }),
  Object.freeze({ maxExamples: 80, maxGroups: 70, maxOldMiddleClasses: 90, destinationLabelLength: 60, targetLabelLength: 60 }),
  Object.freeze({ maxExamples: 30, maxGroups: 30, maxOldMiddleClasses: 40, destinationLabelLength: 32, targetLabelLength: 32 }),
  Object.freeze({ maxExamples: 0, maxGroups: 0, maxOldMiddleClasses: 0, destinationLabelLength: 16, targetLabelLength: 16 })
]);

export function createReorganizationStructureInputCandidates({
  objective, latestInstruction, targetTypes, referenceHierarchy, summarizeTargets, sourceTopClasses, oldMiddleClasses, eligibleParents, eligibleDestinations, previousStructure,
  revisionScope = 'initial', selectedStructureNodes = [],
  profiles = REORGANIZATION_STRUCTURE_INPUT_PROFILES
}) {
  const referenceHierarchyInstruction = referenceHierarchy === true
    ? 'eligibleDestinationsに含まれる既存中間クラスを必ず照合してください。分類基準が合うクラスはexisting_middleとして構造案に含め、同じ役割の中間クラスを新設して重複させないでください。選択範囲内の既存中間クラスは常に再利用候補です。referenceHierarchyがtrueの場合は、別の上位クラス配下にあるeligibleDestinationsも再利用できます。既存中間クラスの再利用は同じ親の下ならシステムが自動で行います。既存クラスを明示して階層を変える場合は、existing_middleのpに新しい既存親ID、qに新設親カテゴリのiを指定してください。別の親の同名既存クラスは再利用・移動・改名せず維持し、新設クラス側のラベルを変えてください。'
    : '選択範囲内の既存中間クラスはeligibleDestinationsから再利用できます。選択範囲外の既存中間クラスは再利用候補に含めません。既存中間クラスの再利用は同じ親の下ならシステムが自動で行います。既存クラスを明示して階層を変える場合は、existing_middleのpに新しい既存親ID、qに新設親カテゴリのiを指定してください。別の親の同名既存クラスは再利用・移動・改名せず維持し、新設クラス側のラベルを変えてください。';
  const revisionSafetyInstruction = previousStructure?.length
    ? '構造案の修正では差分だけでなく修正後の構造案全体を返してください。変更しない既存カテゴリも省略せず、previousStructureのカテゴリを維持してください。categoriesを空配列で返してはいけません。revisionScopeがpartialの場合、未選択カテゴリの内容・親子関係・分類基準は変えず、必ず出力してください。'
    : 'categoriesを空配列で返してはいけません。対象を分類できる中間クラスを含めてください。';
  return profiles.map((profile, index) => {
    const selectedOldMiddleClasses = oldMiddleClasses.slice(0, profile.maxOldMiddleClasses).map((item) => ({
      id: item.id, label: String(item.label || '').slice(0, profile.destinationLabelLength), parentId: item.parentId || null
    }));
    const userPayload = {
      objective, latestInstruction, targetTypes, referenceHierarchy: referenceHierarchy === true,
      revisionScope,
      selectedStructureNodes: Array.isArray(selectedStructureNodes) ? selectedStructureNodes : [],
      summary: summarizeTargets({ maxExamples: profile.maxExamples, maxGroups: profile.maxGroups, maxLabelLength: profile.targetLabelLength }),
      ...(Array.isArray(previousStructure) ? { previousStructure: previousStructure.map((item) => ({
        k: item.kind, c: item.classId || null, i: item.key || null, selectionKey: item.selectionKey || null,
        n: String(item.label || '').slice(0, profile.destinationLabelLength),
        p: item.parentId || null, q: item.parentKey || null, r: String(item.criteria || '').slice(0, profile.destinationLabelLength)
      })) } : {}),
      sourceTopClasses,
      oldMiddleClasses: selectedOldMiddleClasses,
      omittedOldMiddleClassCount: Math.max(0, oldMiddleClasses.length - selectedOldMiddleClasses.length),
      // Keep every eligible parent ID so shrinking cannot silently change the allowlist.
      eligibleParents: eligibleParents.map((item) => ({
        id: item.id, label: String(item.label || '').slice(0, profile.destinationLabelLength), type: item.type, access: item.access,
        ...(item.parentId ? { parentId: item.parentId } : {})
      })),
      // Keep every eligible reuse destination ID so shrinking cannot silently change the allowlist.
      eligibleDestinations: eligibleDestinations.map((item) => ({
        id: item.id, label: String(item.label || '').slice(0, profile.destinationLabelLength), type: item.type,
        ...(item.parentId ? { parentId: item.parentId } : {})
      }))
    };
    return Object.freeze({ profileIndex: index, input: Object.freeze([
      { role: 'system', content: 'あなたはクラス再編の全体構造設計担当です。対象全体の件数・既存中間クラスごとの要約・代表例から、全バッチ共通の中間クラス構造を設計し、分類先一覧だけを返します。分類軸に明確な上位・下位関係がある場合は、中間クラスを親子にした入れ子構造として必ず表現してください。関連する下位分類を根拠なく同列に並べず、出力を短くする都合で階層を平坦化しないでください。意味上の上下関係がない分類先だけを同列にします。新設クラスの親は上位クラス・許可された既存中間クラス・別の新設中間クラスから選べます。新設同士を親子にするときは親カテゴリを先にcategoriesへ出し、iに一意な短いキーを付け、子のqに親のiを指定します。既存クラスを親にする新設ではpにeligibleParentsのID、qはnullです。existing_middleの親を変更しない場合はpとqをnullにし、明示的に親を変更する場合はpにeligibleParentsのIDまたはqに親となるnew_middleのiを指定します。previousStructureがありrevisionScopeがpartialの場合は、selectedStructureNodesのkeyとpreviousStructureのselectionKeyが一致する分類先だけを修正対象にします。選択されていない分類先・親・基準・入れ子関係は変更せず、categories全体を返す場合も前案の内容をそのまま維持してください。revisionScopeがfullの場合は、latestInstructionに沿って構造案全体を見直します。previousStructureのないinitialの場合は、対象全体の意味・分類軸・粒度から新しい構造を設計します。部分修正で新設カテゴリのキーを維持できる場合は、previousStructureのiをそのまま再利用してください。oldMiddleClassesは現在の既存中間クラスです。existing_middleとして使えるのはeligibleDestinationsにあるクラスだけです。選択範囲内に分類基準の合う既存中間クラスがあれば優先して再利用し、同じ役割の中間クラスを新設しないでください。同じ親配下ならシステムが同名クラスを自動再利用するため、existing_middleとして重複追加しないでください。別の親の既存中間クラスとラベルが衝突するnew_middleは、既存クラスを再利用・移動・改名せず、新設側のラベルを変更してください。referenceHierarchyがtrueの場合はeligibleDestinationsに含まれる参照範囲の既存中間クラスも利用できます。reference_onlyクラスは移動先または新設先の親として読むだけで、変更対象や移動元にはできません。既存クラスで受けられない分類だけ新設案にしてください。クラス名は原則として一つの概念を表す簡潔な名詞句にしてください。中点（・）で複数の同列概念を安易に並べて一つのクラスにまとめず、各語を独立して分類できる場合は別クラスに分けるか、共通概念を表す名称にしてください。中点は、慣用的に一体の概念として使われる密接な語の組に限って使えます。各分類先の分類基準は短い一文にします。個別対象の割り当ては各バッチで行います。出力キーはk=kind、c=既存classId（新設ならnull）、i=新設カテゴリの一意キー（既存ならnull）、n=中間クラス名、p=親変更しない既存カテゴリではnull、変更する既存カテゴリでは新しい既存親ID（qを使う新設親ならnull）、q=親変更する既存カテゴリでは新設親カテゴリのi（既存親ならnull）、r=短い分類基準です。説明文・選定理由・IDを追加せず、指定JSONスキーマのcategoriesだけを返してください。' },
      { role: 'system', content: referenceHierarchyInstruction },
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
