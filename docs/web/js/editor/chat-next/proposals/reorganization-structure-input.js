export const REORGANIZATION_STRUCTURE_INPUT_PROFILES = Object.freeze([
  Object.freeze({ labelLength: 160 }),
  Object.freeze({ labelLength: 100 }),
  Object.freeze({ labelLength: 60 }),
  Object.freeze({ labelLength: 32 }),
  Object.freeze({ labelLength: 16 })
]);

export function createReorganizationStructureInputCandidates({
  objective, latestInstruction, targetTypes, summarizeTargets, previousStructure,
  existingStructureContext = null,
  revisionScope = 'initial', selectedStructureNodes = [],
  profiles = REORGANIZATION_STRUCTURE_INPUT_PROFILES
}) {
  const designInstructionForProfile = (profileIndex) => {
    const full = [
      '対象クラス全体を分類できる中間クラスの構造を設計し、categoriesだけを返します。',
      '構造は入力のtargetGroupsごとに設計します。各グループの最上位カテゴリではpにそのグループのkeyを指定し、子カテゴリではpをnull、qに親カテゴリのiを指定します。',
      'targetGroups内のclustersはクラス名の類似度からローカルで作った参考グループです。各clusterのmembersには全対象名が含まれます。クラスタを正解として固定せず、分割・統合・無視して構造を判断してください。少数のクラスやクラスタに合わないクラスも省略しないでください。',
      '分類軸に意味上の上下関係がある場合は入れ子にし、関連する下位分類を根拠なく同列にしないでください。',
      existingStructureContext
        ? 'existingStructureContextは選択対象が現在属している階層と、その範囲内の既存候補です。旧構造を絶対条件にはせず、整理の参考にしてください。分類基準に合う既存中間クラスはexisting_middleとして再利用できます。選択対象外のクラスは構造案に含めないでください。'
        : '出力カテゴリはnew_middleだけにし、既存クラスIDを出力しないでください。同じ親の下で名称が既存クラスと一致した場合はアプリが自動で再利用します。',
      '各分類先に一意なi、簡潔な名詞句のn、短い分類基準rを付けてください。',
      '中点「・」は、同じ分類軸で一体として扱う密接に関連した概念の併記に限ります。独立した分類先として成立する別概念を中点で一つのクラスにまとめず、それぞれを別カテゴリに分けてください。両方を包含する上位概念で分類するのが適切な場合は、列挙せずその上位概念をクラス名にしてください。',
      '個々の対象クラスの割り当ては後段で行います。説明文やIDを追加せず、指定JSONスキーマに従ってください。'
    ];
    const compact = [
      '全対象を分類する中間クラス案をcategoriesだけで返します。構造はtargetGroupsごとに作り、最上位カテゴリのpはgroup.key、子カテゴリのqは親カテゴリiです。',
      'clustersはローカルの参考グループで、membersに全対象名があります。クラスタをそのまま分類にせず、分割・統合・無視してよく、少数や外れたクラスも省略しません。',
      '分類軸に意味の上下があれば入れ子にします。中点「・」で独立分類できる別概念を一つにまとめず、同じ分類軸で一体として扱う密接な関連概念だけを併記します。共通する上位概念が適切なら、その上位概念を名称にします。各カテゴリに一意なi、名称n、分類基準rを付けます。個別の移動先判定は後段です。',
      existingStructureContext
        ? '既存構造は参考情報です。合う既存中間クラスは再利用でき、選択対象外クラスは案に含めません。'
        : 'カテゴリはnew_middleだけにし、既存クラスIDを出力しません。'
    ];
    return (profileIndex === 0 ? full : compact).concat(existingStructureContext ? [
      '既存分類先を使う場合はcにeligibleDestinationsのID、kにexisting_middleを指定します。新設分類先はnew_middleです。',
      '最上位カテゴリのpはtargetGroupsのkey、既存中間クラスのpは親変更時のeligibleParentsのID、qは新設親カテゴリのiです。親を変えない既存中間クラスではpとqをnullにします。'
    ] : []).join('\n');
  };
  const revisionSafetyInstruction = previousStructure?.length
    ? '構造案の修正では修正後の構造案全体を返してください。revisionScopeがpartialの場合、selectedStructureNodesにないカテゴリの名称・分類基準・親子関係は維持し、省略しないでください。categoriesを空配列で返してはいけません。'
    : 'categoriesを空配列で返してはいけません。対象を分類できる中間クラスを含めてください。';
  return profiles.map((profile, index) => {
    const existingContext = existingStructureContext ? {
      sourceTopClasses: (existingStructureContext.sourceTopClasses || []).map((item) => ({
        ...item, label: String(item.label || '').slice(0, profile.labelLength)
      })),
      oldMiddleClasses: (existingStructureContext.oldMiddleClasses || []).map((item) => ({
        ...item, label: String(item.label || '').slice(0, profile.labelLength),
        examples: (item.examples || []).map((example) => ({
          type: example.type, label: String(example.label || '')
        }))
      })),
      omittedOldMiddleClassCount: 0,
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
      selectedTargets: summarizeTargets({ maxLabelLength: profile.labelLength }),
      ...(existingContext ? { existingStructureContext: existingContext } : {}),
      ...(Array.isArray(previousStructure) ? { previousStructure: previousStructure.map((item) => ({
        k: item.kind, c: item.classId || null, i: item.key || null, selectionKey: item.selectionKey || null,
        n: String(item.label || '').slice(0, profile.labelLength),
        p: item.parentId || null, q: item.parentKey || null, r: String(item.criteria || '').slice(0, profile.labelLength)
      })) } : {})
    };
    return Object.freeze({ profileIndex: index, input: Object.freeze([
      { role: 'system', content: designInstructionForProfile(index) },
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
