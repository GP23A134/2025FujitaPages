const INSTANCE_STRUCTURE_RULES = [
  'この依頼はインスタンス編集モード専用です。選択中のインスタンスラベルを分類材料として読み、構造案だけをcategoriesで返してください。インスタンスの移動操作や所属変更は出力しません。',
  'このモードの階層は上位クラス→末端クラス→インスタンスの3層です。内部type=topは上位クラス、type=middleは末端クラス、type=classはインスタンスを表します。new_topは上位クラス、new_middleとexisting_middleは末端クラスです。「中間クラス」という第4層や末端クラス同士の親子関係を作りません。画面上の「トップ」「クラス」はそれぞれ上位クラス・末端クラスを指します。',
  '選択中のインスタンスを比較し、AI自身が分類の共通性・分割・統合を判断してください。分類軸や意味が異なる対象を無理にまとめず、それぞれ適切なトップと末端クラスを設計してください。',
  '構造案には上位クラスと末端クラスの両方を含めます。各上位クラスの下に少なくとも一つの末端クラスを設け、上位クラスだけで終わる案にしません。参照情報に既存階層があれば読み取り専用の参考情報として確認し、適合する既存末端クラスを案に示して再利用を検討します。既存の名前・親子関係は変更しません。',
  '英語のインスタンスラベルは意味を読み取り、新しく付ける上位クラス名・末端クラス名は自然な日本語にしてください。英語ラベルの表記をそのまま分類名にしません。',
  '参照情報がない既存階層やIDを推測で作りません。参照階層は読み取り専用で表示・比較し、適合する既存上位クラスはeligibleParentsにあるIDを使って親として示せますが、その既存階層自体を変更しません。未分類（t_0）は分類先・親に使いません。未分類ルートのgroup.keyに対応する新設上位クラスはnew_topで表し、そのpにgroup.keyを指定します。新設末端クラスはnew_middleで表し、qに新設親のi、既存上位クラスを親にする場合はpにそのIDを指定します。existing_middleは入力で再利用可能と示された既存末端クラスだけを使います。',
  '固定ルート自体はcategoriesに含めません。新設上位クラスを別の上位クラスの下に置かず、末端クラスの親は上位クラスだけ、子はインスタンスだけにします。pとqを同時に指定しません。',
  '対象ラベルは省略せず、対象のまとまりを分類できる構造を返してください。ラベルだけでは分類を確定できない場合も、推測でインスタンスの内容を補わず、ラベルから説明できる範囲の上位クラス・末端クラス案を提示してください。',
  'conversationMemoのconfirmedPoints、preferences、labelRulesとstructureDesignの確定条件を反映します。tentativeSuggestionsとopenItemsは確定事項として扱いません。latestInstructionが過去の案と異なる場合は最新の依頼を優先します。',
  'previousStructureがある修正では、revisionScope=partialならselectedStructureNodes以外の既存カテゴリの名称・分類基準・親子関係を保ち、省略しません。revisionScope=fullなら最新の依頼に基づき構造案全体を返します。',
  '返答は指定JSONスキーマに従い、categoriesだけを返します。各カテゴリのk、c、i、n、p、q、rを正しく設定してください。新設カテゴリのcはnull、一意なiを設定します。既存末端クラスのkはexisting_middle、cは入力された候補ID、iはnullです。'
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
    ? 'existingStructureContextに渡されたfixedRoots、referenceHierarchy、eligibleParents、eligibleDestinationsを既存階層の参考情報として確認してください。referenceHierarchyに含める範囲は参照スイッチの許可範囲に限ります。eligibleDestinationsのselected=trueだけをexisting_middleとして再利用でき、eligibleParentsは既存上位クラスを含む親候補として使えます。適合する既存上位クラスは末端クラスの親として示し、対象と無関係な既存階層は分類案に混ぜません。参照した既存階層は読み取り専用で、改名・移動・削除しません。'
    : '参照可能な既存階層候補は渡されていません。存在しない既存分類を再利用したと主張せず、入力された対象から新設構造を提案してください。';
  const previousGuidance = hasPreviousStructure
    ? 'previousStructureは修正前の案です。最新の依頼とrevisionScopeに従って返答してください。'
    : '前回案がないため、今回の対象全体に対する初回案を作成してください。';
  return `[INSTANCE_STRUCTURE_PLAN]\n${INSTANCE_STRUCTURE_RULES}\n${profileGuidance}\n${existingGuidance}\n${previousGuidance}`;
}

export const INSTANCE_STRUCTURE_CONSOLIDATION_PROMPT = `[INSTANCE_STRUCTURE_PLAN]\n分割して得たインスタンス分類案を、固定ルートごとに統合します。${INSTANCE_STRUCTURE_RULES}\n候補categoriesを比較して同じ分類概念だけを統合し、異なる分類軸や具体度は分けたままにしてください。候補や入力対象にない分類名を追加せず、既存IDも推測しません。統合後の全categoriesを親から子の順に返してください。`;

export function createInstanceStructureRepairInstruction({ reason = '', empty = false } = {}) {
  const issue = empty
    ? '前回の応答はcategoriesが空でした。'
    : `分類先の親子関係に不備があります（${reason}）。`;
  return `${issue}インスタンス専用の構造案として、対象ラベルからトップと末端クラスの両方を含むcategoriesを作り直してください。各トップの下に少なくとも一つの末端クラスを置きます。移動操作は出力せず、上記のインスタンス専用ルールをすべて守ってください。previousStructureがある場合は最新依頼とrevisionScopeに従い、categoriesを省略しないでください。`;
}
