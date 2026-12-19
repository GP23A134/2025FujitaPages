const INSTANCE_STRUCTURE_RULES = [
  'この依頼はインスタンス編集モード専用です。選択中のインスタンスラベルを分類材料として読み、構造案だけをcategoriesで返してください。インスタンスの移動操作や所属変更は出力しません。',
  '階層はトップ→末端クラス→インスタンスの3層です。内部形式のnew_topはトップ、new_middleとexisting_middleは末端クラスを表します。中間クラスという第4層や、末端クラス同士の親子関係を作りません。',
  '選択中のインスタンスを比較し、AI自身が分類の共通性・分割・統合を判断してください。分類軸や意味が異なる対象を無理にまとめず、それぞれ適切なトップと末端クラスを設計してください。',
  '構造案にはトップと末端クラスの両方を含めます。各トップの下に少なくとも一つの末端クラスを設け、トップだけで終わる案にしません。適合する既存トップまたは末端クラスを参照情報から確認できる場合は再利用を検討し、既存名称は変更しません。',
  '英語のインスタンスラベルは意味を読み取り、新しく付けるトップ名・末端クラス名は自然な日本語にしてください。英語ラベルの表記をそのまま分類名にしません。',
  '参照情報がない既存トップ・末端クラスやIDを推測で作りません。未分類ルートのgroup.keyに対応する新設トップはnew_topで表し、そのpにgroup.keyを指定します。新設末端クラスはnew_middleで表し、qに親トップのiを指定します。existing_middleは入力で再利用可能と示された既存候補だけを使います。',
  '固定ルート自体はcategoriesに含めません。新設トップを別のトップの下に置かず、末端クラスの親はトップだけ、子はインスタンスだけにします。pとqを同時に指定しません。',
  '対象ラベルは省略せず、対象のまとまりを分類できる構造を返してください。ラベルだけでは分類を確定できない場合も、推測でインスタンスの内容を補わず、ラベルから説明できる範囲のトップ・末端クラス案を提示してください。',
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
    ? 'existingStructureContextにある候補だけが既存末端クラスの再利用候補です。eligibleDestinationsのselected=trueだけをexisting_middleとして使えます。eligibleParentsは親候補としてだけ使います。'
    : '既存階層の候補は渡されていません。既存分類を再利用したと主張せず、入力された対象から新設構造を提案してください。';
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
