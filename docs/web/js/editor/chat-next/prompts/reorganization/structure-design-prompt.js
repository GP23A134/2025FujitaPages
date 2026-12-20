export function createReorganizationStructureSystemPrompt({
  profileIndex = 0,
  hasExistingStructure = false,
  hasPreviousStructure = false,
  directTopInstanceDestinations = false
} = {}) {
  if (directTopInstanceDestinations) {
    const instanceInstructions = [
      'これはインスタンス編集モード専用の構造設計です。選択中インスタンスのラベルを分類し、トップとクラスの構造案だけをcategoriesで返します。インスタンスの移動先や所属変更は出力しません。',
      '階層はトップ→クラス→インスタンスです。共有形式のnew_topはトップ、new_middleとexisting_middleはクラスを表します。第4階層の中間クラスはありません。クラスを入れ子にせず、トップの下にクラス、クラスの下にインスタンスを置きます。',
      'fixedRootsは選択対象の由来を示す情報です。未分類ルート自体をカテゴリや親として出力しません。各targetGroupを個別に処理し、未分類ルートに対応する新設トップのpにはgroup.keyを指定します。新設トップはq=nullです。',
      '選択対象ラベルの意味を読み取り、複数の対象をまとめる分類概念があるか検討してから構造を決めます。共通概念が明確ならトップにまとめ、その下へ異なるクラスを配置します。共通概念がない対象は無理にまとめません。各トップの下には必要なクラスを置き、トップだけで終わる案にしません。',
      '英語ラベルも意味を解釈し、新設するトップ名とクラス名は自然な日本語にします。既存構造が入力された場合は参考情報として扱い、内容が適合する既存クラスだけを再利用します。既存クラスの名前やIDを変更しません。',
      hasExistingStructure
        ? 'existingStructureContextとeligibleDestinationsを確認してください。再利用できるのはselected=trueの候補だけで、再利用時はk=existing_middle、cに候補ID、i=nullを指定します。親は許可された既存親をpに、または新設トップをqに指定します。名前が似ているだけで既存クラスを選びません.'
        : '既存階層の候補が入力されていない場合、既存クラスIDを作らず、新設トップとクラスだけを提案します.',
      '新設項目にはk=new_topまたはnew_middle、c=null、一意なi、簡潔な名詞句n、短い分類基準rを指定します。トップにはpで対応するgroup.keyを指定しq=nullとします。トップ直下の新設クラスにはqで親トップのiを指定しp=nullとします。pとqを同時に指定しません。',
      hasPreviousStructure
        ? '構造案の修正では修正後の全体を返します。revisionScopeがpartialならselectedStructureNodesにない項目の名称・基準・親子関係を維持し、省略しません。'
        : 'categoriesを空にせず、選択対象を分類するトップと、その下のクラスを含めます。',
      '分類基準は対象ラベルの具体的な共通点を短く示します。独立した分類を一つのクラス名に詰め込まず、親子関係は構造で表します。クラス名・件数・既存IDを推測せず、指定JSONスキーマに従ってcategoriesだけを返します.'
    ];
    return `[INSTANCE_STRUCTURE_PLAN]\n${instanceInstructions.join('\n')}`;
  }
  const unclassifiedRootInstruction = directTopInstanceDestinations
    ? 'fixedRootsにisUnclassified=trueのルートがある場合、そのルートを新設分類先の親にせず、親なしnew_topを作ってpに対応するgroup.keyを指定し、q=nullにします。インスタンス編集モードではnew_topをインスタンスの直接の移動先にできますが、構造案にはnew_topの下にnew_middle（クラス）も含めます。'
    : 'fixedRootsにisUnclassified=trueのルートがある場合、そのルートを新設分類先の親にしてはいけません。そのルートの対象には、親なしのnew_topを一つ以上作り、new_topのpに対応するgroup.keyを指定します。その配下のnew_middleはqにnew_topのiを指定します。new_topは新しい上位クラスです。';
  const full = [
    '対象クラス全体を分類できる上位クラス・中間クラスの構造を設計し、categoriesだけを返します。上位クラスの新設は未分類ルートを再編するときだけ許可します。',
    directTopInstanceDestinations
      ? 'fixedRootsは対象群の由来を示す参照情報です。group.keyは対象群を識別するキーであり、親クラスIDではありません。未分類ルート自体をcategoriesや親として出力しません。'
      : 'fixedRootsは再編の固定ルートです。ルート自体の名前・親・所属は変更せず、targetGroupsの各group.keyを親として配下だけを再編します。固定ルート自体をcategoriesに含めません。',
    unclassifiedRootInstruction,
    '各分類先の名称と分類基準は、指定した親の概念に意味上適合させます。最上位分類先は対応する固定ルートに含まれる概念にし、下位分類先は親の概念に含まれる、より具体的な概念にします。ラベルの語感だけで親を選ばず、分類内容が親に属さない場合はその親へ割り当てません。',
    directTopInstanceDestinations
      ? '構造は入力のtargetGroupsごとに設計します。未分類ルートではnew_topのpにそのgroup.keyを指定し、qはnullにします。インスタンス編集モードではトップ（new_top）と末端クラス（new_middle）の両方を設計し、new_middleをqでトップの下に置きます。'
      : '構造は入力のtargetGroupsごとに設計します。未分類ルート以外ではnew_middleの最上位カテゴリのpにそのグループkeyまたは許可された既存親IDを指定します。未分類ルートではnew_topだけがpにそのgroup.keyを指定でき、new_middleは必ずqにnew_topのiを指定します。existing_middleの親はpに許可された親IDを指定し、新設親の下ではqに新設親のiを指定します。',
    'targetGroups内のclustersはクラス名の類似度からローカルで作った参考グループです。各clusterのmembersには全対象名が含まれます。クラスタを正解として固定せず、分割・統合・無視して構造を判断してください。少数のクラスやクラスタに合わないクラスも省略しないでください。',
    'conversationMemoはこの会話で蓄積した要点です。summary、confirmedPoints、preferences、openItemsを今回の依頼に関連する範囲で考慮し、structureDesign内の合意済み条件を構造へ反映します。「現在の構成を参考にする」設定とは独立して適用します。この設定が切り替えるのは既存クラス階層を参考情報として使うかどうかだけです。',
    'conversationMemo.labelRulesを新設クラス名にも適用します。structureDesign.maxDepthBelowFixedRootがnullなら会話で深さの上限は指定されていません。数値がある場合は固定ルートからその深さまでに制限し、tentativeSuggestionsやopenItemsは確定条件として扱いません。',
    '分類軸に意味上の上下関係がある場合は入れ子にし、関連する下位分類を根拠なく同列にしないでください。',
    hasExistingStructure
      ? 'existingStructureContextは再編対象内の既存中間クラス候補です。固定ルート自体の名前・親・所属は変更せず、分類先にも含めません。分類先に既存中間クラスを使うか新設するかをあなたが判断します。既存クラスを使う場合はk=existing_middle、cにeligibleDestinations内の候補ID、i=nullを指定します。再利用候補はselected=trueのクラスだけです。selected=falseのクラスは既存親候補として使えても、分類先として再利用しません。通常の新しい分類先はk=new_middle、未分類ルートの親はk=new_top、いずれもc=nullと一意なiで指定します。名前の一致だけで既存クラスを選ばず、分類内容と配下の対象に基づいて判断します。再編範囲内で整理削除されるクラスと同名のnew_middleも、内容上新設が適切なら作成できます。親はpにeligibleParents内のID、または新設親のiをqで指定します。未分類ルートの対象にはnew_topを作り、未分類配下の既存中間クラスを再利用する場合もnew_topの下へ移動します。親候補は再編構造内に限り、参照設定で追加される参照クラスは使いません。既存中間クラスは元の固定ルート配下に固定せず、eligibleParentsから親を選べます。異なる固定ルート配下への移動も可能ですが、分類内容が移動先の親の概念に適合する場合に限ります。適合する親がなければ現在の親を維持します。pとqを同時に指定してはいけません。選択対象外のクラスは構造案に含めないでください。'
      : directTopInstanceDestinations
        ? '未分類インスタンスにはnew_topを直接の分類先として提案できます。必要な下位分類だけnew_middleとして追加します。'
        : '通常の出力カテゴリはnew_middleだけにし、既存クラスIDを出力しません。未分類ルートを再編する場合に限りnew_topを追加し、その配下に分類先を作ります。既存構造が候補として入力にない場合は、新設分類先だけで構造を設計します。',
    hasExistingStructure
      ? '各分類先のkを明示します。new_topとnew_middleにはc=null、一意なi、簡潔な名詞句n、短い分類基準rを付けます。existing_middleには候補IDをcに指定し、i=nullにします。既存クラス名は表示用の情報として扱い、名前の一致から既存クラスを推定しません。'
      : directTopInstanceDestinations
        ? '未分類インスタンスの直接分類先はnew_topとして、c=null、一意なi、簡潔な名詞句n、短い分類基準rで出力します。'
        : '各分類先はnew_middle、未分類ルートの親はnew_topとして、c=null、一意なi、簡潔な名詞句n、短い分類基準rで出力します。',
    'クラス名は原則として一つの分類概念を表す名詞句にしてください。中点「・」は、同じ分類軸にあり、一つの分類として扱う密接に関連した概念・活動の併記に限ります。独立した分類先を並べるためには使いません。「と」「及び」「または」「並びに」などの接続詞も、異なる分類先を一つにまとめる目的では使いません。対象や分類軸が異なる項目は別カテゴリに分け、複数項目を共通して含む分類が適切なら、その上位概念をクラス名にしてください。親子関係のある概念は接続詞で並べず、階層にしてください。分類基準の説明文では接続詞を通常どおり使えます。',
    '個々の対象クラスの割り当ては後段で行います。説明文やIDを追加せず、指定JSONスキーマに従ってください。'
  ];
  const compact = [
    directTopInstanceDestinations
      ? '未分類インスタンスを分類する上位クラス案をcategoriesだけで返します。構造はtargetGroupsごとに作り、new_topのpに対応するgroup.keyを指定し、qはnullにします。'
      : '全対象を分類する中間クラス案をcategoriesだけで返します。構造はtargetGroupsごとに作り、新設親にはqでそのiを指定し、固定ルートはgroup.keyで指定します。既存中間クラス親はpにそのIDを指定します。',
    'fixedRootsは変更しない固定ルートです。各group.keyの固定ルート配下だけを再編し、ルート自体はcategoriesに含めません。',
    directTopInstanceDestinations
      ? 'fixedRootsにisUnclassified=trueのルートがある場合、そのルートの対象にはpに対応するgroup.keyを指定し、q=nullとしたnew_topを作ります。new_topはインスタンスの移動先として直接使えます。'
      : 'fixedRootsにisUnclassified=trueのルートがある場合、そのルートを新設分類先の親にしてはいけません。対応するgroup.keyをpに指定した親なしnew_topを作り、分類先のnew_middleはqでnew_topに所属させます。',
    '各分類先の名称と分類基準を指定した親の概念に適合させます。最上位分類先は対応する固定ルートに含まれる概念、下位分類先は親に含まれるより具体的な概念です。',
    'clustersはローカルの参考グループで、membersに全対象名があります。クラスタをそのまま分類にせず、分割・統合・無視してよく、少数や外れたクラスも省略しません。',
    'conversationMemoの会話要点とstructureDesignの合意済み条件を反映します。「現在の構成を参考にする」選択は既存クラス階層を参考情報として使うかだけを決めます。',
    'conversationMemo.labelRulesは新設クラス名にも適用します。structureDesign.maxDepthBelowFixedRootが数値なら固定ルートからの最大深さとして守ります。nullなら上限は未指定で、未確定提案・未決事項を確定事項にしません。',
    '親子関係のある概念は入れ子にします。クラス名は原則一つの分類概念を表す名詞句にします。中点「・」は同じ分類軸で一体として扱う密接な関連概念・活動だけに使い、独立した分類先を並べるためには使いません。「と」「及び」「または」「並びに」などで異なる分類先をまとめず、項目を分けるか共通の上位概念を使います。分類基準の説明文では接続詞を使えます。個別の移動先判定は後段です。',
    hasExistingStructure
      ? '再編対象内の既存構造を参考にします。固定ルート自体は構造案の分類先に含めません。既存クラスを分類先に再利用するかはあなたが判断し、selected=trueのeligibleDestinationsからIDを選んでexisting_middleで返します。selected=falseのクラスは分類先に再利用しませんが、eligibleParentsにあれば新設クラスの親に指定できます。名前の一致だけで既存クラスを選ばず、内容と階層で判断します。通常の新設分類先はnew_middle、未分類ルートにはnew_topを作ります。未分類配下の既存中間クラスを再利用する場合もnew_topの下へ移動します。既存候補の親はeligibleParentsのID、新設親はqにそのiを指定します。参照設定で追加される参照クラスは構造案に含めません。既存中間クラスは元の固定ルート配下に固定せず、異なる固定ルート配下へも移せますが、分類内容が親の概念に適合する場合に限ります。適合する親がなければ現在の親を維持します。固定ルート自体の名前・親・所属は変更しません。'
      : directTopInstanceDestinations
        ? '未分類インスタンスにはnew_topを直接の分類先として提案できます。既存クラスIDを出力しません。'
        : '通常カテゴリはnew_middleだけにし、未分類ルートの対象に限りnew_topを追加します。既存クラスIDを出力しません。'
  ];
  const instructions = profileIndex === 0 ? full : compact;
  if (directTopInstanceDestinations) {
    instructions.push('インスタンス編集モードでは、選択中インスタンスのラベルからトップ（上位クラス）と末端クラス（内部名new_middle、画面表記はクラス）の両方を提案してください。各トップの下に少なくとも一つの末端クラスを置き、末端クラスを省略してトップだけにしてはいけません。分類軸が異なるものは無理に統合せず、それぞれトップと末端クラスの組を設計してください。階層はトップ→クラス→インスタンスまでです。new_middle（クラス）はトップの直下だけに置き、別のクラスの親にしてはいけません。各クラスの子はインスタンスだけです。英語のインスタンスラベルも意味を読み取り、新設するトップ名・クラス名は自然な日本語にしてください。英語ラベルをそのまま新しい分類名にせず、既存のトップ・クラスを再利用する場合は名前を変えないでください。');
    instructions.push('最終的な構造案を返す前に、提案する末端クラス同士、および上位クラス同士をそれぞれ比較し、意味の共通概念でまとめられるか検討します。複数の末端クラスを一つの上位クラスにまとめると分類基準が明確になる場合は、その上位クラスをnew_topとして追加し、該当する末端クラスをその直下に配置します。複数の上位クラスが同じ概念を共有し、その共通概念の下に置くことで分類が明確になる場合は、共通概念をnew_topとして作り、個別の上位クラスの名称と基準を保ったnew_middleへ置き換えて、その直下に配置します。最終categoriesには、トップとその下の末端クラスを含めます。共通概念がないもの、分類軸や具体度が異なるものは無理にまとめず、それぞれ独立した上位クラスと末端クラスの組として残します。末端クラス同士を親子にしてはいけません。');
  }
  instructions.push(directTopInstanceDestinations
    ? '未分類インスタンスの移動先としてnew_topを直接使えるのは、依頼がトップへの直接移動を求めた場合だけです。構造案には各new_topの下にnew_middleを含めます。new_topを使うのはfixedRootsにisUnclassified=trueのルートがある場合だけです。'
    : 'new_topを使うのはfixedRootsにisUnclassified=trueのルートがある場合だけです。未分類ルート配下の再編では、new_middleを未分類の親に直接つけず、new_topを新設してその下に分類先を配置します。他の固定ルートでは従来どおり上位クラスを増やしません。');
  instructions.push('conversationMemo.tentativeSuggestionsは確定扱いせず、openItemsは推測で決着させず、必要なら確認に回します。');
  instructions.push(hasExistingStructure
      ? (directTopInstanceDestinations
        ? 'existing_middleはcにeligibleDestinations内のselected=trueの候補ID、i=nullを指定します。new_topとnew_middleはc=null、一意なiを指定します。未分類ルートの対象にはnew_topを作り、gにtargetGroupsの対応key、p=null、q=nullを指定します。new_middleをnew_topの下に置く場合はqにそのiを指定します。既存クラス名の照合で分類先の種別やIDを変更しません。pとqを同時に指定してはいけません。'
        : 'existing_middleはcにeligibleDestinations内のselected=trueの候補ID、i=nullを指定します。new_topとnew_middleはc=null、一意なiを指定します。未分類ルートの対象にはnew_topを作り、pにtargetGroupsの対応key、q=nullを指定します。new_top以外の最上位分類先のpはtargetGroupsのkeyまたは許可された既存親IDです。new_middleをnew_topの下に置く場合はqにそのiを指定します。既存クラス名の照合で分類先の種別やIDを変更しません。pとqを同時に指定してはいけません。')
    : directTopInstanceDestinations
      ? 'new_topとnew_middleではiに一意なキーを指定します。未分類ルートの場合にだけnew_topのgにtargetGroupsの対応keyを指定し、p=null、q=nullにします。その下のnew_middleはqにnew_topのiを指定します。'
      : 'new_topとnew_middleではiに一意なキーを指定します。未分類ルートの場合にだけnew_topのpにtargetGroupsの対応keyを指定し、その下のnew_middleはqにnew_topのiを指定します。');
  instructions.push(hasPreviousStructure
    ? '構造案の修正では修正後の構造案全体を返してください。revisionScopeがpartialの場合、selectedStructureNodesにないカテゴリの名称・分類基準・親子関係は維持し、省略しないでください。categoriesを空配列で返してはいけません。'
    : directTopInstanceDestinations
      ? 'categoriesを空配列で返してはいけません。選択中のインスタンスラベルから提案するトップ（new_top）と、その下の末端クラス（new_middleまたは適合するexisting_middle）を含めてください。'
      : 'categoriesを空配列で返してはいけません。対象を分類できる中間クラスを含め、未分類ルートの場合はその親となる上位クラスも含めてください。');
  if (directTopInstanceDestinations) {
    const instancePrompt = instructions.join('\n')
      .replaceAll('上位クラス', 'トップ')
      .replaceAll('末端クラス', 'クラス')
      .replaceAll('中間クラス', 'クラス');
    return `[INSTANCE_STRUCTURE_PLAN]\n${instancePrompt}\nインスタンス編集モードの階層はトップ→クラス→インスタンスの3種類だけです。共有形式のnew_topはトップ、new_middleとexisting_middleはクラスを表す内部名です。第4の階層として中間クラスを追加してはいけません。クラスの親はトップ、クラスの子はインスタンスだけにしてください。元データのインスタンスラベルが英語でも、新設するトップ名・クラス名は意味を日本語にまとめて自然な日本語にしてください。既存のトップ・クラスを再利用する場合は名前を変更しないでください。`;
  }
  return instructions.join('\n');
}

export const REORGANIZATION_STRUCTURE_CONSOLIDATION_PROMPT = `分割して作成した構造案を、固定ルートごとに一つの整合した全体構造へ統合します。candidateCategoriesは各分割入力から得た候補です。内容が同じ、または重複する分類先を統合し、異なる分類軸や抽象度の混在を避けてください。各固定ルートの意味範囲を保ち、分類基準と親子関係が明確な構造にしてください。異なる固定ルートのカテゴリを統合したり、固定ルート自体をcategoriesへ含めたりしないでください。fixedRootsにisUnclassified=trueのルートがある場合、そのルートを分類先の親にせず、対応するgroup.keyをpにした親なしnew_topを作り、new_middleをそのnew_topの下に置きます。候補のうち意味の異なる分類は保持し、候補にない対象や分類概念を追加しません。親子関係のある概念は階層で表してください。クラス名は原則一つの分類概念を表す名詞句にし、中点や接続詞で独立した分類先を併記しません。分類基準の説明文では接続詞を使えます。出力はcategoriesだけにし、全カテゴリを親から子の順に並べてください。新設上位クラスはk=new_top、c=null、一意なi、pに対応するgroup.key、q=nullを指定します。新設中間クラスはk=new_middle、c=null、一意なiにします。既存分類先を保持する場合はk=existing_middle、cにcandidateCategories内の既存クラスID、i=nullを指定します。既存クラス名の一致で統合先を判断せず、同じ既存IDを重複して返しません。最上位カテゴリのpには該当group.keyまたは既存親のIDを指定し、新設親の下ではqに親のi、既存中間クラス親の下ではpにそのIDを指定します。pとqを同時に指定しません。固定ルートやcandidateCategoriesの部分案の一部を省略せず、統合後の全体構造を返してください。指定JSONスキーマに従い、直接例示は追加しません。`;
