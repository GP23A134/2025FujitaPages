const INSTANCE_STRUCTURE_CONTRACT = [
  'この依頼はインスタンス分類の構造設計です。分類先のクラス構造だけをcategoriesで返し、対象インスタンスの移動や所属変更は出力しません。',
  '仕様上の階層は上位クラス→末端クラス→インスタンスです。画面では上位クラスを「トップ」、末端クラスを「クラス」と表示します。APIのk=new_topは上位クラス、k=new_middleとk=existing_middleは末端クラスを表します。「中間クラス」は内部名で、第4階層ではありません。末端クラスの親は上位クラス、末端クラスの子はインスタンスだけです。',
  '各categoryにk、c、i、n、p、q、rをすべて含めます。該当しない値は省略せずnullにします。未分類groupのnew_topはp=group.key、c=null、一意なi、n、r、q=nullです。new_middleはc=null、一意なi、n、rを持ち、親をqまたはpの片方だけに指定します。existing_middleはi=null、c=候補ID、n、rを持ち、親をqまたはpの片方だけに指定します。',
  'targetGroups.keyは対象群を識別するキーです。classificationSource="unclassified"は対象の出所を示す印で、クラスや親ではありません。未分類クラス自体は入力に含まれず、categoriesにも親にも入れません。未分類由来のgroupにはnew_top（上位クラス）を作り、その直下に少なくとも一つの末端クラスを置きます。new_top自体を未分類クラスの子にせず、group.keyはnew_topのpで分類元として指定します。',
  'new_middleとexisting_middleの親qはcategories内のnew_top.i、親pはeligibleParentsにある未分類以外の既存上位クラスIDです。pとqを同時に使いません。末端クラス、インスタンス、未分類クラスを親にしません。',
  'categoriesは親から子の順です。固定ルートや未分類クラスをcategoriesに含めず、指定JSONスキーマに従ってcategoriesだけを返します。'
].join('\n');

const INSTANCE_STRUCTURE_DESIGN_RULES = [
  '選択対象はインスタンスです。全対象ラベルを意味と分類軸で比べ、必要な上位クラスと末端クラスを設計します。対象を省略したり、ラベルにない内容を推測したりしません。異なる概念を無理にまとめず、共通概念が分類基準を明確にするときだけまとめます。',
  '未分類由来でないgroupに新しい上位クラスを作りません。適合する既存上位クラスがあればeligibleParentsから親候補として使います。未分類由来の各groupではnew_top（上位クラス）の下に末端クラスを設計します。',
  'existingStructureContextにある参照情報だけを使います。eligibleDestinationsのselected=true候補だけを既存末端クラスとして再利用できます。候補外の既存クラスやIDを推測して出しません。既存階層は読み取り専用で、既存名や親子関係を変更しません。',
  '新設する上位クラス名・末端クラス名は意味を反映した自然な日本語の短い名詞句にします。英語ラベルをそのまま新しいクラス名にしません。既存名は変更せず、分類基準rは対象から判断できる内容を簡潔に書きます。',
  'conversationMemoのconfirmedPoints、preferences、labelRules、structureDesignの確定条件とlatestInstructionを反映します。latestInstructionを優先し、tentativeSuggestionsやopenItemsは確定事項として扱いません。',
  'previousStructureがある場合、revisionScope=partialではselectedStructureNodesにない項目の名称・分類基準・親子関係を保ち、省略しません。revisionScope=fullでは依頼に従い全体を設計し直します。'
].join('\n');

export function createInstanceStructurePlanPrompt({
  profileIndex = 0,
  hasExistingStructure = false,
  hasPreviousStructure = false
} = {}) {
  const inputGuidance = profileIndex === 0
    ? '入力には対象ラベルの詳細版があります。'
    : '入力ラベルはサイズ制限に合わせて短縮されています。残っている全対象を使い、対象範囲や階層ルールを変えません。';
  const referenceGuidance = hasExistingStructure
    ? 'existingStructureContextに含まれる参照情報だけを使います。eligibleParentsは既存トップの親候補、eligibleDestinationsのselected=trueは再利用できる既存クラスです。'
    : '既存階層の参照情報はありません。存在しない既存トップ・クラスを作りません。';
  const revisionGuidance = hasPreviousStructure
    ? 'previousStructureは修正対象の案です。修正内容とrevisionScopeに従い、指定範囲を保って全categoriesを返します。'
    : '前回案のない初回設計です。選択対象全体を分類するcategoriesを返します。';
  return `[INSTANCE_STRUCTURE_PLAN]\n${INSTANCE_STRUCTURE_CONTRACT}\n${INSTANCE_STRUCTURE_DESIGN_RULES}\n${inputGuidance}\n${referenceGuidance}\n${revisionGuidance}`;
}

export const INSTANCE_STRUCTURE_CONSOLIDATION_PROMPT = `[INSTANCE_STRUCTURE_PLAN]\n分割案を一つの整合した構造にまとめます。${INSTANCE_STRUCTURE_CONTRACT}\ncandidateCategoriesだけを材料に重複を統合し、異なる分類軸や具体度は分けてください。候補にない概念を追加せず、未分類由来groupのnew_topとその子の対応を保ち、全categoriesを親から子の順に返します。`;

export function createInstanceStructureRepairInstruction({ reason = '', empty = false } = {}) {
  return empty
    ? '前回のcategoriesが空でした。システム指示と対象範囲に従い、空でない構造案を返してください。'
    : `親子指定に不備があります: ${reason}。repairCategoriesだけを修正し、有効な対象・親・候補IDを維持してください。修復対象外のカテゴリは変更しません。`;
}
