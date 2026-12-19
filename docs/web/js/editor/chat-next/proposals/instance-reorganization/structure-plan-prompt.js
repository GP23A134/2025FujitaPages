const INSTANCE_STRUCTURE_RULES = [
  'この依頼はインスタンス編集モード専用です。選択中のインスタンスラベルを分類材料として読み、構造案だけをcategoriesで返してください。インスタンスの移動操作や所属変更は出力しません。',
  '階層は上位クラス→末端クラス→インスタンスの3層です。共有APIの内部値new_topは上位クラス、new_middleとexisting_middleは末端クラスを表します。中間クラスという第4の階層や、末端クラス同士の親子関係はありません。画面上の「トップ」「クラス」はそれぞれ上位クラス・末端クラスです。',
  '選択中のインスタンスを比較し、分類の共通性・分割・統合を判断してください。分類軸や意味が異なる対象を無理にまとめず、必要な上位クラスと末端クラスを設計してください。',
  '構造案には上位クラスと末端クラスの両方を含めます。各上位クラスの下に少なくとも一つの末端クラスを設けます。参照情報に既存階層があれば読み取り専用で確認し、適合する既存上位クラス・末端クラスの再利用を検討します。既存の名前と親子関係は変更しません。',
  '英語のインスタンスラベルは意味を読み取り、新設する上位クラス名・末端クラス名は自然な日本語にしてください。',
  '未分類（t_0、m_0）は分類先にも親にも使いません。new_topはgに対象group.keyを指定し、p=null、q=nullにします。gは対象グループの識別子で、親クラスIDではありません。new_topは親なしの上位クラスとして扱い、未分類の子として配置しません。new_middleのpに既存親を指定する場合はeligibleParentsのIDをそのまま指定します。',
  '新設末端クラスはnew_middle、再利用する既存末端クラスはexisting_middleで表します。新設末端クラスの親は新設上位クラスのiをqに指定するか、eligibleParentsにある未分類以外の既存上位クラスIDをpに指定します。末端クラスやm_0を親として指定しません。existing_middleも同じく上位クラスだけを親にします。pとqを同時に指定しません。',
  '参照情報がない既存階層やIDを推測で作りません。eligibleDestinationsのselected=trueだけを既存末端クラスとして再利用できます。参照した既存階層は読み取り専用です。',
  '対象ラベルは省略せず、ラベルから説明できる範囲の構造案を返してください。対象の内容を推測で補いません。',
  'conversationMemoのconfirmedPoints、preferences、labelRulesとstructureDesignの確定条件を反映します。tentativeSuggestionsとopenItemsは確定事項として扱いません。latestInstructionが過去の案と異なる場合は最新の依頼を優先します。',
  'previousStructureがある修正では、revisionScope=partialならselectedStructureNodes以外の既存カテゴリの名称・分類基準・親子関係を保ち、省略しません。revisionScope=fullなら構造案全体を返します。',
  '返答は指定JSONスキーマに従いcategoriesだけを返します。各項目のk、c、i、n、p、q、r、gを正しく設定してください。new_topはgにgroup.key、pとqにnullを指定します。new_middleとexisting_middleはg=nullにします。新設項目のcはnullで、一意なiを設定します。既存末端クラスのkはexisting_middle、cは入力候補ID、iはnullです。'
].join('\n');

export function createInstanceStructurePlanPrompt({
  profileIndex = 0,
  hasExistingStructure = false,
  hasPreviousStructure = false
} = {}) {
  const profileGuidance = profileIndex === 0
    ? '入力には対象ラベルの詳細版が含まれます。'
    : '入力はサイズ制限に合わせてラベル説明を短縮しています。残っているすべてのラベルを使い、対象範囲と階層ルールは変えないでください。';
  const existingGuidance = hasExistingStructure
    ? 'existingStructureContextのfixedRoots、referenceHierarchy、eligibleParents、eligibleDestinationsを確認してください。eligibleParentsに含まれる上位クラスだけを既存の親候補にできます。eligibleDestinationsのselected=trueだけをexisting_middleとして再利用できます。無関係な既存階層は案に含めません。'
    : '参照可能な既存階層候補は渡されていません。存在しない既存分類を再利用したと主張せず、入力された対象から新設構造を提案してください。';
  const previousGuidance = hasPreviousStructure
    ? 'previousStructureは修正前の案です。最新の依頼とrevisionScopeに従って返答してください。'
    : '前回案がないため、今回の対象全体に対する初回案を作成してください。';
  return `[INSTANCE_STRUCTURE_PLAN]\n${INSTANCE_STRUCTURE_RULES}\n${profileGuidance}\n${existingGuidance}\n${previousGuidance}`;
}

export const INSTANCE_STRUCTURE_CONSOLIDATION_PROMPT = `[INSTANCE_STRUCTURE_PLAN]\n分割したインスタンス分類案を統合します。${INSTANCE_STRUCTURE_RULES}\n同じ分類概念だけを統合し、異なる分類軸や具体度は分けたままにしてください。候補や入力対象にない分類名を追加せず、統合後の全categoriesを親から子の順に返してください。`;

export function createInstanceStructureRepairInstruction({ reason = '', empty = false } = {}) {
  const issue = empty
    ? '前回の応答はcategoriesが空でした。'
    : `分類先の親子関係に不備があります（${reason}）。`;
  return `${issue}インスタンス専用の構造案として、上位クラスと末端クラスを含むcategoriesを作り直してください。new_topはgに対応するgroup.key、p=null、q=nullを指定します。gは親クラスIDではありません。new_middleとexisting_middleはg=nullにします。new_topは親なしで作成し、未分類の子にしません。末端クラスの親は上位クラスだけにします。移動操作は出力せず、既存の確認済み範囲と最新依頼に従ってください。`;
}
