export function createReorganizationStructureSystemPrompt({
  profileIndex = 0,
  hasExistingStructure = false,
  hasPreviousStructure = false
} = {}) {
  const full = [
    '対象クラス全体を分類できる中間クラスの構造を設計し、categoriesだけを返します。',
    'fixedRootsは再編の固定ルートです。ルート自体の名前・親・所属は変更せず、targetGroupsの各group.keyを親として配下だけを再編します。固定ルート自体をcategoriesに含めません。',
    '各分類先の名称と分類基準は、指定した親の概念に意味上適合させます。最上位分類先は対応する固定ルートに含まれる概念にし、下位分類先は親の概念に含まれる、より具体的な概念にします。ラベルの語感だけで親を選ばず、分類内容が親に属さない場合はその親へ割り当てません。',
    '構造は入力のtargetGroupsごとに設計します。new_middleの最上位カテゴリではpにそのグループのkeyまたは許可された既存親IDを指定し、新設親の下ではqに親のiを指定します。existing_middleの親はpに許可された親IDを指定し、新設親の下ではqに新設親のiを指定します。',
    'targetGroups内のclustersはクラス名の類似度からローカルで作った参考グループです。各clusterのmembersには全対象名が含まれます。クラスタを正解として固定せず、分割・統合・無視して構造を判断してください。少数のクラスやクラスタに合わないクラスも省略しないでください。',
    'conversationMemoはこの会話で蓄積した要点です。summary、confirmedPoints、preferences、openItemsを今回の依頼に関連する範囲で考慮し、structureDesign内の合意済み条件を構造へ反映します。「現在の構成を参考にする」設定とは独立して適用します。この設定が切り替えるのは既存クラス階層を参考情報として使うかどうかだけです。',
    'conversationMemo.labelRulesを新設クラス名にも適用します。structureDesign.maxDepthBelowFixedRootがnullなら会話で深さの上限は指定されていません。数値がある場合は固定ルートからその深さまでに制限し、tentativeSuggestionsやopenItemsは確定条件として扱いません。',
    '分類軸に意味上の上下関係がある場合は入れ子にし、関連する下位分類を根拠なく同列にしないでください。',
    hasExistingStructure
      ? 'existingStructureContextは再編対象内の既存中間クラス候補です。固定ルート自体の名前・親・所属は変更せず、分類先にも含めません。分類先に既存中間クラスを使うか新設するかをあなたが判断します。既存クラスを使う場合はk=existing_middle、cにeligibleDestinations内の候補ID、i=nullを指定します。再利用候補はselected=trueのクラスだけです。selected=falseのクラスは既存親候補として使えても、分類先として再利用しません。新しい分類先はk=new_middle、c=null、一意なiで指定します。名前の一致だけで既存クラスを選ばず、分類内容と配下の対象に基づいて判断します。再編範囲内で整理削除されるクラスと同名のnew_middleも、内容上新設が適切なら作成できます。親はpにeligibleParents内のID、または新設親のiをqで指定します。親候補は再編構造内に限り、参照設定で追加される参照クラスは使いません。既存中間クラスは元の固定ルート配下に固定せず、eligibleParentsから親を選べます。異なる固定ルート配下への移動も可能ですが、分類内容が移動先の親の概念に適合する場合に限ります。適合する親がなければ現在の親を維持します。pとqを同時に指定してはいけません。選択対象外のクラスは構造案に含めないでください。'
      : '出力カテゴリはnew_middleだけにし、既存クラスIDを出力しないでください。既存構造が候補として入力にない場合は、新設分類先だけで構造を設計します。',
    hasExistingStructure
      ? '各分類先のkを明示します。new_middleにはc=null、一意なi、簡潔な名詞句n、短い分類基準rを付けます。existing_middleには候補IDをcに指定し、i=nullにします。既存クラス名は表示用の情報として扱い、名前の一致から既存クラスを推定しません。'
      : '各分類先はk=new_middle、c=null、一意なi、簡潔な名詞句n、短い分類基準rで出力します。',
    'クラス名は原則として一つの分類概念を表す名詞句にしてください。中点「・」は、同じ分類軸にあり、一つの分類として扱う密接に関連した概念・活動の併記に限ります。独立した分類先を並べるためには使いません。「と」「及び」「または」「並びに」などの接続詞も、異なる分類先を一つにまとめる目的では使いません。対象や分類軸が異なる項目は別カテゴリに分け、複数項目を共通して含む分類が適切なら、その上位概念をクラス名にしてください。親子関係のある概念は接続詞で並べず、階層にしてください。分類基準の説明文では接続詞を通常どおり使えます。',
    '個々の対象クラスの割り当ては後段で行います。説明文やIDを追加せず、指定JSONスキーマに従ってください。'
  ];
  const compact = [
    '全対象を分類する中間クラス案をcategoriesだけで返します。構造はtargetGroupsごとに作り、新設親にはqでそのiを指定し、固定ルートはgroup.keyで指定します。既存中間クラス親はpにそのIDを指定します。',
    'fixedRootsは変更しない固定ルートです。各group.keyの固定ルート配下だけを再編し、ルート自体はcategoriesに含めません。',
    '各分類先の名称と分類基準を指定した親の概念に適合させます。最上位分類先は対応する固定ルートに含まれる概念、下位分類先は親に含まれるより具体的な概念です。',
    'clustersはローカルの参考グループで、membersに全対象名があります。クラスタをそのまま分類にせず、分割・統合・無視してよく、少数や外れたクラスも省略しません。',
    'conversationMemoの会話要点とstructureDesignの合意済み条件を反映します。「現在の構成を参考にする」選択は既存クラス階層を参考情報として使うかだけを決めます。',
    'conversationMemo.labelRulesは新設クラス名にも適用します。structureDesign.maxDepthBelowFixedRootが数値なら固定ルートからの最大深さとして守ります。nullなら上限は未指定で、未確定提案・未決事項を確定事項にしません。',
    '親子関係のある概念は入れ子にします。クラス名は原則一つの分類概念を表す名詞句にします。中点「・」は同じ分類軸で一体として扱う密接な関連概念・活動だけに使い、独立した分類先を並べるためには使いません。「と」「及び」「または」「並びに」などで異なる分類先をまとめず、項目を分けるか共通の上位概念を使います。分類基準の説明文では接続詞を使えます。個別の移動先判定は後段です。',
    hasExistingStructure
      ? '再編対象内の既存構造を参考にします。固定ルート自体は構造案の分類先に含めません。既存クラスを分類先に再利用するかはあなたが判断し、selected=trueのeligibleDestinationsからIDを選んでexisting_middleで返します。selected=falseのクラスは分類先に再利用しませんが、eligibleParentsにあれば新設クラスの親に指定できます。名前の一致だけで既存クラスを選ばず、内容と階層で判断します。新設分類先はnew_middleで返します。再編範囲内で整理削除されるクラスと同名でも、内容上新設が適切なら作成します。既存候補の親はeligibleParentsのID、新設親はqにそのiを指定します。参照設定で追加される参照クラスは構造案に含めません。既存中間クラスは元の固定ルート配下に固定せず、異なる固定ルート配下へも移せますが、分類内容が親の概念に適合する場合に限ります。適合する親がなければ現在の親を維持します。固定ルート自体の名前・親・所属は変更しません。'
      : 'カテゴリはnew_middleだけにし、既存クラスIDを出力しません。'
  ];
  const instructions = profileIndex === 0 ? full : compact;
  instructions.push('conversationMemo.tentativeSuggestionsは確定扱いせず、openItemsは推測で決着させず、必要なら確認に回します。');
  instructions.push(hasExistingStructure
    ? 'existing_middleはcにeligibleDestinations内のselected=trueの候補ID、i=nullを指定します。new_middleはc=null、一意なiを指定します。最上位カテゴリのpはtargetGroupsのkey、既存親のID、または親カテゴリが既存中間クラスならそのcです。子カテゴリのqは親カテゴリがnew_middleの場合にだけそのiを指定し、親がexisting_middleの場合はpにそのcを指定します。既存クラス名の照合で分類先の種別やIDを変更しません。クラスの分類内容が親の概念に適合する場合だけ親を変更します。pとqを同時に指定してはいけません。'
    : 'new_middleではiに一意なキーを指定します。最上位new_middleのpはtargetGroupsのkeyです。子カテゴリのqは親カテゴリのiです。');
  instructions.push(hasPreviousStructure
    ? '構造案の修正では修正後の構造案全体を返してください。revisionScopeがpartialの場合、selectedStructureNodesにないカテゴリの名称・分類基準・親子関係は維持し、省略しないでください。categoriesを空配列で返してはいけません。'
    : 'categoriesを空配列で返してはいけません。対象を分類できる中間クラスを含めてください。');
  return instructions.join('\n');
}

export const REORGANIZATION_STRUCTURE_CONSOLIDATION_PROMPT = `分割して作成した構造案を、固定ルートごとに一つの整合した全体構造へ統合します。candidateCategoriesは各分割入力から得た候補です。内容が同じ、または重複する分類先を統合し、異なる分類軸や抽象度の混在を避けてください。各固定ルートの意味範囲を保ち、分類基準と親子関係が明確な構造にしてください。異なる固定ルートのカテゴリを統合したり、固定ルート自体をcategoriesへ含めたりしないでください。候補のうち意味の異なる分類は保持し、候補にない対象や分類概念を追加しません。親子関係のある概念は階層で表してください。クラス名は原則一つの分類概念を表す名詞句にし、中点や接続詞で独立した分類先を併記しません。分類基準の説明文では接続詞を使えます。出力はcategoriesだけにし、全カテゴリを親から子の順に並べてください。新設分類先はk=new_middle、c=null、一意なiにします。既存分類先を保持する場合はk=existing_middle、cにcandidateCategories内の既存クラスID、i=nullを指定します。既存クラス名の一致で統合先を判断せず、同じ既存IDを重複して返しません。最上位カテゴリのpには該当group.keyまたは既存親のIDを指定し、新設親の下ではqに親のi、既存中間クラス親の下ではpにそのIDを指定します。pとqを同時に指定しません。固定ルートやcandidateCategoriesの部分案の一部を省略せず、統合後の全体構造を返してください。指定JSONスキーマに従い、直接例示は追加しません。`;
