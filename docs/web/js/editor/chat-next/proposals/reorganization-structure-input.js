export const REORGANIZATION_STRUCTURE_INPUT_PROFILES = Object.freeze([
  Object.freeze({ labelLength: 160 }),
  Object.freeze({ labelLength: 100 }),
  Object.freeze({ labelLength: 60 }),
  Object.freeze({ labelLength: 32 }),
  Object.freeze({ labelLength: 16 })
]);

export function createReorganizationStructureInputCandidates({
  objective, latestInstruction, targetTypes, summarizeTargets, previousStructure,
  conversationMemo = null,
  fixedRoots = [],
  existingStructureContext = null,
  revisionScope = 'initial', selectedStructureNodes = [],
  profiles = REORGANIZATION_STRUCTURE_INPUT_PROFILES
}) {
  const designInstructionForProfile = (profileIndex) => {
    const full = [
      '対象クラス全体を分類できる中間クラスの構造を設計し、categoriesだけを返します。',
      'fixedRootsは再編の固定ルートです。ルート自体の名前・親・所属は変更せず、targetGroupsの各group.keyを親として配下だけを再編します。固定ルート自体をcategoriesに含めません。',
      '各分類先の名称と分類基準は、指定した親の概念に意味上適合させます。最上位分類先は対応する固定ルートに含まれる概念にし、下位分類先は親の概念に含まれる、より具体的な概念にします。ラベルの語感だけで親を選ばず、分類内容が親に属さない場合はその親へ割り当てません。',
      '構造は入力のtargetGroupsごとに設計します。各グループの最上位カテゴリではpにそのグループのkeyを指定し、子カテゴリではpをnull、qに親カテゴリのiを指定します。',
      'targetGroups内のclustersはクラス名の類似度からローカルで作った参考グループです。各clusterのmembersには全対象名が含まれます。クラスタを正解として固定せず、分割・統合・無視して構造を判断してください。少数のクラスやクラスタに合わないクラスも省略しないでください。',
      'conversationMemoはこの会話で蓄積した要点です。summary、confirmedPoints、preferences、openItemsを今回の依頼に関連する範囲で考慮し、structureDesign内の合意済み条件を構造へ反映します。「現在の構成を参考にする」設定とは独立して適用します。この設定が切り替えるのは既存クラス階層を参考情報として使うかどうかだけです。',
      'conversationMemo.labelRulesを新設クラス名にも適用します。structureDesign.maxDepthBelowFixedRootがnullなら会話で深さの上限は指定されていません。数値がある場合は固定ルートからその深さまでに制限し、tentativeSuggestionsやopenItemsは確定条件として扱いません。',
      '分類軸に意味上の上下関係がある場合は入れ子にし、関連する下位分類を根拠なく同列にしないでください。',
      existingStructureContext
        ? 'existingStructureContextは再編対象内の既存候補です。固定ルート自体の名前・親・所属は変更しません。existing_middleとして再利用できるのはeligibleDestinationsでselected=trueの中間クラスだけで、nがそのクラス名と一致する場合に限ります。再利用時、pとqが両方nullなら現在の親を維持し、親を変える場合はpにeligibleParentsのID、またはqに再編構造内の新設親iを指定できます。親候補は再編構造内に限り、参照設定で追加される参照クラスは使いません。既存中間クラスは元の固定ルート配下に固定せず、eligibleParentsから親を選べます。異なる固定ルート配下への移動も可能ですが、ラベルと分類内容が移動先の親の概念に適合する場合に限ります。適合する親がなければ現在の親を維持します。親子は異なる概念にし、同義語や同一概念を親子にしないでください。pとqを同時に指定してはいけません。selected=falseの既存クラスは再利用せず、新設案にも同名ラベルを使いません。選択対象外のクラスは構造案に含めないでください。'
        : '出力カテゴリはnew_middleだけにし、既存クラスIDを出力しないでください。既存クラスを再利用するのは、ユーザーが明示的に選択した中間クラスと名称nが一致する場合だけです。選択されていないクラスは再利用しません。',
      'new_middleには一意なi、existing_middleにはi=nullと既存ID cを指定します。各分類先に簡潔な名詞句のnと短い分類基準rを付けてください。',
      '中点「・」は、同じ分類軸で一体として扱う密接に関連した概念の併記に限ります。独立した分類先として成立する別概念を中点で一つのクラスにまとめず、それぞれを別カテゴリに分けてください。両方を包含する上位概念で分類するのが適切な場合は、列挙せずその上位概念をクラス名にしてください。',
      '個々の対象クラスの割り当ては後段で行います。説明文やIDを追加せず、指定JSONスキーマに従ってください。'
    ];
    const compact = [
      '全対象を分類する中間クラス案をcategoriesだけで返します。構造はtargetGroupsごとに作り、最上位カテゴリのpはgroup.key、子カテゴリのqは親カテゴリiです。',
      'fixedRootsは変更しない固定ルートです。各group.keyの固定ルート配下だけを再編し、ルート自体はcategoriesに含めません。',
      '各分類先の名称と分類基準を指定した親の概念に適合させます。最上位分類先は対応する固定ルートに含まれる概念、下位分類先は親に含まれるより具体的な概念です。',
      'clustersはローカルの参考グループで、membersに全対象名があります。クラスタをそのまま分類にせず、分割・統合・無視してよく、少数や外れたクラスも省略しません。',
      'conversationMemoの会話要点とstructureDesignの合意済み条件を反映します。「現在の構成を参考にする」選択は既存クラス階層を参考情報として使うかだけを決めます。',
      'conversationMemo.labelRulesは新設クラス名にも適用します。structureDesign.maxDepthBelowFixedRootが数値なら固定ルートからの最大深さとして守ります。nullなら上限は未指定で、未確定提案・未決事項を確定事項にしません。',
      '分類軸に意味の上下があれば入れ子にします。中点「・」で独立分類できる別概念を一つにまとめず、同じ分類軸で一体として扱う密接な関連概念だけを併記します。共通する上位概念が適切なら、その上位概念を名称にします。new_middleには一意なi、existing_middleにはi=nullと既存ID cを指定し、名称nと分類基準rを付けます。個別の移動先判定は後段です。',
      existingStructureContext
        ? '再編対象内の既存構造を参考にします。existing_middleにできるのはeligibleDestinationsのselected=trueの中間クラスだけで、名称nがそのクラス名と一致する場合に限ります。再利用時、pとqが両方nullなら現在の親を維持し、親を変える場合はeligibleParentsの既存親をp、新設親をqで指定できます。親候補は再編構造内に限り、参照設定で追加される参照クラスは使いません。既存中間クラスは元の固定ルート配下に固定せず、異なる固定ルート配下へも移せますが、ラベルと分類内容が親の概念に適合する場合に限ります。適合する親がなければ現在の親を維持します。親子は異なる概念にし、同義語や同一概念を親子にしないでください。selected=falseは再利用せず、新設案にも同名ラベルを使いません。固定ルート自体の名前・親・所属は変更しません。'
        : 'カテゴリはnew_middleだけにし、既存クラスIDを出力しません。'
    ];
    return (profileIndex === 0 ? full : compact).concat([
      'conversationMemo.tentativeSuggestionsは確定扱いせず、openItemsは推測で決着させず、必要なら確認に回します。',
      ...(existingStructureContext ? [
      'new_middleではiに一意なキーを指定します。existing_middleではiを必ずnullにし、cに既存クラスIDを指定します。最上位new_middleのpはtargetGroupsのkeyです。既存中間クラスを再利用する場合、親を変えないならpとqをnull、eligibleParentsの既存親へ移すならpにそのID、新設親へ移すならqに親new_middleのiを指定します。eligibleParentsは再編構造内のクラスに限り、既存中間クラスは異なる固定ルート配下にも移せます。親子は異なる概念とし、クラスのラベルと分類内容が親の概念に適合する場合だけ親を変更します。pとqを同時に指定してはいけません。',
      ] : [])
    ]).join('\n');
  };
  const revisionSafetyInstruction = previousStructure?.length
    ? '構造案の修正では修正後の構造案全体を返してください。revisionScopeがpartialの場合、selectedStructureNodesにないカテゴリの名称・分類基準・親子関係は維持し、省略しないでください。categoriesを空配列で返してはいけません。'
    : 'categoriesを空配列で返してはいけません。対象を分類できる中間クラスを含めてください。';
  return profiles.map((profile, index) => {
    const existingContext = existingStructureContext ? {
      fixedRoots: (existingStructureContext.fixedRoots || []).map((item) => ({
        ...item, label: String(item.label || '').slice(0, profile.labelLength)
      })),
      oldMiddleClasses: (existingStructureContext.oldMiddleClasses || []).map((item) => ({
        ...item, label: String(item.label || '').slice(0, profile.labelLength),
        examples: (item.examples || []).map((example) => ({
          type: example.type, label: String(example.label || '').slice(0, profile.labelLength)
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
      objective, latestInstruction, conversationMemo, targetTypes, revisionScope, fixedRoots,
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
