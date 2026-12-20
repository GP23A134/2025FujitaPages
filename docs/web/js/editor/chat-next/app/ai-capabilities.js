import { DISCUSSION_SYSTEM_PROMPT, PROPOSAL_SYSTEM_PROMPT } from '../prompts/discussion/discussion-prompt.js?v=20261216-conversation-draft-bridge-v1';
import { PROPOSAL_RESPONSE_SCHEMA } from '../proposals/proposal-schema.js?v=20261207-compact-output-v2';
import { validateProposalResponse, createProposalValidationFailure } from '../proposals/proposal-contract.js?v=20261215-response-json-diagnostics-v1';
import { clusterEquivalentMoveTargets, expandClusteredMoveResponse } from '../proposals/move-target-clustering.js?v=20261210-exact-move-clusters-v1';
import { connectAlternativeGroups } from '../proposals/alternative-groups.js?v=20261204-target-coverage-v1';
import { groupValidatedMovesByParent, mapBatchesConcurrent, splitTargetIds, TARGET_BATCH_SIZE } from '../proposals/proposal-batching.js?v=20261207-shared-batch-size-v1';
import { generateProposalWithSingleRepair } from '../proposals/generate-with-repair.js?v=20261215-response-json-diagnostics-v1';
import { stageDesignProposals } from '../proposals/staged-reorganization.js?v=20261216-ai-structure-reuse-v2';
import { createReorganizationFeedback, getReorganizationSignature, MAX_REORGANIZATION_REVISIONS } from '../proposals/reorganization-loop.js?v=20261207-structure-iteration-v1';
import { createReorganizationPages, mergeReorganizationPageResults, resolveUnresolvedStructureTargets, summarizeReorganizationPage, verifyPageCoverage } from '../proposals/paged-reorganization.js?v=20261216-ai-structure-reuse-v2';
import { expandCompactProposalOperations } from '../proposals/compact-proposal-operations.js?v=20261208-reorg-missing-judgments-v2';
import { runScopedAgentLoop } from '../agent/scoped-agent-loop.js?v=20261216-format-tool-results-v1';
import { createScopedClassTools } from '../retrieval/scoped-class-tools.js?v=20261207-scoped-search-v1';
import { createReorganizationStructureInputCandidates } from '../proposals/reorganization-structure-input.js?v=20261221-no-g-v1';
import { buildInstanceUpperClassParents, isInstanceReorganizationPlan, isInstanceTerminalParent, isUnclassifiedInstanceTop } from '../proposals/instance-reorganization/structure-plan.js?v=20261221-instance-reorganization-v2';
import { reorganizationStructureSummary } from '../proposals/reorganization-structure-summary.js?v=20261218-class-audit-v1';
import { RESPONSE_FORMAT_TOOLS, executeResponseFormatTool } from '../conversation/response-format-tools.js?v=20261216-response-format-tools-v1';
import { requestReorganizationStructurePlan } from '../proposals/request-reorganization-structure-plan.js?v=20261221-no-g-v1';
import { applyDirectStructureLabelOverrides, applyDirectStructurePlanLabelOverrides, resetDraftNewStructureCategories, getNewStructureCategoryIdentityError } from '../proposals/reorganization-structure-category-validation.js?v=20261221-no-g-v1';
import { completeFixedReorganizationProposals } from '../proposals/fixed-reorganization-proposals.js?v=20261220-unclassified-parent-v6';
import { rebaseFixedReorganizationPageResults } from '../proposals/rebase-fixed-reorganization-page-results.js?v=20261209-reorg-label-rebase-v1';
import { stageReorganizationProposals, attachStructureProposalDependencies, groupReorganizationReviewProposals, prepareReviewableReorganizationProposals } from '../proposals/reorganization-proposal-staging.js?v=20261220-unclassified-parent-v6';
import { buildPagedReorganizationCheckpoint } from '../work/paged-reorganization-checkpoint.js?v=20261218-class-audit-v1';
import { createReorganizationPageRunner } from '../work/run-reorganization-page.js?v=20261220-unclassified-parent-v6';
import { createClassAuditInventory, updateClassAuditInventory, verifyClassAuditInventory } from '../proposals/class-audit.js?v=20261218-class-audit-v1';
import { isReorganizationDiagnosticsEnabled, recordReorganizationPerformanceValues, reportReorganizationMeasurement, startReorganizationMeasurement } from '../work/reorganization-performance-metrics.js?v=20261209-dev3-reorganization-diagnostics-v2';
import { applyReorganizationReasons, buildReorganizationReasonGroups, createReorganizationReasonBatches, parseReorganizationReasons } from '../proposals/reorganization-reason-generation.js?v=20261216-ai-structure-reuse-v2';

const MAX_PROPOSAL_REQUEST_BYTES = 250_000;
const REORGANIZATION_PAGE_CONCURRENCY = 4;
const INSTANCE_REORGANIZATION_STRUCTURE_CONTRACT = 'instance-upper-terminal-v1';
const SCOPED_SEARCH_GUIDANCE = [
  'クラス名から候補を探すときはsearch_classes_by_nameを使ってください。検索結果は今回の参照範囲内に限られ、最大20件です。totalAvailableが返却件数より大きい場合は、残り件数を利用者に伝え、検索語を変えて無制限に繰り返さないでください。',
  '依頼が選択中クラスのサブクラス・配下の評価を求める場合、scope.selectedClassesのIDとラベルを選択対象の確定情報として扱い、そのIDを起点にread_hierarchy_indexまたはread_direct_childrenで親子関係を確認し、typeのtop・middle・classごとに分類して評価してください。名前検索の一致だけで子孫と判断せず、parentIdでつながる項目だけを配下に含めます。C番号は現在のスナップショット内だけで有効なので、会話履歴や別の検索・作業で見たC番号と比較しないでください。'
].join('\n');
const INSTANCE_DISCUSSION_SYSTEM_PROMPT = `あなたはインスタンス編集モードの相談・説明担当です。現在の選択範囲、取得済みデータ、会話状態を根拠に質問へ答えてください。階層はトップ→クラス→インスタンスで、内部type=top/middle/classはそれぞれトップ/クラス/インスタンスです。クラスを入れ子にはできません。通常のクラス階層編集モードの用語や規則を適用しないでください。現在の階層・件数・所属は会話履歴から推測せず、必要な場合だけ読み取りツールで確認します。提案・合意・未適用案・適用済み作業を区別し、利用者が相談しているだけなら変更作業を開始しません。英語の依頼には英語、日本語の依頼には日本語で答えます。取得していない事実やツール結果を作りません。`;
const INSTANCE_PROPOSAL_SYSTEM_PROMPT = `あなたはインスタンス編集モード専用の変更案作成担当です。依頼と読み取りツールの結果を使い、指定JSONスキーマに従ってプレビュー用の提案を返してください。階層はトップ→クラス→インスタンスで、内部type=top/middle/classはそれぞれトップ/クラス/インスタンスです。クラスの入れ子は禁止です。通常のクラス階層編集モード向けの上位・中間・末端クラス規則は流用しません。

入力のoperationTypes、scope.editableClasses、読み取り結果、conversationMemo、作業中の確認回答だけを根拠にします。scope.editableClassesは[id,label,type,parentId]の一覧です。IDで対象を照合し、type=classの対象をインスタンスとして扱います。会話履歴から現在のラベル・所属・件数を推測せず、選択範囲や取得結果の事実を使います。reference_onlyの項目は読み取り専用です。選択対象と変更範囲を増やしません。

親子関係の確認が必要な場合はread_hierarchy_index、read_direct_children、read_class_detailsを使い、同じ情報を返す呼び出しを繰り返しません。名前の一致だけで親子関係を判断しません。

操作はoperationTypesにあるものだけ提案します。移動は許可された場合だけ行い、移動先は入力された候補または承認済み構造案の仮IDに限ります。構造案だけの依頼ではインスタンスの移動を出しません。インスタンスのIDとラベルは変更せず、所属関係だけを提案します。追加・改名・削除は明示的に許可された場合だけにします。

operationsは短縮形式の配列です。移動は["m",対象ID,移動先ID]、追加は["a","top"または"middle",仮ID,名称,親ID]、改名は["r",対象ID,新名称]、削除は["d",対象ID]、中間項目の上位化は["p",対象ID]です。トップの親IDは"-"、既存親は取得済みID、新設親は"@"+仮IDで指定します。順序と引数を守り、スキーマにない操作や取得していないIDを作りません。

移動を含む依頼ではeditableClassesの全対象を一度ずつ、移動・unchanged・holdのいずれかに判定します。移動対象はoperationsに含め、unchangedIdsやholdsには重ねません。unchangedIdsには現在の所属が適切な対象IDだけを入れます。根拠のある移動先候補を一つでも示せる対象は、適合性に不確実さがあっても移動案を出し、その不確実さをuncertaintiesとmessageに明記します。holdは根拠のある移動先を一つも挙げられない対象だけに使い、短い理由を添えます。個別対象を保留にしても、判断できる他の対象の提案を続けます。移動を含まない依頼ではtargetReviewsを空にします。

structureMode=designの場合、対象全体に対する分類構造の十分性をstructureAssessmentで評価します。構造変更で改善できる不足がある場合だけneedsRevision=trueとし、影響する対象IDをaffectedTargetIdsに入れます。個別対象の情報不足だけでtrueにしません。design以外はneedsRevision=false、affectedTargetIds=[]にします。確認が必要な場合はquestionsに作業全体を左右する条件だけを記載し、質問が残る間は移動判定を返しません。

提案を作る場合はproposalsへまとめます。各提案の操作は100件以内、titleは60文字以内、summaryは100文字以内、reasonと各uncertaintiesは120文字以内です。proposalGroupingがdestination_parent_threshold_5の場合は、同じ親への移動をまとめ、5件未満のグループは独立した提案にしません。異なる親への移動を一つの提案に混ぜず、100操作を超える場合は依存を保って分割します。alternativeGroupsは本当に選択肢となる複数案がある場合だけ使います。各質問は最大5件、選択肢は最大4件です。

messageは120文字以内で、確認できた事実と提案の方向を短く説明し、空の提案なら作れなかった理由を述べます。未適用・一部適用・適用済みを混同せず、未適用案を適用済みと言いません。操作内容と説明を一致させます。個別インスタンスレコードの内容は取得できないため、ラベルと所属を超える説明を作りません。英語ラベルも意味を読み取り、新設するトップ名・クラス名は自然な日本語にします。既存名称は変えません。返答文は依頼の主な言語に合わせます。`;
const INSTANCE_REORGANIZATION_PAGE_SYSTEM_PROMPT = `このページは、利用者が確認したトップ・クラス構造案と移動先候補に沿って、選択中インスタンスの移動先を判定します。階層はトップ→クラス→インスタンスです。内部type=topはトップ、middleはクラス、classはインスタンスです。クラスの入れ子は禁止です。targetsの各idとlabelは同じインスタンスを示します。destinationsにあるIDだけを移動先に使い、構造案に含まれる新設トップ・クラスも指定された仮IDで利用できます。構造案を変更せず、追加・改名・削除・親変更を提案しません。参照候補は読み取り専用です。現状維持や移動先が判断できない場合は指定の判定形式で返し、対象外を含めません。英語ラベルも意味を解釈して分類しますが、構造案の名称は変更しません。`;
const INSTANCE_REORGANIZATION_PAGE_CONTEXT_PROMPT = 'インスタンス編集モード専用の注意: new_topはトップ、new_middleとexisting_middleはクラスです。未分類ルート自体を移動先や親にせず、new_topまたはその下のクラスを候補にします。クラスを親とするクラス移動は出力しません。';
const REORGANIZATION_PLAN_SCHEMA = Object.freeze({
  type: 'object', additionalProperties: false,
  properties: {
    categories: { type: 'array', maxItems: 100, items: {
      type: 'object', additionalProperties: false,
      properties: {
        k: { type: 'string', enum: ['existing_middle', 'new_middle', 'new_top'] },
        c: { type: ['string', 'null'] }, i: { type: ['string', 'null'], maxLength: 40 },
        n: { type: 'string', maxLength: 80 }, p: { type: ['string', 'null'] },
        q: { type: ['string', 'null'], maxLength: 40 }, r: { type: 'string', maxLength: 80 }
      },
      required: ['k', 'c', 'i', 'n', 'p', 'q', 'r']
    } }
  },
  required: ['categories']
});
const REORGANIZATION_HOLD_REASONS = Object.freeze({
  no_matching_category: '確定済みの分類先に該当するものがありません。',
  ambiguous_target: '対象名だけでは分類先を判断できません。'
});
const sameIdSets = (left, right) => Array.isArray(left) && Array.isArray(right)
  && [...left].sort().join('\n') === [...right].sort().join('\n');

function summarizeWorkOutcome({ targetCount, targetReviews = [], proposals = [], blockedCount = 0, unprocessedCount = 0, rationale = '', structureApplied = false }) {
  const counts = { move: 0, unchanged: 0, hold: 0, unprocessed: 0 };
  targetReviews.forEach((review) => {
    if (Object.hasOwn(counts, review.disposition)) counts[review.disposition] += 1;
  });
  const operations = proposals.flatMap((item) => item.operations || item.proposal?.operations || []);
  const additions = operations.filter((operation) => operation.type === 'addClass').length;
  const moves = operations.filter((operation) => operation.type === 'moveClass').length;
  const lines = [];
  if (proposals.length) {
    lines.push(structureApplied
      ? `構造案は適用済みです。移動案を${proposals.length}件作成しました（移動操作${moves}件）。移動操作はまだ適用していません。`
      : `適用前の変更案を${proposals.length}件作成しました（移動操作${moves}件、新設クラス${additions}件）。データはまだ変更していません。`);
  } else if (structureApplied) {
    lines.push('構造案は適用済みです。対象の移動案はありませんでした。');
  } else if (blockedCount || unprocessedCount) {
    lines.push('安全確認または未処理の対象が残っています。');
  } else {
    lines.push('変更案はありませんでした。');
  }
  if (rationale) lines.push(rationale);
  if (targetReviews.length) {
    lines.push(`対象${targetCount}件：移動判定${counts.move}件、現状維持${counts.unchanged}件、保留${counts.hold}件、未処理${Math.max(counts.unprocessed, unprocessedCount)}件。`);
    const cleanupMoveCount = targetReviews.filter((review) => review.cleanupDestinationId).length;
    if (cleanupMoveCount) lines.push(`現状維持・保留のうち${cleanupMoveCount}件を上位クラスへ整理移動します。`);
    if (counts.hold) lines.push('判断材料が足りない対象は、無理に移動先を決めず保留にしています。');
  }
  if (blockedCount) lines.push(`安全確認で${blockedCount}件を除外しました。除外分はプレビューに含めていません。`);
  return lines.join('\n');
}

function readGeneratedOutcomeSummary(responseText) {
  try {
    const value = JSON.parse(responseText);
    const summary = typeof value?.overallSummary === 'string' ? value.overallSummary.trim() : '';
    return summary.length >= 20 && summary.length <= 240 ? summary : '';
  } catch {
    return '';
  }
}

const extractText = (response) => response?.output?.flatMap((item) => item.content || [])
  .filter((item) => item.type === 'output_text')
  .map((item) => typeof item.text === 'string' ? item.text : '')
  .join('');

function structuredResponseDiagnostics(response, outputText, { pageNumber = null, evaluationPass = null } = {}) {
  return {
    kind: 'invalid_structured_output',
    ...(Number.isSafeInteger(pageNumber) ? { pageNumber } : {}),
    ...(Number.isSafeInteger(evaluationPass) ? { evaluationPass } : {}),
    responseStatus: typeof response?.status === 'string' ? response.status : 'unknown',
    incompleteReason: typeof response?.incomplete_details?.reason === 'string'
      ? response.incomplete_details.reason : null,
    outputItems: (Array.isArray(response?.output) ? response.output : []).map((item) => ({
      type: typeof item?.type === 'string' ? item.type : 'unknown',
      ...(typeof item?.role === 'string' ? { role: item.role } : {}),
      contentTypes: (Array.isArray(item?.content) ? item.content : [])
        .map((content) => typeof content?.type === 'string' ? content.type : 'unknown')
    })),
    outputTextLength: outputText.length,
    outputText
  };
}
const PROPOSAL_OUTPUT_RULES = `会話と作業範囲
- scope.editableClassesは各要素が[id,名称,種類,現在の親IDまたはnull]の配列です。IDで対象を照合し、名称・種類・親IDで判定してください。
- 確認質問への回答履歴を指示として考慮します。継続作業では、確認された条件だけを更新し、元の目的と保存済み編集対象を縮小しません。「AIの判断で進めて」は合意済みの対象範囲を維持します。reorganizationFeedbackがある再評価では、固定済みのscopeと前回結果を使い、階層読み取りツールを再実行しません。
- 全件の再分類を求められた場合は、合意した分類軸で対象全体を扱います。根拠なく一部を未整理として残しません。

移動・再編の対象判定
- targetReviewsは {"unchangedIds":[対象ID,...],"holds":[[対象ID,短い理由],...]} の形式です。move対象はoperationsから判定されるため一覧に重ねて出しません。unchangedにはIDだけを入れ、holdにはIDと短い理由を入れます。各対象を一度だけ判定し、漏らしません。
- proposalGroupingがdestination_parent_threshold_5の場合、同じ親クラスへの移動をまとめ、移動先の親クラスごとに分けます。異なる親への移動を同じ提案に混在させません。
- 1親への移動が100件を超える場合は、その親の提案だけを複数に分け、各提案を100操作以内にします。異なる親の移動は混ぜません。
- 処理単位で渡された場合は、その単位のeditableClassesだけを判定し、他単位の対象を推測・重複提案しません。
- moveは根拠のある既存移動先候補を挙げられるクラスです。適合性が微妙でも候補として提案し、不確実性を該当proposalのuncertaintiesとmessageに明記します。候補が複数なら、比較可能な代替案として示します。
- unchangedは現在の配置が適切だと判断できたクラスだけに使います。unchangedIdsにはIDだけを入れ、個別理由は出力しません。
- holdは根拠のある移動先候補を一つも挙げられない場合に限り、理由を必ず記載します。個別クラスがholdでも、判断できる他のクラスの提案を続けます。
- moveには対応する移動操作を含め、unchangedとholdには移動操作を含めません。全対象を判定し、holdの理由だけを短く記載します。
- move操作を含む依頼では、再編を含めeditableClassesの全対象を判定します。moveを含まない依頼ではtargetReviewsを空配列にします。
- structureModeがdesignの場合は、全対象の分類後に構造の十分性を評価します。共通する分類不足があり、構造変更で改善できる場合だけstructureAssessment.needsRevision=trueとし、再判定が必要な対象IDをaffectedTargetIdsに列挙します。構造不足がない場合や、個別対象の情報不足だけの場合はfalseと空配列にします。理由は短く具体的にします。reorganizationFeedbackがある場合は前案の構造と指摘された対象を見直し、全対象の完全な改訂案を返します。design以外はfalseと空配列を返します。

質問と説明
- 個別クラスの不確実性だけで質問して全体を止めません。分類軸や選択範囲など、作業全体を左右し安全な提案に必要な条件だけquestionsで確認します。確認質問が残る場合はtargetReviewsを空配列にします。
- messageは口語のです・ます調で、確認した事実と提案内容を説明します。移動候補の不確実性は隠さず、確定した事実のように表現しません。unchangedやholdの件数・理由・現状維持は説明せず、アプリのtargetReviews集計に任せます。判定結果と食い違う説明をしません。
- 利用者向けの説明に不透明なクラスID（C123など）を含めず、クラス名で説明します。内部の検証・修復・再生成の経緯は説明しません。
- messageはページごとに120文字以内の短い全体説明にし、対象ごとの理由を繰り返しません。対象の説明は移動先グループごとのreasonと必要なhold理由にまとめます。
- titleは60文字以内、summaryは100文字以内、reasonは120文字以内、uncertaintiesは各120文字以内にします。確認に必要な情報を保ち、同じ説明を繰り返しません。

提案の制約
- 1提案の操作は100件までです。超える場合は依存操作を分割せず、独立した提案に分けて対象を漏らしません。
- 1提案の質問は最大5件、各質問の選択肢は最大4件です。個別インスタンスの内容、結合操作、スキーマにない操作は扱いません。適用済みとは言わず、提案だけを返します。

操作の短縮表現
- operationsの各要素はオブジェクトではなく、文字列だけの配列です。
- 移動: ["m", 対象ID, 移動先ID]。移動先が新規追加クラスなら "@" + 仮ID。
- 中間クラスの上位化: ["p", 対象ID]。
- 中間または上位クラスの削除: ["d", 対象ID]。
- クラス追加: ["a", "top"または"middle", 仮ID, クラス名, 親ID]。上位クラスの親IDは "-"、新規追加クラスの親IDは "@" + 仮ID。
- クラス名変更: ["r", 対象ID, 新しい名前]。
- 対象IDと既存の移動先IDには、取得済み情報にあるIDをそのまま使います。コードと引数の順序を守り、他の表現を混ぜません。
- moveの対象IDは必ず移動操作に含め、unchangedIdsには含めません。holdsには移動操作の対象を含めません。`;

const REORGANIZATION_PAGE_SYSTEM_PROMPT = `このページはユーザーが確認・承認した全体再編構造案と移動先候補に沿って移動先を判定します。入力のreorganizationPlanStatusはreadyです。判定を先送りしたり、承認済み構造案の確認後に決めるという理由で保留したりしてはいけません。入力はobjective、reorganizationPlanStatus、targets=[{id,label,type,currentParent?}]、destinations=[{kind,classId?,tempId?,destinationId,label,parentDestinationId?,criteria?,type?}]、excludedCategories=[{label,criteria,reason}]、excludedOldMiddleIds、allowedOperationsです。各対象オブジェクト内でidとlabelは同じクラスを指します。currentParentは対象の現在の親クラスの読み取り専用情報です。再編では現状維持を使わず、移動先を判断できない場合だけ保留にします。保留対象は最終プレビューで先祖の上位クラスへ移動します。kind=new_middleまたはexisting_middleの候補は今回の全体プレビューに含める構造案で、中間クラスの親子関係を含みます。kind=reference_destinationの候補は参照範囲にある既存クラスで、移動先としてだけ使えます。参照先は構造案に含めず、追加・改名・削除・親変更・移動を提案してはいけません。移動先にはdestinationsにあるdestinationIdだけを使います。現在の親クラスも、destinationsに含まれていれば移動先として指定できます。新設中間クラスは元データ上まだ存在しませんが、計画上の移動先です。指定されたdestinationId（新設先は@付き仮ID）をそのまま使えば、アプリが構造追加と関連移動を一つのプレビューに組み立てます。追加操作は出力せず、新設先への移動でも構造案にあるdestinationIdを使ってください。存在しないことを理由に保留してはいけません。destinations内の構造案の確定済みラベル・分類基準と参照先の既存ラベル・親子関係に沿って分類します。excludedCategoriesは親クラスの許可範囲など安全確認で構造案から除外した分類先です。その分類先が適切な対象は、別の無関係な分類先へ振り替えず保留にします。IDは入力内の値をそのまま使います。

出力形式
- 指定されたJSONスキーマを守ります。移動案はproposals配列に入れ、各proposalのoperationsに短縮操作を入れます。
- proposal.reasonは必須項目ですが、ここでは必ず「理由は判定後に作成します。」と返します。理由文は全ページの判定・移動先の集約後に別工程で作成します。
- 移動操作は["m",対象ID,destinationId]です。destinationIdはdestinationsからそのまま使います。新設クラスのdestinationIdは"@"+tempIdです。
- クラス追加操作は出力しません。確定したdestinationsから、必要な追加操作はアプリが構成します。
- allowedOperationsにmove_target_classがある場合だけ対象クラスの移動操作を出せます。
- 移動先はdestinationsにある分類先だけです。各proposalは移動先を一つにし、異なる移動先を同じproposalに混ぜません。各proposalの操作数は100件以内です。

対象判定
- targetsの各IDを必ず一度だけ、移動または保留にします。現状維持は使わないでください。移動対象はoperationsに含め、保留はtargetReviews.holdsに[ID,理由コード]を入れます。理由コードはno_matching_category、ambiguous_targetのいずれかだけです。自然文や独自の理由コードを返さず、移動対象をholdsに重ねません。
- 返すIDはtargetsのIDと完全一致させます。対象判定を返せないIDを推測・改変しません。
- 既存中間クラスは再編時に廃止・削除しません。currentParentにある既存の場所も維持でき、destinationsにある既存中間クラスも分類先として使えます。新しい分類先が必要な対象だけ移動します。
- 新設カテゴリへ移す場合は、destinationsに示されたdestinationIdを移動先に指定します。クラス追加操作は返しません。
- 共通する分類不足が見つかった場合だけstructureAssessment.needsRevisionをtrueにし、影響対象IDを示します。個別対象の不確実性だけで構造見直しを要求しません。
- message、title、summary、reason、uncertaintiesは簡潔にし、同じ説明を繰り返しません。質問は作業全体の方針が未確定の場合だけ使います。`;

function requireText(response) {
  const text = extractText(response);
  if (typeof text !== 'string' || !text.trim()) throw new Error('AIから回答を受け取れませんでした。');
  return text.trim();
}

function localizeReferences(response, context) {
  const value = JSON.parse(JSON.stringify(response));
  const labelsByOpaqueId = new Map((context.context?.classes || []).map(({ id, label }) => [id, label]));
  const targetReviews = [];
  const unknownTargetReviewIds = [];
  const outOfSelectionReviewIds = [];
  const duplicateTargetReviewIds = [];
  const rawTargetReviewCount = Array.isArray(value.targetReviews) ? value.targetReviews.length : 0;
  const editableIds = new Set(context.editableIds || []);
  const seenTargetIds = new Set();
  const localizeText = (text) => typeof text === 'string'
    ? text.replace(/\bC\d+\b/gu, (id) => labelsByOpaqueId.get(id) || id)
    : text;
  value.message = localizeText(value.message);
  for (const review of Array.isArray(value.targetReviews) ? value.targetReviews : []) {
    if (!review || typeof review !== 'object' || typeof review.targetId !== 'string') continue;
    const id = context.localIdByOpaqueId.get(review.targetId);
    if (!id) {
      unknownTargetReviewIds.push(review.targetId);
      continue;
    }
    if (!editableIds.has(id)) {
      outOfSelectionReviewIds.push(review.targetId);
      continue;
    }
    if (seenTargetIds.has(id)) {
      duplicateTargetReviewIds.push(review.targetId);
      continue;
    }
    seenTargetIds.add(id);
    review.targetId = id;
    review.reason = localizeText(review.reason);
    targetReviews.push(review);
  }
  for (const proposal of Array.isArray(value.proposals) ? value.proposals : []) {
    if (!proposal || typeof proposal !== 'object') continue;
    for (const key of ['title', 'summary', 'reason']) proposal[key] = localizeText(proposal[key]);
    if (Array.isArray(proposal.uncertainties)) proposal.uncertainties = proposal.uncertainties.map(localizeText);
    if (Array.isArray(proposal.questions)) {
      proposal.questions.forEach((question) => {
        if (!question || typeof question !== 'object') return;
        question.text = localizeText(question.text);
        if (Array.isArray(question.options)) question.options.forEach((option) => {
          if (option && typeof option === 'object') option.label = localizeText(option.label);
        });
      });
    }
    for (const operation of Array.isArray(proposal.operations) ? proposal.operations : []) {
      if (!operation || typeof operation !== 'object') continue;
      for (const key of ['target', 'newParent']) {
        const ref = operation[key];
        if (ref?.kind === 'existing_class') {
          const id = context.localIdByOpaqueId.get(ref.classId);
          if (id) ref.classId = id;
        }
      }
    }
  }
  value.targetReviews = targetReviews;
  if (value.structureAssessment && Array.isArray(value.structureAssessment.affectedTargetIds)) {
    value.structureAssessment.affectedTargetIds = value.structureAssessment.affectedTargetIds.map((opaqueId) =>
      context.localIdByOpaqueId.get(opaqueId) || opaqueId);
  }
  const omittedReviewCount = unknownTargetReviewIds.length + outOfSelectionReviewIds.length + duplicateTargetReviewIds.length;
  const reviewMappingMetrics = {
    returnedReviewCount: rawTargetReviewCount,
    matchedReviewCount: targetReviews.length,
    unknownIdCount: unknownTargetReviewIds.length,
    outOfSelectionCount: outOfSelectionReviewIds.length,
    duplicateIdCount: duplicateTargetReviewIds.length,
    omittedReviewCount
  };
  return value;
}

function createAgentSnapshot(editorContext, scopeSnapshot, expandedScopeSnapshot) {
  const base = expandedScopeSnapshot || scopeSnapshot;
  if (!base) return null;
  if (typeof editorContext.createSnapshot !== 'function') return base;
  const snapshot = editorContext.createSnapshot({
    message: '',
    selectedIds: base.editableIds || [],
    explicitlySelectedIds: base.scope?.explicitlySelectedIds || [],
    referenceHierarchy: base.context?.referenceHierarchy === true,
    includeDescendants: true,
    targetTypes: base.targetTypes,
    additionalReferenceIds: base.referenceIds
  });
  if (snapshot.fingerprint !== base.fingerprint || editorContext.getFingerprint() !== snapshot.fingerprint) {
    const error = new Error('調査中にクラス階層が変わりました。最新状態で依頼し直してください。');
    error.code = 'stale_scope';
    throw error;
  }
  return snapshot;
}

function agentScopeSummary(snapshot) {
  const classes = snapshot?.context?.classes || [];
  return {
    referenceHierarchy: snapshot?.context?.referenceHierarchy === true,
    selectedClasses: classes.filter((item) => item.access === 'editable').map(({ id, label, type, parentId, descendantTargetCount }) => ({
      id, label, type,
      ...(parentId ? { parentId } : {}),
      ...(Number.isSafeInteger(descendantTargetCount) ? { descendantTargetCount } : {})
    })),
    referenceDataAvailable: classes.some((item) => item.access === 'reference_only')
  };
}

function proposalScopeSummary(snapshot) {
  const classes = snapshot?.context?.classes || [];
  return {
    referenceHierarchy: snapshot?.context?.referenceHierarchy === true,
    editableClasses: classes.filter((item) => item.access === 'editable')
      .map(({ id, label, type, parentId }) => [id, String(label || ''), type, parentId || null]),
    referenceDataAvailable: classes.some((item) => item.access === 'reference_only')
  };
}

function presentStructurePlanForSnapshot(plan, snapshot) {
  if (!plan || !snapshot) return plan;
  const temporaryIds = new Set((plan.additions || []).map((item) => item.temporaryId));
  const opaque = (id) => snapshot.opaqueIdByLocalId?.get(id) || (temporaryIds.has(id) ? id : null);
  return {
    categories: (plan.categories || []).filter((item) => item.kind !== 'new_top' || window.appMode === 'instance').map((item) => [
      item.kind,
      item.classId ? opaque(item.classId) : null,
      item.tempId,
      item.label,
      item.parentId ? opaque(item.parentId) : null,
      item.criteria
    ]),
    excludedOldMiddleIds: (plan.excludedOldMiddleIds || []).map(opaque).filter(Boolean)
  };
}

function createReadTools(editorContext, snapshot) {
  const scopedTools = createScopedClassTools({ editorContext, snapshot });
  return scopedTools;
}

function normalizeDiscussionFormatting(message) {
  return String(message || '').split('\n').map((line) => {
    const heading = line.match(/^(\s*)[-*+]\s+\*{1,2}([^*\n]+)\*{1,2}\s*$/u);
    if (heading) return `${heading[1]}**${heading[2].trim()}**`;
    return line.replace(/^(\s*[-+]\s+)\*([^*\n]+)\*\*(\s*)$/u, '$1**$2**$3');
  }).join('\n');
}

export function createAiCapabilities({ client, getApiRequestConfig, editorContext, getCurrentDataHash }) {
  async function respond({ conversationState, message, plan, signal, scopeSnapshot, expandedScopeSnapshot }) {
    if (plan.dataNeeds.instanceContext === 'instance_content') {
      return { status: 'responded', message: '個別インスタンスの内容は安全な画面APIから取得できないため回答できません。クラス名や階層についてなら回答できます。' };
    }
    if (!expandedScopeSnapshot && plan.scopeNeeds?.referenceBeyondSelection) {
      return { status: 'responded', message: '選択範囲外の階層を参照する必要があります。上位・中間クラスの参照スイッチをONにするか、対象クラスを選択して依頼してください。' };
    }
    let agentSnapshot;
    try { agentSnapshot = createAgentSnapshot(editorContext, scopeSnapshot, expandedScopeSnapshot); }
    catch (error) {
      if (error?.code === 'stale_scope') return { status: 'stale', message: error.message };
      throw error;
    }
    const scopedTools = createReadTools(editorContext, agentSnapshot);
    const config = getApiRequestConfig();
    const recentMessages = (conversationState.relevantMessages || [])
      .filter((item) => !(item?.role === 'user' && item.text?.trim() === message.trim()))
      .slice(-6);
    try {
      const result = await runScopedAgentLoop({
        client, apiKey: config.apiKey, model: config.model, signal, diagnosticTaskLabel: '相談への回答',
        input: [
          { role: 'system', content: window.appMode === 'instance'
            ? INSTANCE_DISCUSSION_SYSTEM_PROMPT
            : `${DISCUSSION_SYSTEM_PROMPT}\n\n${SCOPED_SEARCH_GUIDANCE}` },
          { role: 'system', content: 'currentDraftは作業中の変更案、latestCompletedWorkは直近の完了済み作業です。applicationStateとproposalStatusesを確認し、提案・合意・部分適用・適用済みを混同しないでください。' },
          { role: 'system', content: '見やすさが上がる場合は応答形式ツールを必要に応じて使ってください。比較・分類対応はformat_comparison_table、論点整理はformat_grouped_points、順序のある手順はformat_steps、判断と未決事項の整理はformat_decision_summaryを選べます。単純な質問では使わず、情報量に合わせて形式を選び、同じ内容を繰り返さないでください。見出しは「**良い点**」のように太字の独立行にし、箇条書きの中へ入れないでください。太字は必ず「**見出し**」のように開始・終了を対にしてください。箇条書きには「- 」だけを使ってください。ツール結果を最終回答として使い、決定済み事項と未決事項を混ぜないでください。' },
          { role: 'user', content: JSON.stringify({
            message, taskType: plan.taskType, summary: conversationState.aiSummary || '',
            conversationMemo: conversationState.conversationMemo || null,
            currentDraft: conversationState.activeWork?.draftContext || null,
            latestCompletedWork: conversationState.latestCompletedWork || null,
            currentDataVersion: agentSnapshot?.scope?.dataVersion || '',
            recentMessages, scope: agentScopeSummary(agentSnapshot), request: plan.summary
          }) }
        ],
        tools: [...scopedTools.definitions, ...RESPONSE_FORMAT_TOOLS],
        executeTool: (name, args, context) => RESPONSE_FORMAT_TOOLS.some((tool) => tool.name === name)
          ? { formattedResponse: executeResponseFormatTool(name, args) }
          : scopedTools.execute(name, args, context),
        maxOutputTokens: config.maxOutputTokens
      });
      if (agentSnapshot && editorContext.getFingerprint() !== agentSnapshot.fingerprint) {
        return { status: 'stale', message: '回答を作成している間にクラス階層が変わりました。最新状態で依頼し直してください。' };
      }
      return { status: 'responded', message: normalizeDiscussionFormatting(requireText(result.response)) };
    } catch (error) {
      if (error?.code === 'stale_scope') return { status: 'stale', message: error.message };
      throw error;
    }
  }

  async function searchClasses({ query, uiSnapshot, signal }) {
    let snapshot;
    try { snapshot = createAgentSnapshot(editorContext, uiSnapshot?.scopeSnapshot, uiSnapshot?.expandedScopeSnapshot); }
    catch (error) {
      if (error?.code === 'stale_scope') return { ok: false, code: 'stale_scope', message: error.message };
      throw error;
    }
    if (!snapshot) return { ok: false, code: 'out_of_scope', message: '参照範囲がないため検索できません。' };
    const scopedTools = createReadTools(editorContext, snapshot);
    return scopedTools.execute('search_classes_by_name', { query }, { signal });
  }

  async function buildProposalInUnit({ work, plan, message, signal, workContext, onProgress, includeTargetReviewSummary = true, deferDesignStaging = false, structureInstructionsOverride = null }) {
    const unitStartedAt = Date.now();
    const requestMetrics = { apiCalls: 0, retries: 0, requestBytes: 0, largestRequestBytes: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, usageReportedCalls: 0, requestElapsedMs: 0 };
    const lastTimedRequestMetrics = { apiCalls: 0, retries: 0, requestBytes: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    if (workContext.scopeIsStale) return { status: 'stale', checkpoint: { scope: work.scope || null } };
    let snapshot;
    try { snapshot = createAgentSnapshot(editorContext, workContext.scopeSnapshot, workContext.expandedScopeSnapshot); }
    catch (error) {
      if (error?.code === 'stale_scope') return { status: 'stale', checkpoint: { scope: work.scope || null }, message: error.message };
      throw error;
    }
    if (!snapshot?.editableIds?.length) return { status: 'awaiting_user', pendingInteraction: { question: '変更対象を選択してから、もう一度依頼してください。', options: [] } };
    if (plan.scopeNeeds?.changeBeyondSelection) return { status: 'awaiting_user', pendingInteraction: { question: '選択範囲を超える変更が必要です。対象を選び直して、範囲を明示して依頼してください。', options: [] } };
    if (plan.scopeNeeds?.referenceBeyondSelection && !snapshot.context.referenceHierarchy) return { status: 'awaiting_user', pendingInteraction: { question: '選択範囲外のクラス参照が必要です。上位・中間クラスの参照スイッチをONにしてから依頼してください。', options: [] } };
    if (plan.dataNeeds?.instanceContext === 'instance_content') return {
      status: 'unsupported',
      unsupportedParts: ['個別インスタンスの内容を必要とする操作は現在扱えません。クラス階層の構造変更案は、個別インスタンス情報なしで作成してください。']
    };
    if (editorContext.getFingerprint() !== snapshot.fingerprint) {
      return { status: 'stale', checkpoint: { scope: work.scope || null } };
    }
    const config = getApiRequestConfig();
    const scopedTools = createReadTools(editorContext, snapshot);
    const structureMode = work.structureMode || plan.structureMode || 'existing';
    const reorganizationStyle = work.reorganizationStyle || plan.reorganizationStyle || 'not_applicable';
    const moveOperationTypes = ['move_target_class', 'move_middle_class', 'move_top_class'];
    const moveOnlyRequest = plan.effectiveOperations.length > 0
      && plan.effectiveOperations.every((operation) => moveOperationTypes.includes(operation));
    const moveWithClassAddition = plan.effectiveOperations.some((operation) => moveOperationTypes.includes(operation))
      && plan.effectiveOperations.some((operation) => ['add_top_class', 'add_middle_class'].includes(operation));
    const conversationMemoForProposal = work.conversationMemo ? {
      summary: String(work.conversationMemo.summary || '').slice(0, 240),
      confirmedPoints: (work.conversationMemo.confirmedPoints || []).slice(0, 4).map((item) => String(item).slice(0, 120)),
      preferences: (work.conversationMemo.preferences || []).slice(0, 2).map((item) => String(item).slice(0, 100)),
      ...(plan.effectiveOperations.some((operation) => ['rename_top_class', 'rename_middle_class', 'rename_target_class'].includes(operation))
        ? { labelRules: (work.conversationMemo.labelRules || []).slice(0, 4).map((item) => String(item).slice(0, 100)) } : {})
    } : null;
    const moveTargetClusters = moveOnlyRequest
      ? clusterEquivalentMoveTargets(proposalScopeSummary(snapshot).editableClasses)
      : null;
    const fixedStructureInstructions = workContext.reorganizationStructurePlan
      ? structureMode === 'existing'
          ? `通常移動の候補固定段階です。fixedReorganizationStructure.categoriesは[kind,classId,tempId,label,parentId,criteria]の配列です。移動先は既存候補だけにし、既存構造を変える追加・改名・削除は提案しません。各対象をmove・unchanged・holdに判定し、候補外のIDや名称を作らないでください。holdsにだけ短い理由を付けます。`
        : workContext.reorganizationSecondPass
          ? `再編の二回目の判定です。初回で移動先を決められなかった対象だけを、確定済み構造案と参照先をまとめたdestinationsから再判定してください。移動先にはdestinations内のIDだけを使い、構造案の新設クラスを使う場合は指定されたdestinationIdを使います。対象はmoveまたはholdに判定し、現状維持は使いません。holdsには規定の短い理由コードを付けます。`
        : `再編の移動判定段階です。destinationsには構造案の分類先と参照範囲にある読み取り専用の移動先候補をまとめています。移動先はこの一覧だけから選びます。kind=new_middleなら同じtempId・label・parentIdの追加操作を移動操作と同じ提案に含めます。新設移動先に新設親がある場合は親から子の順に、移動先までの新設カテゴリをすべて追加します。kind=reference_destinationのクラスは移動先としてだけ使い、構造案に含めたり変更したりしません。既存中間クラスの追加・改名・削除・親変更や、一覧にない移動先は提案しません。現状維持と保留はAIの分類判断として返し、移動操作を作りません。再編アプリが後段でそれらの対象を先祖の上位クラスへ整理移動します。holdsにだけ短い理由を付けます。`
      : null;
    const normalMoveDestinationGuidance = moveWithClassAddition
      ? '通常移動でクラス追加が許可されています。まず既存候補を名称だけでなく親子階層と概念の適合性で照合し、意味が合う既存先があれば優先します。既存先に合わない対象に共通概念があれば、その概念を表す一つの新設先を共有し、該当する移動元を同じ提案にまとめます。移動元ごとに新設先を作らず、共通語があるだけの異なる概念もまとめません。新設先には内容が分かる概念名と、許可された適切な親を指定します。既存先で受けられる対象に重複した新設先を作らず、対象が複数の新設先へ重複しないようにします。'
      : '';
    const structureInstructions = structureInstructionsOverride || fixedStructureInstructions || (structureMode === 'design'
      ? `再編の構成案を設計してください。依頼で許可された操作だけを提案し、移動先の親クラスごとにまとめてください。構造案の確認後は構造変更だけを適用し、適用後のクラス階層を読み直してから移動先を判定します。移動案をこの段階で作らず、構造操作と移動操作を同じ変更案に含めないでください。1提案の操作は最大100件です。${plan.effectiveOperations.includes('add_middle_class') ? '新しい中間クラスの追加が許可されています。分類の不足を解消できる場合に限って追加してください。' : '新しいクラスの追加は許可されていません。既存クラスだけを構造案に使ってください。'}${plan.effectiveOperations.some((operation) => ['rename_top_class', 'rename_middle_class', 'rename_target_class'].includes(operation)) ? '名前変更は依頼で許可された対象だけ提案できます。' : '名前変更は提案できません。'}`
      : moveOnlyRequest
        ? '通常移動モードです。既存構成を維持し、取得済みの既存クラスだけを移動先にしてください。新しいクラスの追加、既存クラスの改名、対象外クラスの再編は提案しないでください。'
        : `標準編集モードです。再編全体の構造案は作らず、許可された操作（${plan.effectiveOperations.join('、')}）だけを提案してください。移動が許可操作に含まれていない場合はクラスを移動せず、追加が含まれている場合は依頼された階層への追加だけを提案してください。移動先として必要な上位クラスや中間クラスを追加する場合は、必要なクラスだけを追加し、そのクラスへの移動と同じ変更案に含めてください。${normalMoveDestinationGuidance}`);
    const isFixedReorganizationPage = structureMode === 'design'
      && reorganizationStyle === 'rebuild_subclasses'
      && Boolean(workContext.reorganizationStructurePlan);
    const pageStructurePlan = isFixedReorganizationPage
      ? presentStructurePlanForSnapshot(workContext.reorganizationStructurePlan, snapshot)
      : null;
    const proposalInput = isFixedReorganizationPage
      ? [
        { role: 'system', content: window.appMode === 'instance' && snapshot.targetTypes?.includes('class')
          ? INSTANCE_REORGANIZATION_PAGE_SYSTEM_PROMPT
          : REORGANIZATION_PAGE_SYSTEM_PROMPT },
        { role: 'system', content: window.appMode === 'instance' && snapshot.targetTypes?.includes('class')
          ? INSTANCE_REORGANIZATION_PAGE_CONTEXT_PROMPT
          : '構造案にnew_topがある場合、new_topは新設上位クラスとして中間クラスの親に使います。未分類（t_0）は移動先にも親にも使わず、new_topの親としても指定しません。対象を未分類から再編する場合は、承認済み構造案のnew_middleだけを移動先候補にしてください。' },
        { role: 'system', content: 'conversationMemoに含まれるconfirmedPoints、preferences、labelRulesと確定したstructureDesignを今回の判断に反映します。openItemsは確定条件にせず、メモにない合意を推測しません。' },
        { role: 'user', content: JSON.stringify({
          objective: work.objective,
          ...(conversationMemoForProposal ? { conversationMemo: conversationMemoForProposal } : {}),
          reorganizationPlanStatus: 'ready',
          targets: proposalScopeSummary(snapshot).editableClasses.map(([id, label, type, parentId]) => {
            const parent = parentId
              ? snapshot.context.classes.find((item) => item.id === parentId)
              : null;
            return {
              id, label, type,
              ...(parent ? { currentParent: { id: parent.id, label: parent.label, type: parent.type } } : {})
            };
          }),
          destinations: [
            ...pageStructurePlan.categories.map(([kind, classId, tempId, label, parentId, criteria]) => ({
              kind,
              classId,
              tempId,
              destinationId: ['new_middle', 'new_top'].includes(kind) ? `@${tempId}` : classId,
              label,
              parentDestinationId: parentId
                ? workContext.reorganizationStructurePlan.additions.some((item) => item.temporaryId === parentId)
                  ? `@${parentId}` : parentId
                : null,
              criteria
            })),
            ...(workContext.reorganizationMoveDestinations || []).map((item) => {
              const id = snapshot.opaqueIdByLocalId.get(item.classId);
              return id ? {
                kind: 'reference_destination', destinationId: id, label: item.label, type: item.type,
                ...(item.parentId ? { parentDestinationId: snapshot.opaqueIdByLocalId.get(item.parentId) } : {})
              } : null;
            }).filter(Boolean)
          ],
          excludedCategories: (workContext.reorganizationStructurePlan.rejectedCategories || []).map((item) => ({
            label: item.label, criteria: item.criteria, reason: item.reason
          })),
          excludedOldMiddleIds: pageStructurePlan.excludedOldMiddleIds,
          allowedOperations: plan.effectiveOperations
        }) }
      ]
      : [
      { role: 'system', content: window.appMode === 'instance'
        ? INSTANCE_PROPOSAL_SYSTEM_PROMPT
        : `${PROPOSAL_SYSTEM_PROMPT}\n\n${PROPOSAL_OUTPUT_RULES}\n\n${SCOPED_SEARCH_GUIDANCE}\nconversationMemoに含まれるconfirmedPoints、preferences、labelRulesと確定したstructureDesignを今回の提案に反映します。openItemsは確定条件にせず、メモにない合意を推測しません。` },
      { role: 'user', content: JSON.stringify({
        objective: work.objective,
        ...(conversationMemoForProposal ? { conversationMemo: conversationMemoForProposal } : {}),
        policy: work.policy,
        structureMode,
        reorganizationStyle,
        proposalGrouping: moveOnlyRequest || moveWithClassAddition ? 'destination_parent_threshold_5' : structureMode === 'design' ? 'destination_parent' : 'none',
        targetTypes: plan.targetTypes,
        structureInstructions,
        ...(workContext.reorganizationFeedback ? { reorganizationFeedback: workContext.reorganizationFeedback } : {}),
        ...(workContext.reorganizationStructurePlan ? { fixedReorganizationStructure: presentStructurePlanForSnapshot(workContext.reorganizationStructurePlan, snapshot) } : {}),
        ...(workContext.reorganizationStructureSummaryOnly ? { overallReorganizationSummary: reorganizationStructureSummary(snapshot) } : {}),
        clarificationHistory: (workContext.clarificationHistory || []).slice(-6).map(({ role, text }) => ({
          role: role === 'assistant' ? 'assistant' : 'user',
          text: String(text || '').slice(0, 600)
        })),
        ...((message || '').trim() && (message || '').trim() !== work.objective ? { latestUserResponse: message.trim() } : {}),
        operationTypes: plan.effectiveOperations,
        scope: workContext.reorganizationStructureSummaryOnly
          ? { referenceHierarchy: snapshot?.context?.referenceHierarchy === true, editableCount: snapshot?.editableIds?.length || 0 }
          : moveTargetClusters
            ? { ...proposalScopeSummary(snapshot), editableClasses: moveTargetClusters.editableClasses }
            : proposalScopeSummary(snapshot)
      }) }
    ];
    const reportedResearchMilestones = new Set();
    let validationSnapshot = snapshot;
    let evaluationPass = 0;
    const requestProposal = async ({ previousResponse, errors = [], retryTargetIds = null, retryTargetReviews = [] } = {}) => {
      evaluationPass += 1;
      validationSnapshot = snapshot;
      if (isFixedReorganizationPage && Array.isArray(retryTargetIds)) {
        const retryIds = new Set(retryTargetIds);
        const retryOpaqueIds = new Set([...retryIds]
          .map((id) => snapshot.opaqueIdByLocalId.get(id)).filter(Boolean));
        validationSnapshot = {
          ...snapshot,
          editableIds: snapshot.editableIds.filter((id) => retryIds.has(id)),
          context: {
            ...snapshot.context,
            classes: (snapshot.context?.classes || []).map((item) => item.access === 'editable' && !retryOpaqueIds.has(item.id)
              ? { ...item, access: 'reference_only' } : item)
          }
        };
      }
      if (previousResponse) await onProgress?.({ type: 'proposal_repair', plan });
      let repairInput = proposalInput;
      if (previousResponse && isFixedReorganizationPage && Array.isArray(retryTargetIds)) {
        const baseUserMessage = [...proposalInput].reverse().find((item) => item.role === 'user');
        const basePayload = JSON.parse(baseUserMessage?.content || '{}');
        const retryOpaqueIds = new Set(retryTargetIds.map((id) => snapshot.opaqueIdByLocalId.get(id)).filter(Boolean));
        repairInput = [proposalInput[0], {
          role: 'user',
          content: JSON.stringify({
            ...basePayload,
            targets: (basePayload.targets || []).filter((item) => retryOpaqueIds.has(item.id)),
            previousTargetReviews: retryTargetReviews.map((review) => ({
              id: snapshot.opaqueIdByLocalId.get(review.targetId),
              disposition: review.disposition,
              reason: String(review.reason || '').slice(0, 300)
            })).filter((item) => item.id),
            reevaluationInstruction: '構造案と移動案をまとめてプレビューする全体再編計画です。構造案だけの確認待ちは作らず、この段階で移動先を判定してください。「確認後に決める」「新設クラスがまだ存在しない」などを理由に保留してはいけません。新設先もdestinationsにあるdestinationIdを使えます。この入力に含まれるtargetsだけを再判定し、previousTargetReviewsは再判定対象の前回結果として扱ってください。移動先が決められない場合のholds理由は、no_matching_category・ambiguous_targetのいずれかのコードだけにしてください。'
          })
        }];
      } else if (previousResponse) {
        repairInput = [
          ...(previousResponse.input || proposalInput),
          { role: 'assistant', content: extractText(previousResponse.response) || JSON.stringify(previousResponse.response) },
          { role: 'user', content: JSON.stringify({
            instruction: '直前の変更案は検証に通りませんでした。利用者に質問せず、同じ依頼・許可範囲・取得済み情報を保ち、検証エラーを修正してください。判断可能な操作を維持してください。',
            validationErrors: errors
          }) }
        ];
      }
      return runScopedAgentLoop({
        client, apiKey: config.apiKey, model: config.model, signal,
        diagnosticTaskLabel: workContext.reorganizationTaskLabel
          || (work.reorganizationStyle === 'rebuild_subclasses'
            ? window.appMode === 'instance' ? 'トップ・クラス構造案作成' : '中間クラス構造案作成'
            : '変更案作成'),
        input: repairInput,
        tools: scopedTools.definitions,
        executeTool: scopedTools.execute,
        textFormat: { type: 'json_schema', name: 'class_change_proposals', strict: true, schema: PROPOSAL_RESPONSE_SCHEMA },
        maxOutputTokens: config.maxOutputTokens,
        maxRequestBytes: MAX_PROPOSAL_REQUEST_BYTES,
        allowTools: !workContext.reorganizationFeedback && !isFixedReorganizationPage,
        onRequest: ({ requestBytes, attempt }) => {
          requestMetrics.apiCalls += 1;
          if (attempt > 0) requestMetrics.retries += 1;
          requestMetrics.requestBytes += requestBytes;
          requestMetrics.largestRequestBytes = Math.max(requestMetrics.largestRequestBytes, requestBytes);
        },
        ...(isReorganizationDiagnosticsEnabled() ? {
          onRequestTiming: ({ requestIndex, elapsedMs, heapBeforeBytes, heapAfterBytes, heapDeltaBytes }) => {
            requestMetrics.requestElapsedMs += elapsedMs;
            const pageNumber = workContext.reorganizationPageNumber;
            const taskLabel = workContext.reorganizationTaskLabel
              || (work.reorganizationStyle === 'rebuild_subclasses'
                ? window.appMode === 'instance' ? 'トップ・クラス構造案作成' : '中間クラス構造案作成'
                : '変更案作成');
            const deltas = {};
            for (const key of Object.keys(lastTimedRequestMetrics)) {
              deltas[key] = requestMetrics[key] - lastTimedRequestMetrics[key];
              lastTimedRequestMetrics[key] = requestMetrics[key];
            }
            recordReorganizationPerformanceValues({
              phase: 'ai_request', ...(Number.isInteger(pageNumber) ? { pageNumber } : {}),
              requestNumber: requestIndex, evaluationPass, taskLabel,
              elapsedMs, heapBeforeBytes, heapAfterBytes, heapDeltaBytes,
              apiCalls: deltas.apiCalls, retries: deltas.retries, requestBytes: deltas.requestBytes,
              inputTokens: deltas.inputTokens, outputTokens: deltas.outputTokens, totalTokens: deltas.totalTokens
            }, work.conversationId);
          }
        } : {}),
        onRequestUsage: ({ usage }) => {
          if (Number.isSafeInteger(usage?.total_tokens)
            || Number.isSafeInteger(usage?.input_tokens) || Number.isSafeInteger(usage?.output_tokens)) requestMetrics.usageReportedCalls += 1;
          requestMetrics.inputTokens += Number.isSafeInteger(usage?.input_tokens) ? usage.input_tokens : 0;
          requestMetrics.outputTokens += Number.isSafeInteger(usage?.output_tokens) ? usage.output_tokens : 0;
          requestMetrics.totalTokens += Number.isSafeInteger(usage?.total_tokens)
            ? usage.total_tokens
            : (Number.isSafeInteger(usage?.input_tokens) ? usage.input_tokens : 0)
              + (Number.isSafeInteger(usage?.output_tokens) ? usage.output_tokens : 0);
        },
        onProgress: async ({ type, toolName, result: toolResult }) => {
          if (type === 'tool_call') {
            await onProgress?.({ type: 'proposal_research', toolName, plan });
            return;
          }
          if (type !== 'tool_result' || !toolResult?.ok) return;
          let milestone = '';
          let report = '';
          if (toolName === 'read_hierarchy_index' && !reportedResearchMilestones.has('hierarchy')) {
            const count = Number.isFinite(toolResult.totalAvailable) ? toolResult.totalAvailable : toolResult.items?.length || 0;
            if (count > 0) {
              milestone = 'hierarchy';
              report = `参照できるクラス階層を${count}件確認しました。ここから既存の親クラスを移動先候補として見ていきます。`;
            }
          } else if (toolName === 'read_direct_children' && !reportedResearchMilestones.has('children')) {
            const count = Number.isFinite(toolResult.totalAvailable) ? toolResult.totalAvailable : toolResult.items?.length || 0;
            if (count > 0) {
              milestone = 'children';
              report = `関連する親クラスの子クラスを${count}件確認しました。移動候補との関係を見ています。`;
            }
          } else if (toolName === 'read_class_details' && !reportedResearchMilestones.has('details')) {
            const count = toolResult.classes?.length || 0;
            if (count > 0) {
              milestone = 'details';
              report = `移動候補に関係するクラスを${count}件確認しました。対象との適合性を見ています。`;
            }
          }
          if (milestone) {
            reportedResearchMilestones.add(milestone);
            await onProgress?.({ type: 'proposal_research', text: report, plan });
          }
        }
      });
    };
    let generated;
    try {
      generated = await generateProposalWithSingleRepair({
        generate: requestProposal,
        reevaluateHolds: isFixedReorganizationPage,
        deferExplicitHolds: isFixedReorganizationPage,
        validate: async (response) => {
          await onProgress?.({ type: 'proposal_validation', plan });
          const responseText = extractText(response.response) || '';
          let parsedRaw;
          try {
            parsedRaw = JSON.parse(responseText.trim());
          } catch (cause) {
            const diagnosticDetails = structuredResponseDiagnostics(response.response, responseText, {
              pageNumber: workContext.reorganizationPageNumber,
              evaluationPass
            });
            const error = new SyntaxError(
              `AI応答をJSONとして解析できませんでした（${cause?.message || 'JSON parse error'}、API状態=${diagnosticDetails.responseStatus}、本文${responseText.length}文字）。`
            );
            error.code = 'INVALID_STRUCTURED_OUTPUT';
            error.cause = cause;
            error.diagnosticDetails = diagnosticDetails;
            throw error;
          }
          const raw = moveTargetClusters
            ? expandClusteredMoveResponse(parsedRaw, moveTargetClusters.membersByRepresentative)
            : parsedRaw;
          const rawProposals = Array.isArray(raw.proposals) ? raw.proposals : [];
          if (isReorganizationDiagnosticsEnabled()) {
            recordReorganizationPerformanceValues({
              phase: 'ai_response',
              evaluationPass,
              taskLabel: workContext.reorganizationTaskLabel
                || (work.reorganizationStyle === 'rebuild_subclasses'
                  ? window.appMode === 'instance' ? 'トップ・クラス構造案作成' : '中間クラス構造案作成'
                  : '変更案作成'),
              targetCount: validationSnapshot.editableIds.length,
              proposalCount: rawProposals.length,
              moveOperationCount: rawProposals.reduce((count, proposal) => count
                + (Array.isArray(proposal?.operations)
                  ? proposal.operations.filter((operation) => Array.isArray(operation) && operation[0] === 'm').length
                  : 0), 0),
              unchangedCount: Array.isArray(raw.targetReviews?.unchangedIds) ? raw.targetReviews.unchangedIds.length : 0,
              explicitHoldCount: Array.isArray(raw.targetReviews?.holds) ? raw.targetReviews.holds.length : 0,
              apiCalls: requestMetrics.apiCalls,
              retries: requestMetrics.retries,
              requestBytes: requestMetrics.requestBytes,
              largestRequestBytes: requestMetrics.largestRequestBytes,
              inputTokens: requestMetrics.inputTokens,
              outputTokens: requestMetrics.outputTokens,
              totalTokens: requestMetrics.totalTokens
            }, work.conversationId);
          }
          const currentSnapshot = validationSnapshot;
          const requireTargetCoverage = isFixedReorganizationPage
            || (plan.effectiveOperations.some((operation) => moveOperationTypes.includes(operation))
              && !raw.proposals?.some((proposal) => proposal.questions?.length));
          const expanded = expandCompactProposalOperations(raw, currentSnapshot, plan.effectiveOperations, { requireTargetCoverage });
          if (isFixedReorganizationPage) {
            const explicitHoldReasons = new Map((raw.targetReviews?.holds || []).flatMap((item) => {
              if (!Array.isArray(item) || item.length !== 2) return [];
              return typeof item[0] === 'string' ? [[item[0], item[1]]] : [];
            }));
            expanded.targetReviews = expanded.targetReviews.map((review) => {
              if (review.disposition !== 'hold' || !explicitHoldReasons.has(review.targetId)) return review;
              const reason = REORGANIZATION_HOLD_REASONS[explicitHoldReasons.get(review.targetId)];
              return reason
                ? { ...review, reason }
                : { ...review, disposition: 'unprocessed', reason: '保留理由コードが規定外のため、移動先を再判定します。' };
            });
          }
          const localized = localizeReferences(expanded, currentSnapshot);
          const completedStructure = completeFixedReorganizationProposals(localized, workContext.reorganizationStructurePlan);
          const validated = validateProposalResponse(completedStructure, {
            editor: editorContext.editor,
            referenceIds: currentSnapshot.referenceIds,
            changeIds: currentSnapshot.editableIds,
            allowedOperations: plan.effectiveOperations,
            structureMode,
            targetRenameEnabled: plan.effectiveOperations.includes('rename_target_class'),
            dataVersion: snapshot.dataVersion,
            requireTargetCoverage,
            allowMissingTargetReviews: structureMode === 'design'
          });
          const fixedStructure = workContext.reorganizationStructurePlan;
          if (fixedStructure) {
            const destinationById = new Map((fixedStructure.categories || [])
              .filter((item) => item.kind !== 'new_top' || (window.appMode === 'instance' && currentSnapshot.targetTypes?.includes('class'))).map((item) => [
              ['new_middle', 'new_top'].includes(item.kind) ? item.tempId : item.classId,
              { kind: item.kind, category: item }
            ]));
            const plannedAdditions = new Map((fixedStructure.additions || []).map((item) => [item.temporaryId,
              JSON.stringify({ classType: item.classType, label: item.label, parentId: item.parentId || null })]));
            const currentParentByChild = new Map((editorContext.editor.getState().relations || [])
              .map(({ child, parent }) => [child, parent]));
            const currentClassById = new Map(editorContext.editor.getState().classes.map((classItem) => [classItem.id, classItem]));
            (workContext.reorganizationMoveDestinations || []).forEach((item) => {
              if (!destinationById.has(item.classId)) destinationById.set(item.classId, { kind: 'reference_destination', reference: item });
            });
            const reviewedTargetIds = new Set(validated.targetReviews.map((review) => review.targetId));
            for (const targetId of currentSnapshot.editableIds) {
              if (reviewedTargetIds.has(targetId)) continue;
              const opaqueId = currentSnapshot.opaqueIdByLocalId.get(targetId);
              const target = currentSnapshot.context.classes.find((item) => item.id === opaqueId);
              validated.targetReviews.push({
                targetId,
                targetLabel: target?.label || targetId,
                disposition: 'unprocessed',
                reason: '再判定後もAIから対象判定が返らなかったため未処理です。'
              });
            }
            for (const item of validated.proposals) {
              const additions = item.operations.filter((operation) => operation.type === 'addClass');
              for (const addition of additions) {
                if (!plannedAdditions.has(addition.temporaryId)
                  || plannedAdditions.get(addition.temporaryId) !== JSON.stringify({
                    classType: addition.classType, label: addition.label, parentId: addition.parentId || null
                  })) throw new Error('確定済みの再編構造案にないクラス追加、または異なる追加内容が含まれています。');
              }
            }
            // Existing middle classes stay in place during reorganization. They are
            // valid destinations, including under the selected source top classes.
            const sameParentMoveIds = new Set();
            for (const review of validated.targetReviews) {
              if (review.disposition === 'unchanged') {
                review.disposition = 'hold';
                review.reason = '現状維持を使わず、再編後の上位クラスへ移動します。';
              }
              if (review.disposition === 'move') {
                const destination = destinationById.get(review.destinationId);
                const category = destination?.category;
                const referenceDestination = destination?.reference;
                if (!destination) {
                  throw new Error('バッチの移動先が全体構造案の分類先と一致しません。');
                }
                if (referenceDestination && !currentSnapshot.referenceIds.includes(referenceDestination.classId)) {
                  throw new Error('参照範囲外のクラスが移動先に指定されました。');
                }
                if (referenceDestination && currentParentByChild.get(review.targetId) === referenceDestination.classId) {
                  review.disposition = 'hold';
                  review.reason = '移動先候補が現在の親クラスと同じため、上位クラスへ移動します。';
                  delete review.destinationId;
                  sameParentMoveIds.add(review.targetId);
                  continue;
                }
                if (structureMode === 'design' && category?.kind === 'existing_middle'
                  && currentParentByChild.get(review.targetId) === category.classId) {
                  review.disposition = 'hold';
                  review.reason = '承認済み分類先が現在の親クラスと同じため、上位クラスへ移動します。';
                  delete review.destinationId;
                  sameParentMoveIds.add(review.targetId);
                  continue;
                }
                if (structureMode === 'design' && category?.kind === 'existing_middle'
                  && !currentClassById.has(category.classId)) {
                  throw new Error('再利用する既存中間クラスが見つかりません。');
                }
              }
            }
            if (sameParentMoveIds.size) {
              const retainedProposals = [];
              for (const item of validated.proposals) {
                const operations = item.operations.filter((operation) =>
                  !(operation.type === 'moveClass' && sameParentMoveIds.has(operation.classId)));
                if (!operations.length) continue;
                const sameParentOpaqueIds = new Set([...sameParentMoveIds].flatMap((id) => [
                  id, currentSnapshot.opaqueIdByLocalId.get(id)
                ]).filter(Boolean));
                const rawOperations = (item.proposal.operations || []).filter((operation) =>
                  !(operation.type?.startsWith('move_') && operation.target?.kind === 'existing_class'
                    && sameParentOpaqueIds.has(operation.target.classId)));
                retainedProposals.push({ ...item, proposal: { ...item.proposal, operations: rawOperations }, operations });
              }
              validated.proposals = retainedProposals;
              const retainedIds = new Set(retainedProposals.map((item) => item.proposal.id));
              validated.alternativeGroups = (validated.alternativeGroups || []).flatMap((group) => {
                const proposalIds = group.proposalIds.filter((id) => retainedIds.has(id));
                return proposalIds.length > 1 ? [{ ...group, proposalIds }] : [];
              });
            }
            const reevaluateTargetReviews = validated.targetReviews.filter((review) =>
              ['hold', 'unprocessed'].includes(review.disposition));
            validated.reevaluateTargetIds = reevaluateTargetReviews.map((review) => review.targetId);
            validated.reevaluateTargetCount = reevaluateTargetReviews.length;
          }
          validated.explicitHoldTargetIds = [...new Set((raw.targetReviews?.holds || [])
            .map((item) => Array.isArray(item) ? currentSnapshot.localIdByOpaqueId.get(item[0]) : null)
            .filter(Boolean))];
          return validated;
        }
      });
    } catch (error) {
      if (error?.code === 'stale_scope') return { status: 'stale', checkpoint: { scope: work.scope || null }, message: error.message };
      if (error && typeof error === 'object') {
        error.proposalMetrics = { ...requestMetrics, elapsedMs: Date.now() - unitStartedAt };
      }
      throw error;
    }
    const agentResult = generated.response;
    if (editorContext.getFingerprint() !== snapshot.fingerprint) {
      return { status: 'stale', checkpoint: { scope: work.scope || null }, message: '変更案を作成している間にクラス階層が変わりました。最新状態で依頼し直してください。' };
    }
    const result = generated.validation;
    if (structureMode === 'design' && Array.isArray(result.targetReviews)) {
      const explicitHoldIds = new Set(result.explicitHoldTargetIds || []);
      result.targetReviews.forEach((review) => {
        if (review.disposition !== 'hold') return;
        if (/計画で許可されていない操作|安全確認/u.test(review.reason)) {
          review.holdSource = 'safety_generated';
        } else if (explicitHoldIds.has(review.targetId)) {
          review.holdSource = generated.attempts > 1 ? 'repair_explicit' : 'ai_explicit';
        } else if (/AIの対象判定が不足|AIの判定が返されなかった/u.test(review.reason)) {
          review.holdSource = 'missing_completion';
        } else {
          review.holdSource = 'safety_generated';
        }
      });
    }
    const targetReviewSummary = summarizeWorkOutcome({
      targetCount: result.targetReviews?.length || 0,
      targetReviews: result.targetReviews || [],
      proposals: result.proposals || [],
      blockedCount: result.blocked?.length || 0,
      rationale: agentResult.message || ''
    });
    const proposalItems = result.proposals.map((item) => ({
      type: 'proposal', proposal: { ...item.proposal, operations: item.operations }, status: 'pending',
      operations: item.operations,
      excludedOperationIndexes: new Set(), editableIds: item.editableIds, availableIds: item.availableIds,
      operationPolicy: item.operationPolicy, baseFingerprint: item.baseFingerprint,
      baseDataHash: snapshot.dataVersion
    }));
    const connected = connectAlternativeGroups(proposalItems, result.alternativeGroups);
    const staged = structureMode === 'design' && !deferDesignStaging
      ? stageDesignProposals(connected.proposals, connected.alternativeGroups, editorContext.editor, work.id)
      : { proposals: connected.proposals, alternativeGroups: connected.alternativeGroups };
    if (structureMode === 'design' && !deferDesignStaging) {
      attachStructureProposalDependencies(staged);
    }
    const proposals = deferDesignStaging
      ? staged.proposals
      : groupValidatedMovesByParent(staged.proposals, staged.alternativeGroups, editorContext.editor);
    const { alternativeGroups } = staged;
    const structurePlan = structureMode === 'design' ? {
      id: work.id,
      createdAt: Date.now(),
      sourceFingerprint: snapshot.fingerprint,
      targetIds: [...snapshot.editableIds],
      referenceIds: [...snapshot.referenceIds],
      allowedOperations: [...plan.effectiveOperations],
      structureProposalIds: proposals.filter((item) => item.stage === 'structure'
        || item.proposal.operations.some((operation) => operation.type === 'addClass')).map((item) => item.proposal.id),
      structureOperationIds: proposals.filter((item) => item.stage === 'structure'
        || item.proposal.operations.some((operation) => operation.type === 'addClass'))
        .flatMap((item) => item.proposal.operations
          .map((operation, index) => ({ operation, index }))
          .filter(({ operation }) => operation.type === 'addClass' || item.stage === 'structure')
          .map(({ index }) => `${item.proposal.id}:operation-${index}`)),
      structureAlternativeGroups: alternativeGroups
        .map((group) => group.proposalIds.filter((id) => proposals.some((item) =>
          (item.stage === 'structure' || item.proposal.operations.some((operation) => operation.type === 'addClass'))
          && item.proposal.id === id)))
        .filter((ids) => ids.length > 1),
      moveDependencies: proposals.filter((item) => item.structureDependencyId)
        .map((item) => ({
          movementProposalId: item.proposal.id,
          structureProposalId: item.structureDependencyId,
          requiredStructureProposalIds: item.structureGateIds || [],
          structureAlternativeGroups: item.structureGateGroups || []
        }))
    } : null;
    if (typeof getCurrentDataHash === 'function') {
      const baseDataHash = await getCurrentDataHash();
      proposals.forEach((item) => { item.baseDataHash = baseDataHash; });
    }
    const unanswered = proposals.find((item) => item.proposal.questions?.length);
    if (unanswered) return {
      status: 'awaiting_user',
      pendingInteraction: { question: unanswered.proposal.questions[0].text, options: unanswered.proposal.questions[0].options.map((option) => option.label) },
      checkpoint: { scope: work.scope || null },
      metrics: { ...requestMetrics, elapsedMs: Date.now() - unitStartedAt, validationExclusionCount: (result.blocked || []).length }
    };
    if (!proposals.length && !result.blocked?.length && !result.scopeRequests?.length) {
      const evaluatedIds = work.scope?.editableIds || [];
      if (structureMode === 'design' && result.structureAssessment?.needsRevision) return {
        status: 'proposal_review',
        message: [agentResult.message || '構造案の見直しが必要です。', targetReviewSummary].filter(Boolean).join('\n\n'),
        proposals: [], alternativeGroups: [], targetReviews: result.targetReviews, blocked: [], scopeRequests: [],
        structureAssessment: result.structureAssessment,
        structurePlan: structurePlan || {
          id: work.id, createdAt: Date.now(), sourceFingerprint: snapshot.fingerprint,
          targetIds: [...snapshot.editableIds], referenceIds: [...snapshot.referenceIds],
          allowedOperations: [...plan.effectiveOperations], structureProposalIds: [], structureOperationIds: [],
          structureAlternativeGroups: [], moveDependencies: []
        },
        metrics: { ...requestMetrics, elapsedMs: Date.now() - unitStartedAt, validationExclusionCount: (result.blocked || []).length }
      };
      return {
        status: 'completed',
        message: includeTargetReviewSummary ? targetReviewSummary : (agentResult.message || '変更案はありませんでした。'),
        targetReviews: result.targetReviews,
        structureAssessment: result.structureAssessment,
        ...(structurePlan ? { structurePlan } : {}),
        checkpoint: {
          stage: 'completed_no_changes',
          cursor: evaluatedIds.length,
          completedIds: evaluatedIds,
          remainingIds: [],
          dataVersion: work.scope?.dataVersion || ''
        },
        metrics: { ...requestMetrics, elapsedMs: Date.now() - unitStartedAt, validationExclusionCount: (result.blocked || []).length }
      };
    }
    if (!proposals.length) return {
      ...createProposalValidationFailure(result, work.scope || null),
      metrics: { ...requestMetrics, elapsedMs: Date.now() - unitStartedAt, validationExclusionCount: (result.blocked || []).length }
    };
    return {
      status: 'proposal_review',
      message: includeTargetReviewSummary ? targetReviewSummary : (result.message || '変更案を作成しました。'),
      proposals, alternativeGroups, targetReviews: result.targetReviews, blocked: result.blocked, scopeRequests: result.scopeRequests,
      structureAssessment: result.structureAssessment,
      ...(structurePlan ? { structurePlan } : {}),
      metrics: { ...requestMetrics, elapsedMs: Date.now() - unitStartedAt, validationExclusionCount: (result.blocked || []).length }
    };
  }

  async function buildProposal({ work, plan, message, signal, workContext, onProgress, onCheckpoint }) {
    const proposalStartedAt = Date.now();
    const fullSnapshot = workContext.expandedScopeSnapshot || workContext.scopeSnapshot;
    const targetIds = [...(fullSnapshot?.editableIds || [])];
    const moveTypes = new Set(['move_target_class', 'move_middle_class', 'move_top_class']);
    const largeMoveWork = targetIds.length > 40
      && (plan.effectiveOperations || []).some((operation) => moveTypes.has(operation));
    const structureMode = work.structureMode || plan.structureMode || 'existing';
    if (structureMode === 'design') {
      const classes = editorContext.editor.getState().classes;
      const emptyTotalMetrics = {
        apiCalls: 0, retries: 0, requestBytes: 0, largestRequestBytes: 0,
        inputTokens: 0, outputTokens: 0, totalTokens: 0, usageReportedCalls: 0,
        elapsedMs: 0, requestElapsedMs: 0, validationExclusionCount: 0
      };
      const totalMetrics = { ...emptyTotalMetrics, ...(workContext.reorganizationAccumulatedMetrics || {}) };
      const addMetrics = (metrics) => {
        if (!metrics) return;
        totalMetrics.apiCalls += metrics.apiCalls || 0;
        totalMetrics.retries += metrics.retries || 0;
        totalMetrics.requestBytes += metrics.requestBytes || 0;
        totalMetrics.largestRequestBytes = Math.max(totalMetrics.largestRequestBytes, metrics.largestRequestBytes || 0);
        totalMetrics.inputTokens += metrics.inputTokens || 0;
        totalMetrics.outputTokens += metrics.outputTokens || 0;
        totalMetrics.totalTokens += metrics.totalTokens || 0;
        totalMetrics.usageReportedCalls += metrics.usageReportedCalls || 0;
        totalMetrics.elapsedMs += metrics.elapsedMs || 0;
        totalMetrics.requestElapsedMs += metrics.requestElapsedMs || 0;
        totalMetrics.validationExclusionCount += metrics.validationExclusionCount || 0;
      };
      const pageSize = TARGET_BATCH_SIZE;
      const orderedTargetIds = [...targetIds].sort((left, right) => String(left).localeCompare(String(right)));
      if (!sameIdSets(work.scope?.editableIds, orderedTargetIds)) {
        return {
          status: 'stale',
          message: `保存済み作業範囲（${work.scope?.editableIds?.length || 0}件）と構造案の対象範囲（${orderedTargetIds.length}件）が一致しないため、構造案を作成・適用しませんでした。対象範囲を確認して再計画してください。`
        };
      }
      const targetIdSet = new Set(orderedTargetIds);
      const references = (fullSnapshot?.referenceIds || []).filter((id) => !targetIdSet.has(id))
        .sort((left, right) => String(left).localeCompare(String(right)));
      const scopeSignature = JSON.stringify({
        version: 'fixed-structure-paged-reorganization-v9', structureMode,
        structureContextMode: work.structureContextMode || 'selected_targets_only',
        sourceStateSignature: fullSnapshot?.scope?.stateSignature || '',
        rootIds: [...(fullSnapshot?.scope?.rootIds || [])].sort(),
        explicitlySelectedIds: [...(fullSnapshot?.scope?.explicitlySelectedIds || [])].sort(),
        targetIds: orderedTargetIds,
        referenceIds: references,
        referenceHierarchy: fullSnapshot?.context?.referenceHierarchy === true,
        targetTypes: [...(fullSnapshot?.targetTypes || [])].sort(),
        pageSize
      });
      const legacyScopeSignature = JSON.stringify({
        version: 'fixed-structure-paged-reorganization-v9', structureMode,
        rootIds: [...(fullSnapshot?.scope?.rootIds || [])].sort(),
        sourceFingerprint: fullSnapshot?.fingerprint || '',
        targetIds: orderedTargetIds,
        referenceIds: references,
        referenceHierarchy: fullSnapshot?.context?.referenceHierarchy === true,
        targetTypes: [...(fullSnapshot?.targetTypes || [])].sort(),
        pageSize
      });
      const savedPages = work.checkpoint?.pagedReorganization;
      const savedStructure = savedPages?.structurePlan;
      const structureAnswer = String(message || '').normalize('NFKC').trim();
      const directLabelApproval = workContext.directStructureLabelReplan === true
        && workContext.directStructureLabelAction === 'continue'
        && Array.isArray(workContext.selectedStructureNodes)
        && workContext.selectedStructureNodes.some((item) => item?.directLabelOverride === true);
      const approvesStructure = directLabelApproval
        || /(?:この構造案で続ける|この案で進める|構造案を承認|このまま進める|移動案を作成する|はい、?進める|進めてください)/u.test(structureAnswer);
      const cancelsStructure = /(?:再編を中止|中止する|キャンセル|やめる|いいえ、?中止)/u.test(structureAnswer);
      const reviseStructure = work.pendingInteraction?.id === 'reorganization-structure-approval'
        && savedPages?.structureApproval !== 'approved'
        && savedPages?.structurePlanState !== 'ready'
        && !approvesStructure && !cancelsStructure;
      const instanceStructureContract = isInstanceReorganizationPlan(window.appMode, fullSnapshot?.targetTypes)
        ? INSTANCE_REORGANIZATION_STRUCTURE_CONTRACT : null;
      const savedStructureContractMatches = !instanceStructureContract
        || savedStructure?.structureContract === instanceStructureContract;
      const structureSignature = JSON.stringify({
        scopeSignature, version: 'fixed-reorganization-structure-v17',
        ...(instanceStructureContract ? { structureContract: instanceStructureContract } : {})
      });
      const legacyStructureSignature = JSON.stringify({ scopeSignature: legacyScopeSignature, version: 'fixed-reorganization-structure-v17' });
      const savedScopeIdentityMatches = Boolean(work.scope?.stateSignature)
        && work.scope.stateSignature === fullSnapshot?.scope?.stateSignature
        && sameIdSets(work.scope.editableIds, orderedTargetIds)
        && sameIdSets(work.scope.referenceIds, fullSnapshot?.referenceIds || [])
        && work.scope.referenceHierarchy === (fullSnapshot?.context?.referenceHierarchy === true);
      const currentClassIds = new Set((editorContext.editor.getState().classes || []).map((item) => item.id));
      const approvedTemporaryIds = new Set((savedStructure?.additions || [])
        .map((item) => item.temporaryId).filter(Boolean));
      const isAvailableStructureId = (id) => !id || currentClassIds.has(id) || approvedTemporaryIds.has(id);
      const approvedStructureReferencesExist = Boolean(savedStructure)
        && (savedStructure.categories || []).every((item) =>
          (!item.classId || currentClassIds.has(item.classId))
          && isAvailableStructureId(item.parentId)
          && (!item.currentParentId || currentClassIds.has(item.currentParentId)))
        && (savedStructure.additions || []).every((item) => isAvailableStructureId(item.parentId))
        && (savedStructure.moves || []).every((item) =>
          currentClassIds.has(item.classId) && isAvailableStructureId(item.destinationId));
      const approvedStructureContinuation = (approvesStructure || directLabelApproval)
        && sameIdSets(savedStructure?.targetIds, orderedTargetIds)
        && sameIdSets(savedStructure?.rootIds, fullSnapshot?.scope?.rootIds || [])
        && sameIdSets(work.scope?.editableIds, orderedTargetIds)
        && approvedStructureReferencesExist
        && (!work.scope?.dataVersion || work.scope.dataVersion === fullSnapshot?.scope?.dataVersion);
      const savedStructureIdentityMatches = savedStructure?.sourceStateSignature
        ? savedStructure.sourceStateSignature === fullSnapshot?.scope?.stateSignature
        : savedStructure?.sourceFingerprint === fullSnapshot?.fingerprint || savedScopeIdentityMatches;
      const classById = new Map(classes.map((item) => [item.id, item]));
      const parentByChild = new Map((editorContext.editor.getState().relations || []).map(({ child, parent }) => [child, parent]));
      const sourceTopIds = new Set();
      const sourceHierarchyIds = new Set();
      for (const targetId of orderedTargetIds) {
        let currentId = targetId;
        const visited = new Set();
        while (currentId && !visited.has(currentId)) {
          visited.add(currentId);
          sourceHierarchyIds.add(currentId);
          if (classById.get(currentId)?.type === 'top') sourceTopIds.add(currentId);
          currentId = parentByChild.get(currentId);
        }
      }
      const selectedRootIds = [...new Set((fullSnapshot.scope?.rootIds || [])
        .filter((id) => ['top', 'middle'].includes(classById.get(id)?.type)))];
      const structureRootIds = selectedRootIds.length ? selectedRootIds : [...sourceTopIds];
      const fixedRootIds = new Set(structureRootIds);
      const childrenByParent = new Map();
      (editorContext.editor.getState().relations || []).forEach(({ child, parent }) => {
        if (!childrenByParent.has(parent)) childrenByParent.set(parent, []);
        childrenByParent.get(parent).push(child);
      });
      const structureScopeIds = new Set();
      const pendingStructureIds = [...structureRootIds];
      while (pendingStructureIds.length) {
        const id = pendingStructureIds.pop();
        if (structureScopeIds.has(id)) continue;
        structureScopeIds.add(id);
        pendingStructureIds.push(...(childrenByParent.get(id) || []));
      }
      const externalReferenceIds = new Set((fullSnapshot.context?.classes || [])
        .filter((item) => item.access === 'reference_only')
        .map((item) => fullSnapshot.localIdByOpaqueId.get(item.id))
        .filter((id) => id && !sourceHierarchyIds.has(id)));
      const referenceDestinationTypes = new Set();
      if ((fullSnapshot.targetTypes || []).includes('class')) referenceDestinationTypes.add('middle');
      if ((fullSnapshot.targetTypes || []).includes('middle')) referenceDestinationTypes.add('top');
      const referenceDestinationClasses = (fullSnapshot.context?.classes || []).filter((item) => {
        if (item.access !== 'reference_only' || !referenceDestinationTypes.has(item.type)) return false;
        const localId = fullSnapshot.localIdByOpaqueId.get(item.id);
        return fixedRootIds.has(localId) || fullSnapshot.context?.referenceHierarchy === true;
      });
      const reorganizationMoveDestinations = referenceDestinationClasses
        .map((item) => ({
            classId: fullSnapshot.localIdByOpaqueId.get(item.id), label: String(item.label || '').slice(0, 160),
            type: item.type,
            parentId: item.parentId ? fullSnapshot.localIdByOpaqueId.get(item.parentId) || null : null
          })).filter((item) => item.classId);
      const canReuseStructure = !reviseStructure && savedStructure?.version === 'fixed-reorganization-structure-v17'
        && (!instanceStructureContract || savedStructure.structureContract === instanceStructureContract)
        && (savedStructure.structureContextMode || 'selected_targets_only') === (work.structureContextMode || 'selected_targets_only')
        && (savedStructureIdentityMatches || approvedStructureContinuation)
        && (savedStructure?.structureSignature === structureSignature
          || savedStructure?.structureSignature === legacyStructureSignature || savedScopeIdentityMatches
          || approvedStructureContinuation)
        && sameIdSets(savedStructure?.targetIds, orderedTargetIds)
        && sameIdSets(savedStructure?.rootIds, fullSnapshot?.scope?.rootIds || [])
        && sameIdSets(savedStructure?.targetTypes?.length ? savedStructure.targetTypes : work.targetTypes, fullSnapshot?.targetTypes || [])
        && Array.isArray(savedStructure.categories)
        && (savedStructure.categories.length > 0 || reorganizationMoveDestinations.length > 0)
        && !savedStructure.categories.some((category) => {
          const appliedIds = new Set(savedStructure.structureApplied ? (savedStructure.appliedClassIds || []) : []);
          return (externalReferenceIds.has(category.classId) && !appliedIds.has(category.classId))
            || (externalReferenceIds.has(category.parentId) && !appliedIds.has(category.parentId));
        })
        && !(savedStructure.additions || []).some((addition) => externalReferenceIds.has(addition.parentId))
        && !(savedStructure.moves || []).some((move) => externalReferenceIds.has(move.destinationId))
        && Array.isArray(savedStructure.additions)
        && Array.isArray(savedStructure.excludedOldMiddleIds);
      recordReorganizationPerformanceValues({
        phase: 'reorganization_flow', flowStage: 'structure_reuse_decided',
        flowOutcome: canReuseStructure ? 'reused' : approvesStructure ? 'blocked' : 'regenerated'
      }, work.conversationId);
      if (directLabelApproval && !canReuseStructure) {
        return {
          status: 'stale',
          message: '保存済み構造案を現在の対象範囲で復元できないため、編集した名称は反映できません。最新状態で構造案を作り直してください。'
        };
      }
      if (approvesStructure && !canReuseStructure) {
        return {
          status: 'stale',
          message: '確認済みの構造案を現在の対象範囲で再利用できないため、別の構造案は自動生成しませんでした。対象範囲を確認して、再編を依頼し直してください。'
        };
      }
      let fixedStructurePlan = canReuseStructure ? savedStructure : null;
      if (directLabelApproval && fixedStructurePlan) {
        fixedStructurePlan = applyDirectStructurePlanLabelOverrides(
          fixedStructurePlan, workContext.selectedStructureNodes
        );
      }
      const savedPagesStateMatches = savedPages?.sourceStateSignature
        ? savedPages.sourceStateSignature === fullSnapshot?.scope?.stateSignature
        : savedPages?.sourceFingerprint === fullSnapshot?.fingerprint || savedScopeIdentityMatches;
      const canResume = savedPagesStateMatches
        && (savedPages?.scopeSignature === scopeSignature || savedPages?.scopeSignature === legacyScopeSignature)
        && savedPages?.version === 'fixed-structure-paged-reorganization-v9'
        && canReuseStructure
        && savedPages?.pageSize === pageSize
        && Array.isArray(savedPages.pages)
        && savedPages.pages.flatMap((page) => page.targetIds || [])
          .sort((left, right) => String(left).localeCompare(String(right))).join('\n') === orderedTargetIds.join('\n');
      let pages = canResume
        ? savedPages.pages.map((page) => ({ ...page }))
        : createReorganizationPages(orderedTargetIds, pageSize).map((page) => ({ ...page, status: 'pending', result: null }));
      const pageResultMap = new Map(pages.filter((page) => page.status === 'completed' && page.result)
        .map((page) => [page.id, page.result]));
      if (directLabelApproval && fixedStructurePlan && savedStructure) {
        rebaseFixedReorganizationPageResults(pageResultMap, savedStructure, fixedStructurePlan);
      }
      let revisionCount = canResume ? Math.min(savedPages.revisionCount || 0, MAX_REORGANIZATION_REVISIONS) : 0;
      let structurePlanState = canReuseStructure
        && (savedPages?.structurePlanState === 'ready' || savedPages?.structureApproval === 'approved') ? 'ready' : 'planning';
      let structureApproval = structurePlanState === 'ready' ? 'approved' : 'pending';
      let preservedPreviousStructureCount = 0;
      let structureRevisionWasEmpty = false;
      const savedClassAudit = savedPages?.classAudit;
      const savedClassAuditCheck = verifyClassAuditInventory(savedClassAudit, orderedTargetIds, fullSnapshot.fingerprint);
      let classAuditInventory = savedClassAuditCheck.valid
        ? updateClassAuditInventory(savedClassAudit, [...pageResultMap.values()].flatMap((result) => result.targetReviews || []))
        : createClassAuditInventory(fullSnapshot, orderedTargetIds, reorganizationStructureSummary(fullSnapshot));
      if (!savedClassAuditCheck.valid) {
        const auditCheckpoint = buildPagedReorganizationCheckpoint({
          stage: 'reorganization_audit_inventory_created', pageResultMap, orderedTargetIds,
          dataVersion: work.scope?.dataVersion || '', scopeSignature,
          sourceFingerprint: fullSnapshot.fingerprint,
          sourceStateSignature: fullSnapshot.scope?.stateSignature || '', pageSize, revisionCount: 0,
          structurePlan: savedStructure || null, structurePlanState: 'planning', structureApproval: 'pending',
          pages, classAudit: classAuditInventory
        });
        await onCheckpoint?.(auditCheckpoint);
      }
      if (!fixedStructurePlan) {
        recordReorganizationPerformanceValues({
          phase: 'reorganization_flow', flowStage: 'structure_generation_started'
        }, work.conversationId);
        const excludedOldMiddleIds = new Set();
        await onProgress?.({ type: 'reorganization_structure' });
        const config = getApiRequestConfig();
        const isInstanceStructurePlan = isInstanceReorganizationPlan(window.appMode, fullSnapshot.targetTypes);
        const scopeClasses = fullSnapshot.context?.classes || [];
        const structureClasses = scopeClasses.filter((item) => {
          const localId = fullSnapshot.localIdByOpaqueId.get(item.id);
          return localId && structureScopeIds.has(localId)
            && (item.access !== 'reference_only' || fixedRootIds.has(localId));
        });
        const classByOpaqueId = new Map(scopeClasses.map((item) => [item.id, item]));
        const selectedMiddleRootLocalIds = new Set((fullSnapshot.scope.explicitlySelectedIds || [])
          .filter((id) => classById.get(id)?.type === 'middle'));
        const selectedMiddleRootIds = new Set([...selectedMiddleRootLocalIds]
          .map((id) => fullSnapshot.opaqueIdByLocalId.get(id)).filter(Boolean));
        const existingMiddleParents = structureClasses.filter((item) => {
          if (item.type !== 'middle' || !item.parentId) return false;
          if (fixedRootIds.has(fullSnapshot.localIdByOpaqueId.get(item.id))) return false;
          return true;
        }).map((item) => ({
          id: item.id, label: String(item.label || '').slice(0, 160), type: item.type,
          parentId: item.parentId, parentLabel: String(classByOpaqueId.get(item.parentId)?.label || '').slice(0, 160),
          selected: selectedMiddleRootIds.has(item.id)
        }));
        const isUnderUnclassifiedRoot = (opaqueId) => {
          let localId = fullSnapshot.localIdByOpaqueId.get(opaqueId);
          const visited = new Set();
          while (localId && !visited.has(localId)) {
            if (isInstanceStructurePlan
              ? isUnclassifiedInstanceTop(classById.get(localId), localId)
              : localId === 't_0') return true;
            visited.add(localId);
            localId = parentByChild.get(localId);
          }
          return false;
        };
        const eligibleDestinations = existingMiddleParents.filter((item) => item.selected);
        const sharedEligibleParents = [
          ...structureClasses.filter((item) => item.type === 'top'
            && fullSnapshot.localIdByOpaqueId.get(item.id) !== 't_0'),
          ...((isInstanceStructurePlan && fullSnapshot.context?.referenceHierarchy === true)
            ? (fullSnapshot.context?.classes || []).filter((item) => item.access === 'reference_only' && item.type === 'top'
              && fullSnapshot.localIdByOpaqueId.get(item.id) !== 't_0')
            : []),
          ...existingMiddleParents.filter((item) => !isUnderUnclassifiedRoot(item.id)),
          ...structureClasses.filter((item) => item.type === 'middle'
            && fixedRootIds.has(fullSnapshot.localIdByOpaqueId.get(item.id)))
        ].filter((item, index, items) => items.findIndex((candidate) => candidate.id === item.id) === index)
          .map((item) => ({ id: item.id, label: String(item.label || '').slice(0, 160), type: item.type, access: item.access }));
        const eligibleParents = isInstanceStructurePlan
          ? buildInstanceUpperClassParents({
            editableClasses: structureClasses.filter((item) => item.type === 'top'),
            referenceClasses: fullSnapshot.context?.referenceHierarchy === true
              ? (scopeClasses || []).filter((item) => item.access === 'reference_only' && item.type === 'top')
              : [],
            localIdByOpaqueId: fullSnapshot.localIdByOpaqueId
          })
          : sharedEligibleParents;
        const useExistingStructure = work.structureContextMode === 'use_existing_structure';
        const oldMiddleGroups = new Map();
        if (useExistingStructure) {
          for (const target of (fullSnapshot.context?.classes || []).filter((item) => item.access === 'editable')) {
            let current = target;
            const visited = new Set();
            while (current && !visited.has(current.id) && current.type !== 'middle') {
              visited.add(current.id);
              current = current.parentId ? classByOpaqueId.get(current.parentId) : null;
            }
            if (current?.type !== 'middle') continue;
            if (fixedRootIds.has(fullSnapshot.localIdByOpaqueId.get(current.id))) continue;
            if (!oldMiddleGroups.has(current.id)) oldMiddleGroups.set(current.id, {
              id: current.id, label: String(current.label || '').slice(0, 160), parentId: current.parentId || null,
              targetCount: 0, examples: []
            });
            const group = oldMiddleGroups.get(current.id);
            group.targetCount += 1;
            group.examples.push({ type: target.type, label: String(target.label || '') });
          }
        }
        const existingStructureContext = useExistingStructure ? {
          fixedRoots: structureClasses.filter((item) => fixedRootIds.has(fullSnapshot.localIdByOpaqueId.get(item.id)))
            .map((item) => ({ id: item.id, type: item.type, label: String(item.label || '').slice(0, 160),
              isUnclassified: isInstanceStructurePlan
                ? isUnclassifiedInstanceTop(item, fullSnapshot.localIdByOpaqueId.get(item.id))
                : fullSnapshot.localIdByOpaqueId.get(item.id) === 't_0' })),
          referenceHierarchy: isInstanceStructurePlan && fullSnapshot.context?.referenceHierarchy === true
            ? (fullSnapshot.context.classes || []).filter((item) => ['top', 'middle'].includes(item.type))
              .map((item) => ({ id: item.id, type: item.type, parentId: item.parentId || null,
                label: String(item.label || '').slice(0, 160), access: item.access,
                isUnclassified: isUnclassifiedInstanceTop(item, fullSnapshot.localIdByOpaqueId.get(item.id)) }))
            : [],
          oldMiddleClasses: [...oldMiddleGroups.values()],
          eligibleParents,
          eligibleDestinations
        } : null;
        const eligibleParentIds = new Set(eligibleParents.map((item) => item.id));
        const rootParentLocalIdByGroupKey = new Map([...fixedRootIds].sort((left, right) => String(left).localeCompare(String(right)))
          .map((id, index) => [`R${index + 1}`, id]));
        const rootParentOpaqueIdByGroupKey = new Map([...rootParentLocalIdByGroupKey]
          .map(([key, id]) => [key, fullSnapshot.opaqueIdByLocalId.get(id)]).filter(([, id]) => id));
        const rootGroupKeyByRootOpaqueId = new Map([...rootParentOpaqueIdByGroupKey].map(([key, id]) => [id, key]));
        const rootGroupKeyByRootLocalId = new Map([...rootParentLocalIdByGroupKey].map(([key, id]) => [id, key]));
        const savedTemporaryKeysById = new Map((savedStructure?.categories || [])
          .filter((item) => ['new_top', 'new_middle'].includes(item.kind) && item.tempId)
          .map((item) => [item.tempId, item.key
            || (String(item.tempId).startsWith('reorg-middle-') ? item.tempId.slice('reorg-middle-'.length) : item.tempId)]));
        const previousStructure = reviseStructure && savedStructureContractMatches
          ? (savedStructure?.categories || []).filter((item) => ['new_top', 'new_middle', 'existing_middle'].includes(item.kind)).map((item) => ({
            kind: item.kind,
            key: ['new_top', 'new_middle'].includes(item.kind) ? savedTemporaryKeysById.get(item.tempId) || null : null,
            classId: item.kind === 'existing_middle' ? fullSnapshot.opaqueIdByLocalId.get(item.classId) || null : null,
            selectionKey: ['new_top', 'new_middle'].includes(item.kind)
              ? `new:${savedTemporaryKeysById.get(item.tempId) || item.tempId}`
              : `existing:${fullSnapshot.opaqueIdByLocalId.get(item.classId) || item.classId}`,
            label: item.label,
            parentId: item.kind === 'new_top' ? (isInstanceStructurePlan ? null : item.rootKey || null) : item.parentKey ? null
              : item.parentId && !savedTemporaryKeysById.has(item.parentId)
                ? rootGroupKeyByRootLocalId.get(item.parentId)
                  || fullSnapshot.opaqueIdByLocalId.get(item.parentId) || null : null,
            parentKey: item.parentKey || savedTemporaryKeysById.get(item.parentId) || null,
            groupKey: item.kind === 'new_top' && isInstanceStructurePlan ? item.rootKey || null : null,
            criteria: item.criteria
          }))
          : null;
        const selectedStructureNodes = Array.isArray(workContext.selectedStructureNodes)
          ? workContext.selectedStructureNodes.filter((item) => typeof item?.key === 'string' && item.key)
          : [];
        const revisionScope = reviseStructure
          ? selectedStructureNodes.length ? 'partial' : 'full'
          : 'initial';
        const candidates = createReorganizationStructureInputCandidates({
          objective: work.objective, latestInstruction: reviseStructure ? message : work.objective, targetTypes: fullSnapshot.targetTypes,
          conversationMemo: work.conversationMemo || null,
          summarizeTargets: (limits) => reorganizationStructureSummary(fullSnapshot, {
            ...limits, rootGroupKeyByRootId: rootGroupKeyByRootOpaqueId
          }),
          fixedRoots: [...rootParentLocalIdByGroupKey].map(([key, id]) => ({
            key, id: fullSnapshot.opaqueIdByLocalId.get(id), type: classById.get(id)?.type,
            label: String(classById.get(id)?.label || '').slice(0, 160),
            isUnclassified: isInstanceStructurePlan ? isUnclassifiedInstanceTop(classById.get(id), id) : id === 't_0'
          })),
          existingStructureContext,
          previousStructure,
          revisionScope, selectedStructureNodes
        });
        const structureRequest = await requestReorganizationStructurePlan({
          client, config, candidates, responseSchema: REORGANIZATION_PLAN_SCHEMA,
          maxRequestBytes: MAX_PROPOSAL_REQUEST_BYTES, signal, onProgress,
          structurePartitioningCheckpoint: work.checkpoint?.structurePartitioning,
          structurePartitioningScopeSignature: scopeSignature,
          onPartitionCheckpoint: (state) => onCheckpoint?.({ structurePartitioning: state }),
          requireText,
        normalizePlan: (plan, { phase } = {}) => {
          let categories = Array.isArray(plan?.categories) ? [...plan.categories] : [];
          if (phase === 'initial' && reviseStructure && previousStructure?.length) {
            structureRevisionWasEmpty = categories.length === 0;
            const resetDraft = resetDraftNewStructureCategories(
              categories, previousStructure, revisionScope, selectedStructureNodes
            );
            categories = resetDraft.categories;
            preservedPreviousStructureCount = resetDraft.preservedExistingCount + resetDraft.preservedNewCount;
          }
          if (reviseStructure) {
            categories = applyDirectStructureLabelOverrides(categories, selectedStructureNodes, previousStructure);
          }
          if (isInstanceStructurePlan) {
            const unclassifiedGroupKeyForParent = (value) => {
              if (typeof value !== 'string' || !value) return null;
              const groupedRootId = rootParentLocalIdByGroupKey.get(value);
              if (groupedRootId && isUnclassifiedInstanceTop(classById.get(groupedRootId), groupedRootId)) return value;
              let localId = fullSnapshot.localIdByOpaqueId.get(value) || value;
              const visited = new Set();
              while (localId && !visited.has(localId)) {
                if (isUnclassifiedInstanceTop(classById.get(localId), localId)) {
                  return rootGroupKeyByRootLocalId.get(localId)
                    || [...rootParentLocalIdByGroupKey].find(([, rootId]) => rootId === localId)?.[0]
                    || null;
                }
                visited.add(localId);
                localId = parentByChild.get(localId);
              }
              return null;
            };
            categories = categories.map((item) => {
              if (item?.k === 'new_top') {
                const groupKey = unclassifiedGroupKeyForParent(item.p);
                return groupKey ? { ...item, p: groupKey, q: null } : item;
              }
              if (item?.k === 'new_middle' && item.c == null) {
                const groupKey = unclassifiedGroupKeyForParent(item.p);
                if (groupKey) return { ...item, k: 'new_top', c: null, p: groupKey, q: null };
              }
              return item;
            });
          }
          return { ...plan, categories };
        },
        findInvalidDestinations: (parsedPlan) => {
          const rawCategories = Array.isArray(parsedPlan?.categories) ? parsedPlan.categories : [];
          const newCategoriesByKey = new Map();
          const newKeyCounts = new Map();
          rawCategories.filter((item) => ['new_top', 'new_middle'].includes(item?.k) && typeof item.i === 'string')
            .forEach((item) => {
              newKeyCounts.set(item.i, (newKeyCounts.get(item.i) || 0) + 1);
              newCategoriesByKey.set(item.i, item);
            });
          const existingCategoryIds = new Set();
          const issuesByCategory = new Map();
          const addIssue = (item, reason) => {
            if (!issuesByCategory.has(item)) issuesByCategory.set(item, []);
            issuesByCategory.get(item).push(reason);
          };
          const nodeKeyForCategory = (item) => item?.k === 'existing_middle'
            ? (typeof item.c === 'string' && item.c ? `existing:${item.c}` : null)
            : ['new_top', 'new_middle'].includes(item?.k) && typeof item.i === 'string' && item.i ? `new:${item.i}` : null;
          const parentNodeForCategory = (item) => {
            if (item?.k === 'new_top') return null;
            if (item?.q) return newCategoriesByKey.has(item.q) ? `new:${item.q}` : null;
            if (item?.p) {
              const localId = rootParentLocalIdByGroupKey.get(item.p)
                || fullSnapshot.localIdByOpaqueId.get(item.p);
              const opaqueId = fullSnapshot.opaqueIdByLocalId.get(localId);
              return opaqueId ? `existing:${opaqueId}` : null;
            }
            if (item?.k === 'existing_middle') {
              const candidate = eligibleDestinations.find((destination) => destination.id === item.c);
              return candidate?.parentId ? `existing:${candidate.parentId}` : null;
            }
            return null;
          };
          const plannedParentByNode = new Map();
          for (const item of rawCategories) {
            const nodeKey = nodeKeyForCategory(item);
            const parentNodeKey = parentNodeForCategory(item);
            if (nodeKey && parentNodeKey) plannedParentByNode.set(nodeKey, parentNodeKey);
          }
          const parentNodeFor = (nodeKey) => {
            if (plannedParentByNode.has(nodeKey)) return plannedParentByNode.get(nodeKey);
            if (!nodeKey.startsWith('existing:')) return null;
            const localId = fullSnapshot.localIdByOpaqueId.get(nodeKey.slice('existing:'.length));
            const parentLocalId = localId ? parentByChild.get(localId) : null;
            const parentOpaqueId = parentLocalId ? fullSnapshot.opaqueIdByLocalId.get(parentLocalId) : null;
            return parentOpaqueId ? `existing:${parentOpaqueId}` : null;
          };
          for (const item of rawCategories) {
            const startNode = nodeKeyForCategory(item);
            if (!startNode) continue;
            let currentNode = startNode;
            const visited = new Set();
            while (currentNode) {
              if (visited.has(currentNode)) {
                addIssue(item, '分類先と親の関係に循環があります');
                break;
              }
              visited.add(currentNode);
              currentNode = parentNodeFor(currentNode);
            }
          }
          for (const item of rawCategories) {
            if (!item || !['new_top', 'new_middle', 'existing_middle'].includes(item.k)) {
              addIssue(item, '分類先の種別がnew_top、new_middle、existing_middleのいずれでもありません');
              continue;
            }
            if (!String(item.n || '').trim()) addIssue(item, '分類先の名称nが空です');
            if (!String(item.r || '').trim()) addIssue(item, '分類基準rが空です');
            if (item.k === 'new_top') {
              const groupKey = item.p;
              const groupRootId = groupKey ? rootParentLocalIdByGroupKey.get(groupKey) : null;
              const groupRoot = groupRootId ? classById.get(groupRootId) : null;
              const isUnclassifiedRoot = isInstanceStructurePlan
                ? isUnclassifiedInstanceTop(groupRoot, groupRootId)
                : groupRootId === 't_0';
              if (!groupKey || !isUnclassifiedRoot) {
                addIssue(item, '新設上位クラスは未分類ルートのgroup.keyにだけ指定できます');
              }
              if (item.q !== null || item.c !== null || typeof item.i !== 'string'
                || !/^[A-Za-z0-9_-]{1,40}$/u.test(item.i) || newKeyCounts.get(item.i) !== 1) {
                addIssue(item, '新設上位クラスのキー・IDまたは親指定が不正です');
              }
              continue;
            }
            if (item?.k === 'new_middle') {
              const proposedNewParent = item.q ? newCategoriesByKey.get(item.q) : null;
              const proposedExistingParent = item.p ? eligibleParents.find((parent) => parent.id === item.p) : null;
              const hasValidParent = isInstanceStructurePlan
                ? item.q
                  ? isInstanceTerminalParent({ parentKind: proposedNewParent?.k })
                  : eligibleParentIds.has(item.p) && isInstanceTerminalParent(proposedExistingParent)
                : item.q
                  ? Boolean(proposedNewParent)
                  : (rootParentLocalIdByGroupKey.has(item.p) && rootParentLocalIdByGroupKey.get(item.p) !== 't_0')
                    || eligibleParentIds.has(item.p);
              if (!hasValidParent) {
                addIssue(item, isInstanceStructurePlan
                  ? '末端クラスの親は未分類以外の既存上位クラス、または新設上位クラスにしてください'
                  : '新設分類先の親が固定ルートのgroup.keyまたは新設分類先のiに一致しません');
              }
              if (typeof item.i !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/u.test(item.i)
                || newKeyCounts.get(item.i) !== 1 || item.c !== null || (item.q && item.p !== null)) {
                addIssue(item, '新設分類先のキー・IDまたは親指定が不正です');
              }
              continue;
            }
            if (item?.k !== 'existing_middle') continue;
            const candidate = eligibleDestinations.find((destination) => destination.id === item.c);
            const localId = fullSnapshot.localIdByOpaqueId.get(item.c);
            const parentLocalId = candidate?.parentId
              ? fullSnapshot.localIdByOpaqueId.get(candidate.parentId) : null;
            const proposedParent = item.q
              ? rawCategories.find((category) => ['new_top', 'new_middle'].includes(category?.k) && category.i === item.q)
              : item.p ? eligibleParents.find((parent) => parent.id === item.p)
                : eligibleParents.find((parent) => parent.id === candidate?.parentId);
            const invalidReasons = [];
            if (!useExistingStructure) invalidReasons.push('既存構造を候補に含めない設定です');
            if (!candidate || candidate.type !== 'middle' || !localId || !parentLocalId) invalidReasons.push('既存クラスIDが許可された候補に含まれていません');
            if ((isInstanceStructurePlan
              ? isUnclassifiedInstanceTop(classById.get(parentLocalId), parentLocalId)
              : parentLocalId === 't_0') && item.q == null) invalidReasons.push('未分類を親にせず、新設上位クラスの下へ配置してください');
            if ((isInstanceStructurePlan
              ? [...rootParentLocalIdByGroupKey.values()].some((id) => isUnclassifiedInstanceTop(classById.get(id), id))
              : [...rootParentLocalIdByGroupKey.values()].includes('t_0'))
              && isUnderUnclassifiedRoot(item.c) && item.q == null) {
              invalidReasons.push('未分類配下の既存中間クラスを再利用する場合は、新設上位クラスの下へ移動してください');
            }
            if (!selectedMiddleRootIds.has(item.c)) invalidReasons.push('未選択の既存中間クラスは再利用できません');
            if (proposedParent?.id === item.c) invalidReasons.push('既存中間クラス自身を親には指定できません');
            if (isInstanceStructurePlan && (item.q || item.p != null)
              && !isInstanceTerminalParent({
                parentKind: item.q ? proposedParent?.k : undefined,
                parentType: proposedParent?.type,
                parentId: proposedParent?.id,
                parentLabel: proposedParent?.label
              })) {
              invalidReasons.push('末端クラスの親は未分類以外の上位クラスにしてください');
            }
            if (item.i !== null) invalidReasons.push('existing_middleのiがnullではありません');
            if (typeof item.c !== 'string' || !item.c) invalidReasons.push('existing_middleのcに既存クラスIDがありません');
            if (existingCategoryIds.has(item.c)) invalidReasons.push('同じ既存中間クラスが複数回指定されています');
            else if (typeof item.c === 'string' && item.c) existingCategoryIds.add(item.c);
            if (item.p != null && item.q != null) invalidReasons.push('pとqが同時に指定されています');
            if (item.p != null && !eligibleParentIds.has(item.p)) invalidReasons.push('既存親pがeligibleParentsにありません');
            if (item.q != null && !newCategoriesByKey.has(item.q)) invalidReasons.push('新設親qがcategories内のnew_topまたはnew_middle.iにありません');
            invalidReasons.forEach((reason) => addIssue(item, reason));
          }
          for (const [groupKey, rootId] of rootParentLocalIdByGroupKey) {
            const isUnclassifiedRoot = isInstanceStructurePlan
              ? isUnclassifiedInstanceTop(classById.get(rootId), rootId)
              : rootId === 't_0';
            if (!isUnclassifiedRoot) continue;
            const topCategories = rawCategories.filter((item) => item?.k === 'new_top'
              && item.p === groupKey);
            if (!topCategories.length && rawCategories.length) {
              const affected = rawCategories.find((item) => item.p === groupKey)
                || rawCategories[0];
              addIssue(affected, '未分類ルートの対象には新設上位クラスが必要です');
            }
            for (const topCategory of topCategories) {
              const hasChild = rawCategories.some((item) => item !== topCategory
                && ['new_middle', 'existing_middle'].includes(item?.k)
                && item.q === topCategory.i);
              if (!hasChild && !(window.appMode === 'instance' && fullSnapshot.targetTypes?.includes('class')))
                addIssue(topCategory, '新設上位クラスの下に中間クラスを配置してください');
            }
          }
          return rawCategories.filter((item) => issuesByCategory.has(item))
            .map((item) => ({ ...item, invalidReasons: issuesByCategory.get(item) }));
        }
        });
        if (!structureRequest.selectedInput) {
          return { status: 'failed', message: structureRequest.error?.message || '対象を保持したまま構造案入力を分割できませんでした。', metrics: totalMetrics };
        }
        const { rawPlan, metrics: structureMetrics, error: structureError } = structureRequest;
        if (structureError) {
          addMetrics(structureMetrics);
          if (signal?.aborted || structureError?.name === 'AbortError') return { status: 'interrupted', message: '全体構造案の作成を中断しました。', metrics: totalMetrics };
          if (structureError?.code === 'request_too_large') return { status: 'failed', message: structureError.message || '対象を保持したまま構造案入力を分割できませんでした。', metrics: totalMetrics };
          const failureMessage = `全体構造案を作成できませんでした。${String(structureError?.message || '').slice(0, 500)}`;
          const failedStructurePlan = {
            version: 'fixed-reorganization-structure-v17', structureSignature,
            sourceFingerprint: fullSnapshot.fingerprint,
            sourceStateSignature: fullSnapshot.scope?.stateSignature || '',
            targetIds: orderedTargetIds, targetTypes: [...(fullSnapshot.targetTypes || [])].sort(),
            excludedOldMiddleIds: [], categories: [], additions: [],
            rejectedCategories: [{ label: '構造案', criteria: '', reason: failureMessage }]
          };
          const checkpoint = buildPagedReorganizationCheckpoint({
            stage: 'reorganization_structure_validation_failed', pageResultMap, orderedTargetIds,
            dataVersion: work.scope?.dataVersion || '', scopeSignature,
            sourceFingerprint: fullSnapshot.fingerprint,
            sourceStateSignature: fullSnapshot.scope?.stateSignature || '', pageSize, revisionCount,
            structurePlan: failedStructurePlan, structurePlanState: 'planning', pages, classAudit: classAuditInventory
          });
          await onCheckpoint?.(checkpoint);
          return { status: 'failed', message: failureMessage, metrics: totalMetrics, checkpoint };
        }
        if (work.checkpoint?.structurePartitioning) await onCheckpoint?.({ structurePartitioning: null });
        addMetrics(structureMetrics);
        let structureCategories = Array.isArray(rawPlan?.categories) ? [...rawPlan.categories] : [];
        structureCategories = structureCategories.map((item) => item?.k === 'new_middle' && !item.q
          && rootParentOpaqueIdByGroupKey.has(item.p)
          ? { ...item, p: rootParentOpaqueIdByGroupKey.get(item.p) }
          : item);
        const pendingStructureCategories = [...structureCategories];
        const parentFirstStructureCategories = [];
        const availableStructureKeys = new Set();
        while (pendingStructureCategories.length) {
          const readyIndex = pendingStructureCategories.findIndex((item) =>
            !item?.q || availableStructureKeys.has(item.q));
          if (readyIndex < 0) {
            return { status: 'failed', message: '構造案の親子関係を解決できません。親参照が循環しているか、分類先がありません。', metrics: totalMetrics };
          }
          const [item] = pendingStructureCategories.splice(readyIndex, 1);
          parentFirstStructureCategories.push(item);
          if (['new_top', 'new_middle'].includes(item?.k) && typeof item.i === 'string') availableStructureKeys.add(item.i);
        }
        structureCategories = parentFirstStructureCategories;
        const categoryIds = new Set();
        const existingCategoryIds = new Set();
        const temporaryClassIds = new Map();
        const categories = [];
        const rejectedCategories = [];
        const destinationByOpaqueId = new Map(eligibleDestinations.map((item) => [item.id, item]));
        let nextTemporaryClassNumber = 1;
        for (const [categoryIndex, rawItem] of structureCategories.entries()) {
          const item = {
            id: `category-${categoryIndex + 1}`,
            kind: rawItem?.k,
            classId: rawItem?.c,
            key: rawItem?.i,
            tempId: ['new_top', 'new_middle'].includes(rawItem?.k) ? `N${nextTemporaryClassNumber++}` : null,
            label: rawItem?.n,
            parentId: rawItem?.p,
            parentKey: rawItem?.q,
            groupKey: rawItem?.k === 'new_top' ? rawItem?.p : null,
            criteria: rawItem?.r
          };
          if (!item || categoryIds.has(item.id) || !['existing_middle', 'new_middle', 'new_top'].includes(item.kind)
            || !String(item.label || '').trim() || !String(item.criteria || '').trim()) {
            return { status: 'failed', message: '全体構造案の分類先に重複または不完全な項目があります。', metrics: totalMetrics };
          }
          categoryIds.add(item.id);
          let category;
          if (item.kind === 'new_top') {
            const rootGroupKey = isInstanceStructurePlan ? item.groupKey : item.parentId;
            const rootLocalId = rootParentLocalIdByGroupKey.get(rootGroupKey);
            const rootIsUnclassified = isInstanceStructurePlan
              ? isUnclassifiedInstanceTop(classById.get(rootLocalId), rootLocalId)
              : rootLocalId === 't_0';
            if (item.tempId === null || item.key === null || !rootGroupKey || !rootIsUnclassified || item.parentKey !== null
              || item.groupKey !== rootGroupKey
              || item.classId !== null) {
              rejectedCategories.push({
                label: item.label.trim(), criteria: item.criteria.trim(),
                reason: '新設上位クラスは未分類ルートを分類元とする親なしクラスとして指定してください'
              });
              continue;
            }
            const identityError = getNewStructureCategoryIdentityError(item, temporaryClassIds);
            if (identityError) {
              return { status: 'failed', message: `新設上位クラス「${item.label}」の${identityError}。`, metrics: totalMetrics };
            }
            temporaryClassIds.set(item.key, item.tempId);
            category = { id: item.id, kind: item.kind, classId: null, key: item.key, tempId: item.tempId,
              label: item.label.trim(), parentId: null, parentKey: null, rootKey: rootGroupKey,
              criteria: item.criteria.trim() };
          }
          else if (item.kind === 'new_middle') {
            const parentClassId = item.parentKey
              ? (temporaryClassIds.get(item.parentKey) || null)
              : fullSnapshot.localIdByOpaqueId.get(item.parentId);
            const validExistingParent = !item.parentKey && eligibleParentIds.has(item.parentId);
            const validNestedParent = typeof item.parentKey === 'string'
              && /^[A-Za-z0-9_-]{1,40}$/u.test(item.parentKey)
              && temporaryClassIds.has(item.parentKey)
              && (!isInstanceStructurePlan || structureCategories.some((candidate) =>
                candidate.k === 'new_top' && candidate.i === item.parentKey));
            const invalidParent = !parentClassId || (!validExistingParent && !validNestedParent)
              || (item.parentKey && item.parentId !== null);
            if (invalidParent || item.groupKey !== null) {
              rejectedCategories.push({
                label: item.label.trim(), criteria: item.criteria.trim(),
                reason: '新設分類先の親クラスが許可範囲外'
              });
              continue;
            }
            const identityError = getNewStructureCategoryIdentityError(item, temporaryClassIds);
            if (identityError) {
              return { status: 'failed', message: `新設分類先「${item.label}」の${identityError}。`, metrics: totalMetrics };
            }
            temporaryClassIds.set(item.key, item.tempId);
            category = { id: item.id, kind: item.kind, classId: null, key: item.key, tempId: item.tempId,
              label: item.label.trim(), parentId: parentClassId, parentKey: item.parentKey || null, criteria: item.criteria.trim() };
          } else {
            const existing = destinationByOpaqueId.get(item.classId);
            const classId = fullSnapshot.localIdByOpaqueId.get(item.classId);
            const destinationParentId = existing?.parentId ? fullSnapshot.localIdByOpaqueId.get(existing.parentId) : null;
            if (item.tempId !== null || item.key !== null || item.groupKey !== null
              || !classId || !destinationParentId
              || !existing || existing.type !== 'middle' || !eligibleDestinations.some((candidate) =>
                fullSnapshot.localIdByOpaqueId.get(candidate.id) === classId)) {
              let reason = '既存分類先が許可された参照候補に含まれていません';
              if (existing && existing.type !== 'middle') {
                reason = '既存分類先が中間クラスではありません';
              } else if (!destinationParentId) {
                reason = '既存分類先の親クラスを確認できません';
              }
              rejectedCategories.push({ label: item.label.trim(), criteria: item.criteria.trim(), reason });
              continue;
            }
            if (existingCategoryIds.has(classId)) {
              rejectedCategories.push({
                label: item.label.trim(), criteria: item.criteria.trim(), reason: '同じ既存クラスIDが複数の分類先に指定されました'
              });
              continue;
            }
            existingCategoryIds.add(classId);
            const desiredParentId = item.parentKey
              ? temporaryClassIds.get(item.parentKey) || null
              : item.parentId ? fullSnapshot.localIdByOpaqueId.get(item.parentId) : destinationParentId;
            const validDesiredParent = desiredParentId && (item.parentKey
              ? temporaryClassIds.has(item.parentKey)
              : item.parentId === null || eligibleParentIds.has(item.parentId));
            if (!validDesiredParent) {
              rejectedCategories.push({ label: item.label.trim(), criteria: item.criteria.trim(), reason: '既存中間クラスの新しい親が許可範囲外' });
              continue;
            }
            category = { id: item.id, kind: item.kind, classId, tempId: null,
              label: existing.label, parentId: desiredParentId, parentKey: item.parentKey || null,
              currentParentId: destinationParentId, criteria: item.criteria.trim() };
          }
          categories.push(category);
        }
        const additions = categories.filter((item) => ['new_top', 'new_middle'].includes(item.kind)).map((item) => ({
          temporaryId: item.tempId, label: item.label, parentId: item.parentId,
          classType: item.kind === 'new_top' ? 'top' : 'middle', description: item.criteria
        }));
        fixedStructurePlan = {
          version: 'fixed-reorganization-structure-v17', structureSignature,
          ...(isInstanceStructurePlan ? { structureContract: INSTANCE_REORGANIZATION_STRUCTURE_CONTRACT } : {}),
          structureContextMode: work.structureContextMode || 'selected_targets_only',
          sourceFingerprint: fullSnapshot.fingerprint, sourceStateSignature: fullSnapshot.scope?.stateSignature || '',
          rootIds: [...(fullSnapshot.scope?.rootIds || [])],
          targetIds: orderedTargetIds,
          targetTypes: [...(fullSnapshot.targetTypes || [])].sort(),
          excludedOldMiddleIds: [...excludedOldMiddleIds].sort(),
          categories, additions, rejectedCategories
        };
      }
      fixedStructurePlan.rejectedCategories ||= [];
      if (fixedStructurePlan.rejectedCategories.length
        || (!fixedStructurePlan.categories.length && !reorganizationMoveDestinations.length)) {
        structurePlanState = 'planning';
        const failureMessage = fixedStructurePlan.rejectedCategories.length
          ? `構造案の分類先を確定できませんでした。${fixedStructurePlan.rejectedCategories
            .map((item) => `${item.label}: ${item.reason}`).join(' / ').slice(0, 700)}`
          : '構造案の分類先が空のため、移動判定へ進めませんでした。もう一度構造案を作成してください。';
        const checkpoint = buildPagedReorganizationCheckpoint({
          stage: 'reorganization_structure_validation_failed', pageResultMap, orderedTargetIds,
          dataVersion: work.scope?.dataVersion || '', scopeSignature,
          sourceFingerprint: fullSnapshot.fingerprint,
          sourceStateSignature: fullSnapshot.scope?.stateSignature || '', pageSize, revisionCount,
          structurePlan: fixedStructurePlan, structurePlanState, pages, classAudit: classAuditInventory
        });
        await onCheckpoint?.(checkpoint);
        return { status: 'failed', message: failureMessage, metrics: totalMetrics, checkpoint };
      }
      fixedStructurePlan.preservedOldMiddleIds = [...new Set([
        ...(fixedStructurePlan.preservedOldMiddleIds || []),
        ...classes.filter((item) => item.type === 'middle' && structureScopeIds.has(item.id)
          && !fixedRootIds.has(item.id)).map((item) => item.id)
      ])].filter((id) => classes.some((item) => item.id === id && item.type === 'middle')).sort();
      const reusedOldMiddleIds = new Set((fixedStructurePlan.categories || [])
        .filter((item) => item.kind === 'existing_middle')
        .map((item) => item.classId).filter(Boolean));
      fixedStructurePlan.cleanupDeletions = fixedStructurePlan.preservedOldMiddleIds
        .filter((id) => !reusedOldMiddleIds.has(id));
      fixedStructurePlan.excludedOldMiddleIds = [];
      const selectedTargetIds = new Set(orderedTargetIds);
      fixedStructurePlan.cleanupEditableIds = [];
      fixedStructurePlan.moves = (fixedStructurePlan.categories || [])
        .filter((item) => item.kind === 'existing_middle' && item.currentParentId && item.parentId
          && item.currentParentId !== item.parentId && !selectedTargetIds.has(item.classId))
        .map((item) => ({ type: 'moveClass', classId: item.classId, destinationId: item.parentId }));
      const structureParentIds = [
        ...fixedStructurePlan.additions.map((item) => item.parentId),
        ...fixedStructurePlan.categories.filter((item) => item.kind === 'existing_middle')
          .flatMap((item) => [item.classId, item.parentId]),
        ].filter((id) => id && classes.some((item) => item.id === id));
      let checkpointWrite = Promise.resolve();
      const persistPageState = async (stage, lastFailure = null) => {
        const saveMeasurement = startReorganizationMeasurement(work.conversationId);
        const buildStartedAt = saveMeasurement ? globalThis.performance?.now?.() ?? Date.now() : null;
        const checkpoint = buildPagedReorganizationCheckpoint({
          stage, pageResultMap, orderedTargetIds, dataVersion: work.scope?.dataVersion || '',
          scopeSignature, sourceFingerprint: fullSnapshot?.fingerprint || '',
          sourceStateSignature: fullSnapshot?.scope?.stateSignature || '', pageSize, revisionCount,
          structurePlan: fixedStructurePlan, structurePlanState, structureApproval, pages, classAudit: classAuditInventory
        }, work.conversationId);
        if (lastFailure) checkpoint.lastFailure = {
          code: String(lastFailure.code || 'REORGANIZATION_PROPOSAL_ASSEMBLY_FAILED').slice(0, 100),
          message: String(lastFailure.message || '').slice(0, 1200),
          occurredAt: Date.now()
        };
        const checkpointBuildMs = saveMeasurement
          ? (globalThis.performance?.now?.() ?? Date.now()) - buildStartedAt : null;
        checkpointWrite = checkpointWrite.then(() => onCheckpoint?.(checkpoint));
        await checkpointWrite;
        if (saveMeasurement) {
          reportReorganizationMeasurement('page_checkpoint_save', saveMeasurement, {
            completedPages: pages.filter((page) => page.status === 'completed').length,
            totalPages: pages.length,
            completedTargets: checkpoint.completedIds.length,
            remainingTargets: checkpoint.remainingIds.length
          });
          const memory = globalThis.performance?.memory;
          recordReorganizationPerformanceValues({
            phase: 'checkpoint_build',
            completedPages: pages.filter((page) => page.status === 'completed').length,
            totalPages: pages.length,
            completedTargets: checkpoint.completedIds.length,
            remainingTargets: checkpoint.remainingIds.length,
            checkpointBuildMs,
            heapUsedBytes: Number.isFinite(memory?.usedJSHeapSize) ? memory.usedJSHeapSize : null,
            heapLimitBytes: Number.isFinite(memory?.jsHeapSizeLimit) ? memory.jsHeapSizeLimit : null
          }, work.conversationId);
        }
        return checkpoint;
      };
      await persistPageState('reorganization_structure_completed');
      if (structureApproval !== 'approved') {
        if (approvesStructure) {
          structureApproval = 'approved';
          structurePlanState = 'ready';
          await persistPageState('reorganization_structure_approved');
        } else if (cancelsStructure) {
          return {
            status: 'completed', message: '再編を中止しました。移動判定と変更案は作成していません。',
            checkpoint: work.checkpoint, metrics: totalMetrics
          };
        } else {
          const structureNodeKey = (category) => ['new_top', 'new_middle'].includes(category.kind)
            ? `new:${category.key}` : `existing:${fullSnapshot.opaqueIdByLocalId.get(category.classId) || category.classId}`;
          const categoryKeyByParentId = new Map(fixedStructurePlan.categories.flatMap((category) => [
            [category.id, structureNodeKey(category)],
            ...(['new_top', 'new_middle'].includes(category.kind)
              ? [[category.tempId, structureNodeKey(category)]] : [[category.classId, structureNodeKey(category)]])
          ]));
          const upperClasses = new Map();
          fixedStructurePlan.categories.forEach((category) => {
            const parentId = category.parentId;
            const parentClass = classes.find((item) => item.id === parentId && item.type === 'top');
            if (parentClass) upperClasses.set(parentClass.id, parentClass);
          });
          const upperStructureItems = [...upperClasses.values()].map((item) => {
            const key = `upper:${fullSnapshot.opaqueIdByLocalId.get(item.id) || item.id}`;
            categoryKeyByParentId.set(item.id, key);
            return { key, selectionId: null, parentKey: null, label: item.label, kind: window.appMode === 'instance' ? 'トップ' : '上位クラス', criteria: '', readOnly: true };
          });
          const fixedMiddleRootItems = [...fixedRootIds]
            .map((id) => classes.find((item) => item.id === id && item.type === 'middle'))
            .filter(Boolean)
            .map((item) => {
              const key = `fixed-middle:${fullSnapshot.opaqueIdByLocalId.get(item.id) || item.id}`;
              categoryKeyByParentId.set(item.id, key);
              return {
                key, selectionId: null, parentKey: null, label: item.label,
                kind: window.appMode === 'instance' ? '選択したクラス' : '選択した中間クラス',
                criteria: 'このクラスの配下を再編します。クラス自体は変更しません。', readOnly: true
              };
            });
          let structureItems = [...upperStructureItems, ...fixedMiddleRootItems, ...fixedStructurePlan.categories.map((category) => {
            return {
              key: structureNodeKey(category),
              selectionId: ['new_top', 'new_middle'].includes(category.kind)
                ? category.tempId
                : fullSnapshot.opaqueIdByLocalId.get(category.classId) || category.classId,
              parentKey: categoryKeyByParentId.get(category.parentId) || null,
              label: category.label,
              kind: category.kind === 'new_top' ? window.appMode === 'instance' ? '新設トップ' : '新設上位クラス'
                : category.kind === 'new_middle'
                  ? window.appMode === 'instance' ? '新設クラス' : '新設中間クラス'
                  : '既存',
              criteria: category.criteria
            };
          })];
          if (!structureItems.length && reorganizationMoveDestinations.length) {
            structureItems = [{
              key: 'structure:none', selectionId: null, parentKey: null, label: '構造変更なし',
              kind: '情報', criteria: '参照先候補を移動先として、対象クラスの行き先を判定します。', readOnly: true
            }];
          }
          const rejectedGroups = new Map();
          (fixedStructurePlan.rejectedCategories || []).forEach((item) => {
            const reason = item.reason || '候補条件を確認できませんでした';
            if (!rejectedGroups.has(reason)) rejectedGroups.set(reason, []);
            if (item.label && !rejectedGroups.get(reason).includes(item.label)) rejectedGroups.get(reason).push(item.label);
          });
          const rejectedNote = rejectedGroups.size
            ? `\n\n候補条件を満たさない分類先は構造案から除外します。${[...rejectedGroups]
              .map(([reason, labels]) => `${labels.join('、')}：${reason}`).join('。')}。該当する対象は移動先判定で保留します。`
            : '';
          const scopeNotice = work.checkpoint?.scopeRestorationNotice
            ? `対象範囲が確認済み案の${work.checkpoint.scopeRestorationNotice.previousTargetCount}件から${work.checkpoint.scopeRestorationNotice.currentTargetCount}件に変わったため、構造案を作り直しました。\n\n`
            : '';
          const question = fixedStructurePlan.categories.length
            ? `${scopeNotice}再編後の構造案を確認してください。修正内容はチャットで依頼できます。${rejectedNote}`
            : `構造案では追加・変更なしです。${reorganizationMoveDestinations.length
              ? '参照先候補から対象クラスの移動先を判定します。修正したい場合は内容を入力してください。'
              : '移動先候補がないため、再編案を作成できません。修正内容を入力してください。'}${rejectedNote}`;
          await persistPageState('reorganization_structure_awaiting_approval');
          recordReorganizationPerformanceValues({
            phase: 'reorganization_flow', flowStage: 'structure_awaiting_approval'
          }, work.conversationId);
          return {
            status: 'awaiting_user', message: question,
            pendingInteraction: {
              id: 'reorganization-structure-approval', question,
              options: ['この構造案で続ける', '再編を中止する'], structureItems
            },
            checkpoint: work.checkpoint, metrics: totalMetrics
          };
        }
      } else {
        structurePlanState = 'ready';
        await persistPageState('reorganization_plan_ready');
      }
      if (structureApproval === 'approved' && Array.isArray(workContext.excludedStructureNodeIds)
        && workContext.excludedStructureNodeIds.length && !fixedStructurePlan.structureApplied) {
        const excludedIds = new Set(workContext.excludedStructureNodeIds);
        const getCategoryIds = (category) => [
          category.tempId,
          category.classId,
          category.classId ? fullSnapshot.opaqueIdByLocalId.get(category.classId) : null,
          category.id
        ].filter(Boolean);
        const originalCategories = [...(fixedStructurePlan.categories || [])];
        const isExcluded = (category) => getCategoryIds(category).some((id) => excludedIds.has(id));
        const excludedCategories = new Set(originalCategories.filter(isExcluded));
        const isUnderExcludedTop = (category) => {
          let parentId = category.parentId;
          const visited = new Set();
          while (parentId && !visited.has(parentId)) {
            visited.add(parentId);
            const parent = originalCategories.find((candidate) => getCategoryIds(candidate).includes(parentId));
            if (!parent) return false;
            if (parent.kind === 'new_top' && excludedCategories.has(parent)) return true;
            parentId = parent.parentId;
          }
          return false;
        };
        const categories = originalCategories.filter((category) => !excludedCategories.has(category)
          && !isUnderExcludedTop(category));
        for (const category of categories) {
          let parentId = category.parentId;
          let parentKey = category.parentKey;
          const seenParents = new Set();
          while (true) {
            const excludedParent = originalCategories.find((candidate) => excludedCategories.has(candidate)
              && candidate.kind !== 'new_top'
              && getCategoryIds(candidate).includes(parentId));
            if (!excludedParent || seenParents.has(excludedParent)) break;
            seenParents.add(excludedParent);
            parentId = excludedParent.parentId;
            parentKey = excludedParent.parentKey;
          }
          category.parentId = parentId;
          category.parentKey = parentKey;
        }
        fixedStructurePlan.categories = categories;
        fixedStructurePlan.additions = categories.filter((item) => ['new_top', 'new_middle'].includes(item.kind)).map((item) => ({
          temporaryId: item.tempId, label: item.label, parentId: item.parentId,
          classType: item.kind === 'new_top' ? 'top' : 'middle', description: item.criteria
        }));
        const omittedExistingIds = new Set(originalCategories.filter((item) => !categories.includes(item)
          && item.kind === 'existing_middle').map((item) => item.classId).filter(Boolean));
        const keptExistingIds = new Set(categories.filter((item) => item.kind === 'existing_middle')
          .map((item) => item.classId).filter(Boolean));
        const excludedLocalIds = new Set([...excludedIds].map((id) => fullSnapshot.localIdByOpaqueId.get(id) || id));
        omittedExistingIds.forEach((id) => excludedLocalIds.add(id));
        fixedStructurePlan.cleanupDeletions = (fixedStructurePlan.preservedOldMiddleIds || [])
          .filter((id) => !keptExistingIds.has(id) && !excludedLocalIds.has(id));
        const selectedTargetIds = new Set(orderedTargetIds);
        fixedStructurePlan.moves = categories
          .filter((item) => item.kind === 'existing_middle' && item.currentParentId && item.parentId
            && item.currentParentId !== item.parentId && !selectedTargetIds.has(item.classId))
          .map((item) => ({ type: 'moveClass', classId: item.classId, destinationId: item.parentId }));
      }
      const pendingStructureOperations = !fixedStructurePlan.structureApplied
        ? [...(fixedStructurePlan.additions || []), ...(fixedStructurePlan.moves || [])]
        : [];
      if (structureApproval === 'approved' && pendingStructureOperations.length) {
        recordReorganizationPerformanceValues({
          phase: 'reorganization_flow', flowStage: 'structure_and_move_preview'
        }, work.conversationId);
      }
      recordReorganizationPerformanceValues({
        phase: 'reorganization_flow', flowStage: 'move_judgment_started'
      }, work.conversationId);
      const runPage = createReorganizationPageRunner({
        editorContext, fullSnapshot, work, workContext, plan, message, signal, onProgress,
        structurePlan: fixedStructurePlan, structureParentIds, reorganizationMoveDestinations, classes, buildProposalInUnit,
        addMetrics, totalMetrics, summarizePage: summarizeReorganizationPage,
        getPages: () => pages, setPages: (nextPages) => { pages = nextPages; },
        pageResultMap, persistPageState
      });
      const currentProposalFingerprint = () => {
        const state = editorContext.editor.getState();
        return JSON.stringify({ classes: state.classes, relations: state.relations });
      };
      const pageQueue = [...pages].filter((page) => !pageResultMap.has(page.id));
      const prepareReviewableProposals = (combined) => {
        const connected = connectAlternativeGroups(combined.proposals, combined.alternativeGroups);
        return prepareReviewableReorganizationProposals(
          connected.proposals, connected.alternativeGroups, editorContext.editor, work.id, fixedStructurePlan
        );
      };
      for (let offset = 0; offset < pageQueue.length; offset += REORGANIZATION_PAGE_CONCURRENCY) {
        const batch = pageQueue.slice(offset, offset + REORGANIZATION_PAGE_CONCURRENCY);
        const outcomes = await Promise.all(batch.map((page) => runPage(page)));
        let terminal = null;
        let failedPage = null;
        let completedPageInBatch = false;
        for (let index = 0; index < outcomes.length; index += 1) {
          const page = batch[index];
          const outcome = outcomes[index];
          if (outcome.terminal) {
            terminal ||= outcome.terminal;
          } else if (outcome.failed) {
            const failed = outcome.page || page;
            failed.status = 'failed';
            failed.error = String(outcome.error?.message || 'ページ評価に失敗しました。').slice(0, 1000);
            failed.details = outcome.details || outcome.error?.diagnosticDetails || null;
            failedPage ||= failed;
          } else if (outcome.result) {
            page.status = 'completed';
            page.result = outcome.result;
            pageResultMap.set(page.id, outcome.result);
            completedPageInBatch = true;
          }
        }
        if (terminal) return terminal;
        if (failedPage) {
          await persistPageState('reorganization_page_failed');
          const failedIds = failedPage.targetIds;
          const classById = new Map(classes.map((item) => [item.id, item]));
          const partialReviews = [...pageResultMap.values()].flatMap((result) => result.targetReviews || []);
          const seen = new Set(partialReviews.map((review) => review.targetId));
          for (const targetId of failedIds) if (!seen.has(targetId)) partialReviews.push({
            targetId, targetLabel: classById.get(targetId)?.label || targetId,
            disposition: 'unprocessed', reason: failedPage.error
          });
          return {
            status: 'failed', message: `再編ページ${failedPage.id}の評価に失敗したため、全体案を作成できません。${failedPage.error}`,
            errorCode: typeof failedPage.details?.kind === 'string' ? failedPage.details.kind.toUpperCase() : 'REORGANIZATION_PAGE_FAILED',
            ...(failedPage.details ? { details: failedPage.details } : {}),
            targetReviews: partialReviews,
            checkpoint: { stage: 'reorganization_page_failed', cursor: partialReviews.length, completedIds: [...seen], remainingIds: orderedTargetIds.filter((id) => !seen.has(id)), dataVersion: work.scope?.dataVersion || '', pagedReorganization: { version: 'fixed-structure-paged-reorganization-v9', scopeSignature, sourceFingerprint: fullSnapshot.fingerprint, sourceStateSignature: fullSnapshot.scope?.stateSignature || '', pageSize, revisionCount, structurePlan: fixedStructurePlan, structurePlanState, classAudit: updateClassAuditInventory(classAuditInventory, partialReviews), pages } },
            metrics: totalMetrics
          };
        }
        if (completedPageInBatch) await persistPageState('reorganization_page_batch_completed');
      }
      let pageResults = pages.map((page) => pageResultMap.get(page.id) || page.result).filter(Boolean);
      const explicitHoldIds = [...new Set(pageResults.flatMap((result) => result.targetReviews || [])
        .filter((review) => fullSnapshot.context?.referenceHierarchy === true
          ? ['hold', 'unprocessed'].includes(review.disposition)
          : review.disposition === 'hold'
            && ['ai_explicit', 'repair_explicit'].includes(review.holdSource)
            && !String(review.reason || '').includes('旧中間クラス'))
        .map((review) => review.targetId))];
      const holdReviewResults = [];
      const holdReviewPages = createReorganizationPages(explicitHoldIds, pageSize)
        .map((page, index) => ({ ...page, id: `hold-review-${index + 1}`, diagnosticPageNumber: pages.length + index + 1 }));
      const referenceOnlySecondPass = fullSnapshot.context?.referenceHierarchy === true;
      const holdReviewFeedback = referenceOnlySecondPass
        ? 'これは二回目の判定です。初回で移動先を決められなかった対象だけを、確定済み構造案の分類先と参照先候補の両方から再判定してください。いずれかの一覧で適切な移動先を選び、決められない場合は保留にしてください。現状維持は使いません。'
        : 'これは全ページの初回判定後に集約した明示的な保留対象だけの再検討です。確定済みの構造案と分類先を変更せず、この入力に含まれる対象だけを再判定してください。分類先を根拠をもって特定できる場合だけ移動案を返し、決められない場合は保留を維持してください。';
      for (let offset = 0; offset < holdReviewPages.length; offset += REORGANIZATION_PAGE_CONCURRENCY) {
        const batch = holdReviewPages.slice(offset, offset + REORGANIZATION_PAGE_CONCURRENCY);
        const outcomes = await Promise.all(batch.map((page) => runPage(
          page, holdReviewFeedback,
          referenceOnlySecondPass ? '参照先再判定' : '保留再判定',
          referenceOnlySecondPass
        )));
        for (let index = 0; index < outcomes.length; index += 1) {
          const outcome = outcomes[index];
          if (outcome.terminal) return outcome.terminal;
          if (outcome.failed || !outcome.result) {
            continue;
          }
          holdReviewResults.push(outcome.result);
        }
      }
      const reconsideredHoldIds = new Set(holdReviewResults.flatMap((result) =>
        (result.targetReviews || []).filter((review) => review.disposition !== 'unprocessed')
          .map((review) => review.targetId)));
      const unreconsideredHoldIds = new Set(explicitHoldIds.filter((id) => !reconsideredHoldIds.has(id)));
      if (reconsideredHoldIds.size) {
        const retainMovesFor = (result, allowedMoveIds, excludedReviewIds = new Set()) => ({
          ...result,
          targetReviews: (result.targetReviews || []).filter((review) => !excludedReviewIds.has(review.targetId)),
          proposals: (result.proposals || []).map((item) => {
            const operations = (item.operations || []).filter((operation) =>
              operation.type !== 'moveClass' || allowedMoveIds.has(operation.classId));
            if (!operations.some((operation) => operation.type === 'moveClass')) return null;
            const movedIds = new Set(operations.filter((operation) => operation.type === 'moveClass')
              .map((operation) => operation.classId));
            return { ...item, operations, editableIds: (item.editableIds || []).filter((id) => movedIds.has(id)),
              proposal: { ...item.proposal, operations } };
          }).filter(Boolean),
          alternativeGroups: (result.alternativeGroups || []).map((group) => ({
            ...group,
            proposalIds: (group.proposalIds || []).filter((id) => (result.proposals || [])
              .some((item) => item.proposal?.id === id && (item.operations || []).some((operation) =>
                operation.type === 'moveClass' && allowedMoveIds.has(operation.classId))))
          })).filter((group) => group.proposalIds.length > 1)
        });
        pageResults = [
          ...pageResults.map((result) => retainMovesFor(result,
            new Set((result.targetReviews || []).filter((review) => !reconsideredHoldIds.has(review.targetId))
              .map((review) => review.targetId)), reconsideredHoldIds)),
          ...holdReviewResults.map((result) => retainMovesFor(result,
            new Set(explicitHoldIds), unreconsideredHoldIds))
        ];
      }
      const assemblyMeasurement = startReorganizationMeasurement(work.conversationId);
      const assemblyRequestElapsedStartMs = totalMetrics.requestElapsedMs;
      let combined = mergeReorganizationPageResults(pageResults, editorContext.editor, work.id);
      let coverage = verifyPageCoverage(orderedTargetIds, pageResults);
      if (!coverage.valid) return {
        status: 'failed', message: `ページ評価の対象照合に失敗しました（欠落${coverage.missing.length}件、重複${coverage.duplicates.length}件、範囲外${coverage.outOfScope.length}件）。`,
        targetReviews: combined.targetReviews, checkpoint: { stage: 'reorganization_coverage_failed', cursor: combined.targetReviews.length, completedIds: [], remainingIds: coverage.missing, dataVersion: work.scope?.dataVersion || '' }, metrics: totalMetrics
      };
      const hasMoveOperations = (items) => (items || []).some((item) =>
        (item.operations || item.proposal?.operations || []).some((operation) => operation.type === 'moveClass'));
      if (fullSnapshot.context?.referenceHierarchy !== true
        && fixedStructurePlan.additions.length && !hasMoveOperations(combined.proposals)) {
        const unpairedStructureFeedback = window.appMode === 'instance'
          ? '確定済み構造案に新設クラスがありますが、前回判定では移動操作が1件もありませんでした。構造案は変更せず、このページの全インスタンスを再判定してください。各対象は移動・現状維持・保留のいずれかにし、現在の親が構造案内の移動先として適切でない対象を現状維持にしてはいけません。新設クラスへ分類する場合は、その新設先への移動操作を必ず返してください。新設先を使う対象がない場合は、現状維持または保留を正しく返してください。'
          : '確定済み構造案に新設中間クラスがありますが、前回判定では移動操作が1件もありませんでした。構造案は変更せず、このページの全対象を再判定してください。各対象は移動・現状維持・保留のいずれかにし、現在の親が構造案内の移動先として適切でない対象を現状維持にしてはいけません。新設クラスへ分類する場合は、その新設先への移動操作を必ず返してください。新設先を使う対象がない場合は、現状維持または保留を正しく返してください。';
        let retryFailure = null;
        const retryPages = [...pages];
        for (let offset = 0; offset < retryPages.length; offset += REORGANIZATION_PAGE_CONCURRENCY) {
          const batch = retryPages.slice(offset, offset + REORGANIZATION_PAGE_CONCURRENCY);
          const outcomes = await Promise.all(batch.map((page) => runPage(page, unpairedStructureFeedback, '新設移動再判定')));
          for (let index = 0; index < outcomes.length; index += 1) {
            const outcome = outcomes[index];
            const page = batch[index];
            if (outcome.terminal) return outcome.terminal;
            if (outcome.split) continue;
            if (outcome.failed || !outcome.result) {
              retryFailure ||= { page: outcome.page || page, error: outcome.error };
              continue;
            }
            page.status = 'completed';
            page.result = outcome.result;
            pageResultMap.set(page.id, outcome.result);
          }
          if (!retryFailure) await persistPageState('reorganization_structure_move_repair_completed');
          if (retryFailure) break;
        }
        if (retryFailure) {
          const checkpoint = buildPagedReorganizationCheckpoint({
            stage: 'reorganization_structure_move_repair_failed', pageResultMap, orderedTargetIds,
            dataVersion: work.scope?.dataVersion || '', scopeSignature,
            sourceFingerprint: fullSnapshot.fingerprint,
            sourceStateSignature: fullSnapshot.scope?.stateSignature || '', pageSize, revisionCount,
            structurePlan: fixedStructurePlan, structurePlanState, pages, classAudit: classAuditInventory
          });
          await onCheckpoint?.(checkpoint);
          return {
            status: 'failed', message: `新設クラスを含む構造案に移動案がなかったため、移動判定を再試行しましたが、ページ${retryFailure.page.id}で失敗しました。${String(retryFailure.error?.message || '').slice(0, 500)}`,
            targetReviews: [...pageResultMap.values()].flatMap((result) => result.targetReviews || []),
            checkpoint, metrics: totalMetrics
          };
        }
        pageResults = pages.map((page) => pageResultMap.get(page.id) || page.result).filter(Boolean);
        combined = mergeReorganizationPageResults(pageResults, editorContext.editor, work.id);
        coverage = verifyPageCoverage(orderedTargetIds, pageResults);
        if (!coverage.valid) return {
          status: 'failed', message: `移動判定の再試行後に対象照合が一致しません（欠落${coverage.missing.length}件、重複${coverage.duplicates.length}件、範囲外${coverage.outOfScope.length}件）。`,
          targetReviews: combined.targetReviews,
          checkpoint: { stage: 'reorganization_coverage_failed', cursor: combined.targetReviews.length, completedIds: [], remainingIds: coverage.missing, dataVersion: work.scope?.dataVersion || '' },
          metrics: totalMetrics
        };
        if (!hasMoveOperations(combined.proposals)) {
          const checkpoint = buildPagedReorganizationCheckpoint({
            stage: 'reorganization_structure_move_repair_required', pageResultMap, orderedTargetIds,
            dataVersion: work.scope?.dataVersion || '', scopeSignature,
            sourceFingerprint: fullSnapshot.fingerprint,
            sourceStateSignature: fullSnapshot.scope?.stateSignature || '', pageSize, revisionCount,
            structurePlan: fixedStructurePlan, structurePlanState, pages, classAudit: classAuditInventory
          });
          await onCheckpoint?.(checkpoint);
          return {
            status: 'failed',
            message: `構造案に新設クラスが${fixedStructurePlan.additions.length}件ありますが、再判定後も移動操作がありませんでした。新設クラスだけを適用しないよう、変更案の提示を停止しました。保存済みの構造案と判定結果は保持されています。`,
            targetReviews: combined.targetReviews, checkpoint, metrics: totalMetrics
          };
        }
      }
      let signature = getReorganizationSignature({ proposals: pageResults.flatMap((result) => result.proposals || []) });
      while (combined.structureAssessment?.needsRevision
        && revisionCount < MAX_REORGANIZATION_REVISIONS) {
        const affectedIds = new Set(combined.structureAssessment.affectedTargetIds || []);
        const reviewsById = new Map(combined.targetReviews.map((review) => [review.targetId, review]));
        const revisionTargetIds = new Set([...affectedIds].filter((id) => reviewsById.get(id)?.disposition !== 'hold'));
        const affectedPages = pages.filter((page) => page.targetIds.some((id) => revisionTargetIds.has(id)));
        if (!affectedPages.length) break;
        await onProgress?.({ type: 'reorganization_revision' });
        let pageFailure = null;
        for (let offset = 0; offset < affectedPages.length; offset += REORGANIZATION_PAGE_CONCURRENCY) {
          const batch = affectedPages.slice(offset, offset + REORGANIZATION_PAGE_CONCURRENCY);
          const evaluations = batch.map((page) => ({
            page,
            feedback: createReorganizationFeedback(pageResultMap.get(page.id), classes, revisionCount + 1)
          })).filter((item) => item.feedback);
          const outcomes = await Promise.all(evaluations.map(({ page, feedback }) => runPage(page, feedback, '構造見直し')));
          let terminal = null;
          for (let index = 0; index < outcomes.length; index += 1) {
            const { page } = evaluations[index];
            const outcome = outcomes[index];
            if (outcome.terminal) terminal ||= outcome.terminal;
            else if (outcome.failed) pageFailure ||= outcome;
            else if (outcome.result) {
              pageResultMap.set(page.id, outcome.result);
              page.result = outcome.result;
              page.status = 'completed';
              await persistPageState('reorganization_revision_page_completed');
            }
          }
          if (terminal) return terminal;
          if (pageFailure) break;
        }
        if (pageFailure) return {
          status: 'failed', message: `構造見直し中に影響ページの評価が失敗しました。${pageFailure.error?.message || ''}`,
          targetReviews: [...pageResultMap.values()].flatMap((result) => result.targetReviews || []),
          checkpoint: { stage: 'reorganization_revision_failed', cursor: 0, completedIds: [], remainingIds: [...affectedIds], dataVersion: work.scope?.dataVersion || '', pagedReorganization: { version: 'fixed-structure-paged-reorganization-v9', scopeSignature, sourceFingerprint: fullSnapshot.fingerprint, sourceStateSignature: fullSnapshot.scope?.stateSignature || '', pageSize, revisionCount, structurePlan: fixedStructurePlan, structurePlanState, classAudit: updateClassAuditInventory(classAuditInventory, combined.targetReviews), pages } }, metrics: totalMetrics
        };
        revisionCount += 1;
        pageResults = pages.map((page) => pageResultMap.get(page.id) || page.result).filter(Boolean);
        combined = mergeReorganizationPageResults(pageResults, editorContext.editor, work.id);
        const revisedSignature = getReorganizationSignature({ proposals: pageResults.flatMap((result) => result.proposals || []) });
        if (revisedSignature === signature) break;
        signature = revisedSignature;
        await persistPageState('reorganization_revision_completed');
      }
      let unresolvedStructureReview = false;
      if (combined.structureAssessment?.needsRevision) {
        const partial = resolveUnresolvedStructureTargets(combined);
        if (!partial) {
          const reason = combined.structureAssessment.reason || '再評価後も構造上の不足が残っています。';
          await persistPageState('reorganization_revision_required');
          return {
            status: 'awaiting_user',
            message: `構造案を${revisionCount}回見直しましたが、影響対象を特定できませんでした。${reason}`,
            pendingInteraction: { question: `構造案を${revisionCount}回見直しましたが確定できませんでした。${reason} 分類方針を追加してから再依頼してください。`, options: [] },
            structurePlan: {
              id: work.id, sourceFingerprint: fullSnapshot.fingerprint, targetIds: orderedTargetIds,
              iterationCount: revisionCount, maxRevisions: MAX_REORGANIZATION_REVISIONS,
              converged: false, revisionReason: reason, affectedTargetIds: combined.structureAssessment.affectedTargetIds
            },
            targetReviews: combined.targetReviews,
            checkpoint: { stage: 'structure_revision_required', cursor: combined.targetReviews.length, completedIds: orderedTargetIds, remainingIds: [], dataVersion: work.scope?.dataVersion || '' },
            metrics: totalMetrics
          };
        }
        combined = partial;
        unresolvedStructureReview = true;
      }
      let connected = connectAlternativeGroups(combined.proposals, combined.alternativeGroups);
      const cleanupParentByChild = new Map((editorContext.editor.getState().relations || [])
        .map(({ child, parent }) => [child, parent]));
      const cleanupClassById = new Map(classes.map((item) => [item.id, item]));
      const retainedMiddleTargetIds = new Set((combined.targetReviews || [])
        .map((review) => review.targetId)
        .filter((id) => cleanupClassById.get(id)?.type === 'middle'));
      fixedStructurePlan.excludedOldMiddleIds = (fixedStructurePlan.excludedOldMiddleIds || [])
        .filter((id) => !retainedMiddleTargetIds.has(id));
      const upwardMoves = [];
      for (const review of combined.targetReviews || []) {
        if (!['unchanged', 'hold', 'unprocessed'].includes(review.disposition)) continue;
        let current = cleanupClassById.get(review.targetId);
        let ancestorId = current ? cleanupParentByChild.get(current.id) : null;
        const visited = new Set();
        let destinationId = null;
        while (ancestorId && !visited.has(ancestorId)) {
          visited.add(ancestorId);
          const ancestor = cleanupClassById.get(ancestorId);
          if (!ancestor) break;
          if (ancestor.type === 'top') { destinationId = ancestor.id; break; }
          ancestorId = cleanupParentByChild.get(ancestorId);
        }
        if (current && destinationId && cleanupParentByChild.get(current.id) !== destinationId) {
          upwardMoves.push({ type: 'moveClass', classId: current.id, destinationId });
        }
      }
      fixedStructurePlan.cleanupMoves = upwardMoves;
      const cleanupMoveByTargetId = new Map(upwardMoves.map((operation) => [operation.classId, operation.destinationId]));
      combined.targetReviews = (combined.targetReviews || []).map((review) => {
        const destinationId = cleanupMoveByTargetId.get(review.targetId);
        const destination = destinationId ? cleanupClassById.get(destinationId) : null;
        return destination ? {
          ...review,
          cleanupDestinationId: destination.id,
          cleanupDestinationLabel: destination.label
        } : review;
      });
      const stageCombined = () => {
        const grouped = stageReorganizationProposals(
          connected.proposals, connected.alternativeGroups, editorContext.editor, work.id, fixedStructurePlan
        );
        return stageDesignProposals(
          grouped.proposals, grouped.alternativeGroups, editorContext.editor, work.id,
          fixedStructurePlan.moves || [], true
        );
      };
      let staged;
      try {
        staged = stageCombined();
      } catch (assemblyError) {
        const pauseWithSavedPages = async (reason, failure = assemblyError) => {
          console.error('[AIチャット 再編案の修復未完了]', failure);
          const causeMessage = String(failure?.cause?.message || failure?.message || '').slice(0, 1200);
          const duplicateOutOfScope = causeMessage.includes('選択範囲または共有範囲に含まれていません');
          const actionableReason = duplicateOutOfScope
            ? `${causeMessage} 既存クラスを使う場合は、そのクラスを選択範囲または共有範囲に含めてから再依頼してください。`
            : causeMessage;
          await persistPageState('reorganization_proposal_repair_unresolved', {
            code: failure?.code,
            message: actionableReason || reason
          });
          return {
            status: 'interrupted',
            message: `再編案の修復を完了できませんでした。${actionableReason ? `詳細: ${actionableReason} ` : ''}ページ判定結果は保存されています。${reason}`,
            targetReviews: combined.targetReviews,
            checkpoint: work.checkpoint,
            metrics: totalMetrics
          };
        };
        const repairContext = assemblyError?.repairContext;
        const targetIds = new Set(repairContext?.editableIds || []);
        const affectedPages = pages.filter((page) => pageResultMap.has(page.id)
          && page.targetIds.some((id) => targetIds.has(id)));
        const failureKind = assemblyError?.diagnosticContext?.failureKind;
        if (!['add_parent_not_allowed', 'conflicting_move_destinations'].includes(failureKind)
          || !affectedPages.length || affectedPages.length > 2) {
          return pauseWithSavedPages('既存の判定を失わず、保存済みチェックポイントから再開できます。');
        }

        await onProgress?.({ type: 'proposal_repair', plan });
        const conflict = assemblyError?.diagnosticContext || {};
        const conflictingTarget = editorContext.editor.getState().classes.find((item) => item.id === conflict.classId);
        const destinationLabel = (id) => editorContext.editor.getState().classes.find((item) => item.id === id)?.label
          || fixedStructurePlan.additions.find((item) => item.temporaryId === id)?.label || id || '未特定';
        const repairFeedback = failureKind === 'conflicting_move_destinations'
          ? conflict.fixedStructureDestinationId
            ? `最終提案の組み立てで、対象「${conflictingTarget?.label || conflict.classId}」に複数の移動先が指定されていました。確認済みの構造案では、この対象の移動先は「${destinationLabel(conflict.fixedStructureDestinationId)}」です。このページでも必ず同じ移動先への移動操作を返し、別の移動先への操作は返さないでください。他の対象の判定は保ち、対象を省略しないでください。`
            : `最終提案の組み立てで、対象「${conflictingTarget?.label || conflict.classId}」に複数の移動先が指定されていました。この対象の移動先を一つに決め、対象を一度だけ判定してください。構造案、対象範囲、許可された移動先候補は変更せず、このページの対象判定と操作を整合させてください。他の対象の判定は保ち、対象を省略しないでください。`
          : '最終提案の検証で、新設中間クラスの親操作と移動案の許可範囲に不整合が見つかりました。確認済みの構造案、対象範囲、許可された既存候補は変更せず、このページの対象判定と操作だけを整合させてください。移動・現状維持・保留を対象ごとに返し、対象を省略しないでください。';
        for (const page of affectedPages) {
          const outcome = await runPage(page, repairFeedback, '統合エラー修復');
          if (outcome.terminal) return outcome.terminal;
          if (outcome.failed || !outcome.result) {
            return pauseWithSavedPages(
              '関係するページの再判定に失敗しました。保存済み結果から再試行できます。', outcome.error || assemblyError
            );
          }
          page.status = 'completed';
          page.result = outcome.result;
          pageResultMap.set(page.id, outcome.result);
          await persistPageState('reorganization_proposal_repair_page_completed');
        }
        pageResults = pages.map((page) => pageResultMap.get(page.id) || page.result).filter(Boolean);
        const repairedCoverage = verifyPageCoverage(orderedTargetIds, pageResults);
        if (!repairedCoverage.valid) {
          return pauseWithSavedPages(`再判定後の対象照合に失敗しました（欠落${repairedCoverage.missing.length}件、重複${repairedCoverage.duplicates.length}件、範囲外${repairedCoverage.outOfScope.length}件）。`);
        }
        combined = mergeReorganizationPageResults(pageResults, editorContext.editor, work.id);
        if (combined.structureAssessment?.needsRevision) {
          return pauseWithSavedPages('再判定結果が構造案の見直しを求めたため、確認済みの構造案は変更せず停止しました。');
        }
        connected = connectAlternativeGroups(combined.proposals, combined.alternativeGroups);
        try {
          staged = stageCombined();
        } catch (repairError) {
          return pauseWithSavedPages('関係ページを一度だけ再判定しましたが、検証エラーが残りました。', repairError);
        }
      }
      attachStructureProposalDependencies(staged);
      const { proposals: groupedProposals } = groupReorganizationReviewProposals(staged, editorContext.editor);
      let finalProposals = groupedProposals;
      const reasonGroups = buildReorganizationReasonGroups(
        groupedProposals, classes, fixedStructurePlan
      );
      const requestableReasonGroups = reasonGroups.filter((group) =>
        group.label && group.criteria && group.targetLabels.length);
      let generatedOutcomeSummary = '';
      if (reasonGroups.length || finalProposals.length) {
        const reasonMetrics = {
          apiCalls: 0, retries: 0, requestBytes: 0, largestRequestBytes: 0,
          inputTokens: 0, outputTokens: 0, totalTokens: 0, usageReportedCalls: 0,
          elapsedMs: 0, requestElapsedMs: 0, validationExclusionCount: 0
        };
        const generatedReasons = new Map();
        const reasonBatches = createReorganizationReasonBatches(requestableReasonGroups);
        if (!reasonBatches.length) reasonBatches.push([]);
        const reviewCountsForSummary = { move: 0, unchanged: 0, hold: 0, unprocessed: 0 };
        combined.targetReviews.forEach((review) => {
          if (Object.hasOwn(reviewCountsForSummary, review.disposition)) reviewCountsForSummary[review.disposition] += 1;
        });
        const summaryContext = {
          resultCounts: reviewCountsForSummary,
          proposedGroupCount: groupedProposals.length,
          destinationGroups: reasonGroups.slice(0, 40).map(({ label, criteria, targetCount }) => ({
            destination: label, classificationCriteria: criteria, targetCount
          })),
          approvedStructureRationale: String(fixedStructurePlan.rationale || '').slice(0, 240)
        };
        const config = getApiRequestConfig();
        const createReasonSchema = (includeOverallSummary) => ({
          type: 'object', additionalProperties: false,
          properties: {
            ...(includeOverallSummary ? { overallSummary: { type: 'string', minLength: 20, maxLength: 240 } } : {}),
            reasons: { type: 'array', items: {
            type: 'object', additionalProperties: false,
            properties: {
              group: { type: 'integer' },
              reason: { type: ['string', 'null'], maxLength: 120 }
            },
            required: ['group', 'reason']
          } } },
          required: includeOverallSummary ? ['overallSummary', 'reasons'] : ['reasons']
        });
        for (const [batchIndex, batch] of reasonBatches.entries()) {
          const includeOverallSummary = batchIndex === 0;
          const requestGroups = batch.map(({ group, label, criteria, targetCount, targetLabels }) => ({
            group, destination: label, criteria, targetCount, targetExamples: targetLabels
          }));
          try {
            const result = await runScopedAgentLoop({
              client, apiKey: config.apiKey, model: config.model, signal,
              diagnosticTaskLabel: '再編理由の作成',
              input: [
                { role: 'system', content: `あなたは確定済みのクラス変更案について、利用者向けの短い説明を作ります。移動先や操作は決定・変更しません。${includeOverallSummary ? 'overallSummaryは確定結果と提示された分類基準から、全体としてどの考え方で案をまとめたかを1〜2文で説明します。内部の思考過程や推測は書かず、結果にない内容を加えません。' : ''} reasonsは各グループについて、移動先の分類基準と対象例の具体的な共通点を結び付けて説明してください。「分類基準に合致します」などの定型句だけは禁止です。対象例から根拠を説明できない場合はreasonをnullにしてください。入力情報にない事実を補わず、簡潔にしてください。` },
                { role: 'user', content: JSON.stringify({ ...(includeOverallSummary ? { outcome: summaryContext } : {}), groups: requestGroups }) }
              ],
              tools: [], executeTool: async () => ({}), allowTools: false,
              textFormat: { type: 'json_schema', name: 'reorganization_group_reasons', strict: true, schema: createReasonSchema(includeOverallSummary) },
              maxOutputTokens: Math.min(Number(config.maxOutputTokens) || 1600, 2000),
              maxRequestBytes: 30_000,
              onRequest: ({ requestBytes, attempt }) => {
                reasonMetrics.apiCalls += 1;
                if (attempt > 0) reasonMetrics.retries += 1;
                reasonMetrics.requestBytes += requestBytes;
                reasonMetrics.largestRequestBytes = Math.max(reasonMetrics.largestRequestBytes, requestBytes);
              },
              onRequestTiming: ({ elapsedMs }) => { reasonMetrics.requestElapsedMs += elapsedMs; },
              onRequestUsage: ({ usage }) => {
                if (Number.isSafeInteger(usage?.total_tokens) || Number.isSafeInteger(usage?.input_tokens)
                  || Number.isSafeInteger(usage?.output_tokens)) reasonMetrics.usageReportedCalls += 1;
                reasonMetrics.inputTokens += Number.isSafeInteger(usage?.input_tokens) ? usage.input_tokens : 0;
                reasonMetrics.outputTokens += Number.isSafeInteger(usage?.output_tokens) ? usage.output_tokens : 0;
                reasonMetrics.totalTokens += Number.isSafeInteger(usage?.total_tokens) ? usage.total_tokens
                  : (Number.isSafeInteger(usage?.input_tokens) ? usage.input_tokens : 0)
                    + (Number.isSafeInteger(usage?.output_tokens) ? usage.output_tokens : 0);
              }
            });
            const responseText = requireText(result.response);
            if (includeOverallSummary) generatedOutcomeSummary = readGeneratedOutcomeSummary(responseText);
            const parsed = parseReorganizationReasons(responseText, batch);
            for (const [group, reason] of parsed) generatedReasons.set(group, reason);
          } catch {
            // Rationale generation is optional; validated operations remain unchanged.
          }
        }
        addMetrics(reasonMetrics);
        finalProposals = applyReorganizationReasons(groupedProposals, reasonGroups, generatedReasons);
      }
      reportReorganizationMeasurement('post_batch_assembly', assemblyMeasurement, {
        targetCount: orderedTargetIds.length,
        pageCount: pages.length,
        proposalCount: finalProposals.length,
        revisionCount,
        aiRequestElapsedMs: Math.round(totalMetrics.requestElapsedMs - assemblyRequestElapsedStartMs),
        nonAiElapsedMs: assemblyMeasurement
          ? Math.max(0, Math.round((globalThis.performance?.now?.() ?? Date.now())
            - assemblyMeasurement.startedAt - (totalMetrics.requestElapsedMs - assemblyRequestElapsedStartMs)))
          : null
      });
      const structurePlan = {
          id: work.id,
          createdAt: Date.now(),
          sourceFingerprint: fullSnapshot.fingerprint,
          sourceStateSignature: fullSnapshot.scope?.stateSignature || '',
          targetIds: orderedTargetIds,
          referenceIds: [...fullSnapshot.referenceIds],
          allowedOperations: [...plan.effectiveOperations],
          structureProposalIds: finalProposals.filter((item) => item.stage === 'structure'
            || (item.stage === 'combined' && item.proposal.operations.some((operation) => operation.type === 'addClass')))
            .map((item) => item.proposal.id),
          structureOperationIds: finalProposals.filter((item) => item.stage === 'structure' || item.stage === 'combined')
            .flatMap((item) => item.proposal.operations
              .map((operation, index) => ({ operation, index }))
              .filter(({ operation }) => item.stage === 'structure' || operation.type === 'addClass')
              .map(({ index }) => `${item.proposal.id}:operation-${index}`)),
          structureAlternativeGroups: staged.alternativeGroups
            .map((group) => group.proposalIds.filter((id) => finalProposals.some((item) =>
              (item.stage === 'structure' || item.proposal.operations.some((operation) => operation.type === 'addClass'))
              && item.proposal.id === id)))
            .filter((ids) => ids.length > 1),
          moveDependencies: finalProposals.filter((item) => item.structureDependencyId)
            .map((item) => ({ movementProposalId: item.proposal.id, structureProposalId: item.structureDependencyId,
              requiredStructureProposalIds: item.structureGateIds || [], structureAlternativeGroups: item.structureGateGroups || [] })),
          iterationCount: revisionCount,
          maxRevisions: MAX_REORGANIZATION_REVISIONS,
          converged: !unresolvedStructureReview,
          revisionReason: unresolvedStructureReview ? combined.structureAssessment.reason : '',
          affectedTargetIds: unresolvedStructureReview ? combined.structureAssessment.affectedTargetIds : [],
          categorySummary: combined.categorySummary,
          pageSummaries: combined.pageSummaries,
          fixedStructurePlan
      };
      const remainingTargetIds = new Set(combined.targetReviews
        .filter((review) => review.disposition === 'unprocessed')
        .map((review) => review.targetId));
      const unprocessedCount = remainingTargetIds.size;
      const hasUnprocessedTargets = unprocessedCount > 0;
      const resultReport = summarizeWorkOutcome({
        targetCount: orderedTargetIds.length,
        targetReviews: combined.targetReviews,
        proposals: finalProposals,
        blockedCount: totalMetrics.validationExclusionCount,
        unprocessedCount,
        rationale: generatedOutcomeSummary,
        structureApplied: fixedStructurePlan.structureApplied === true
      });
      const planNotices = [];
      const hasAnyProposedChange = finalProposals.some((item) =>
        (item.operations || item.proposal?.operations || []).some((operation) =>
          ['addClass', 'moveClass', 'deleteClass', 'renameClass', 'promoteClass'].includes(operation.type)));
      if (work.reorganizationStyle === 'rebuild_subclasses'
        && !hasAnyProposedChange && !hasUnprocessedTargets && !combined.blocked.length) {
        planNotices.push('確認した整理方針と現在の構造を照合しましたが、今回は追加・移動・改名・削除を伴う変更案を作れませんでした。変更を適用した扱いにはしていません。分類のまとめ方や残したい区分を具体的に指定して再依頼してください。');
      }
      if (fixedStructurePlan.structureApplied) {
        planNotices.push('承認された構造案を先に適用し、適用後の階層を使って移動先ごとの変更案を作成しました。');
      } else if ((fixedStructurePlan.additions || []).length || (fixedStructurePlan.moves || []).length) {
        planNotices.push('構造案と対応する移動を一つの変更案にまとめ、同じプレビューで確認・適用できます。');
      }
      const cleanupDeletionCount = finalProposals.reduce((count, item) => count
        + (item.proposal.operations || []).filter((operation) => operation.type === 'deleteClass').length, 0);
      if (cleanupDeletionCount) planNotices.push(
        `再利用しない旧中間クラス${cleanupDeletionCount}件の削除プレビューは、他の変更案を適用した後に表示します。`
      );
      if (work.checkpoint?.scopeRestorationNotice) {
        planNotices.push(`対象範囲が確認済み案の${work.checkpoint.scopeRestorationNotice.previousTargetCount}件から${work.checkpoint.scopeRestorationNotice.currentTargetCount}件に変わったため、構造案と移動案を作り直しました。`);
      }
      if (structureRevisionWasEmpty) {
        planNotices.push(`構造修正の応答が空だったため、前回の新設案は全体修正では再利用せず、既存・未選択カテゴリ${preservedPreviousStructureCount}件を維持して案を作成しました。`);
      } else if (preservedPreviousStructureCount) {
        planNotices.push(`修正応答で省略された未選択カテゴリ${preservedPreviousStructureCount}件は前回案のまま維持しました。`);
      }
      if (revisionCount) {
        structurePlan.iterationCount = revisionCount;
      }
      if (editorContext.getFingerprint() !== fullSnapshot.fingerprint) {
        return { status: 'stale', message: '提案作成後にクラス階層が変更されています。最新状態で依頼し直してください。' };
      }
      const previewBaseDataHash = typeof getCurrentDataHash === 'function'
        ? await getCurrentDataHash() : work.scope?.dataVersion || '';
      if (editorContext.getFingerprint() !== fullSnapshot.fingerprint) {
        return { status: 'stale', message: '提案作成後にクラス階層が変更されています。最新状態で依頼し直してください。' };
      }
      await persistPageState(hasUnprocessedTargets
        ? 'reorganization_target_review_incomplete' : 'reorganization_pages_completed');
      return {
        status: finalProposals.length || combined.blocked.length || unprocessedCount ? 'proposal_review' : 'completed',
        message: [...planNotices, resultReport].filter(Boolean).join('\n\n'),
        proposals: finalProposals.map((item) => ({
          type: 'proposal', proposal: { ...item.proposal, operations: item.operations }, status: item.status,
          reorganizationPairId: item.reorganizationPairId || null,
          stage: item.stage || null, structurePlanId: item.structurePlanId || null,
          alternativeGroupId: item.alternativeGroupId || null,
          choiceBundleId: item.choiceBundleId || null, choiceBundleRootId: item.choiceBundleRootId || null,
          choiceBundleMemberIds: item.choiceBundleMemberIds || [],
          structureDependencyId: item.structureDependencyId || null, structureGateIds: item.structureGateIds || [],
          structureGateGroups: item.structureGateGroups || [], resolvedTemporaryIds: item.resolvedTemporaryIds || {},
          excludedOperationIndexes: new Set(), editableIds: item.editableIds, availableIds: item.availableIds,
          operationPolicy: item.operationPolicy, baseFingerprint: item.baseFingerprint,
          baseDataHash: previewBaseDataHash
        })),
        alternativeGroups: staged.alternativeGroups,
        targetReviews: combined.targetReviews,
        blocked: combined.blocked,
        scopeRequests: combined.scopeRequests,
        structurePlan,
        checkpoint: { stage: hasUnprocessedTargets ? 'reorganization_target_review_incomplete'
          : finalProposals.length ? 'proposal_review' : 'completed_no_changes',
          cursor: orderedTargetIds.length - unprocessedCount,
          completedIds: orderedTargetIds.filter((targetId) => !remainingTargetIds.has(targetId)),
          remainingIds: orderedTargetIds.filter((targetId) => remainingTargetIds.has(targetId)),
          dataVersion: work.scope?.dataVersion || '', pagedReorganization: { version: 'fixed-structure-paged-reorganization-v9', scopeSignature, sourceFingerprint: fullSnapshot.fingerprint, sourceStateSignature: fullSnapshot.scope?.stateSignature || '', pageSize, revisionCount, structurePlan: fixedStructurePlan, structurePlanState, classAudit: updateClassAuditInventory(classAuditInventory, combined.targetReviews), pages } },
        metrics: { ...totalMetrics, elapsedMs: Date.now() - proposalStartedAt, batchFailureCount: 0 }
      };
    }
    let fixedMoveDestinationPlan = null;
    const moveOnlyWork = (plan.effectiveOperations || []).length > 0
      && (plan.effectiveOperations || []).every((operation) => moveTypes.has(operation));
    if (moveOnlyWork && targetIds.length) {
      const classes = fullSnapshot?.context?.classes || [];
      const localId = (opaqueId) => fullSnapshot.localIdByOpaqueId?.get(opaqueId) || null;
      const editableLocalIds = new Set(targetIds);
      const targetClasses = classes.filter((item) => item.access === 'editable');
      const destinationTypes = new Set();
      if (targetClasses.some((item) => item.type === 'class')) {
        destinationTypes.add('middle');
        destinationTypes.add('top');
      }
      if (targetClasses.some((item) => item.type === 'middle')) destinationTypes.add('top');
      const scopeSignature = JSON.stringify({
        version: 'fixed-existing-move-destinations-v1',
        sourceFingerprint: fullSnapshot?.fingerprint || '',
        targetIds: [...targetIds].sort(),
        referenceIds: [...(fullSnapshot?.referenceIds || [])].sort(),
        referenceHierarchy: fullSnapshot?.context?.referenceHierarchy === true,
        destinationTypes: [...destinationTypes].sort()
      });
      const saved = work.checkpoint?.fixedMoveDestinations;
      if (saved?.version === 'fixed-existing-move-destinations-v1'
        && saved.sourceFingerprint === fullSnapshot?.fingerprint
        && saved.scopeSignature === scopeSignature
        && Array.isArray(saved.categories)) {
        fixedMoveDestinationPlan = saved;
      } else {
        const categories = classes
          .filter((item) => destinationTypes.has(item.type))
          .map((item) => ({ item, id: localId(item.id) }))
          .filter(({ id }) => id && !editableLocalIds.has(id))
          .map(({ item, id }) => ({
            id: `existing_${item.type}_${id}`, kind: item.type === 'middle' ? 'existing_middle' : 'existing_top',
            classId: id, tempId: null, label: String(item.label || '').slice(0, 160), parentId: null,
            criteria: '現在の既存階層に属する移動先候補。対象の意味と親子関係に適合する場合だけ選択する。'
          }));
        fixedMoveDestinationPlan = {
          version: 'fixed-existing-move-destinations-v1', sourceFingerprint: fullSnapshot.fingerprint,
          scopeSignature, targetIds: [...targetIds], categories, additions: [], excludedOldMiddleIds: [],
          rationale: '変更開始時に参照可能だった既存の上位・中間クラスを移動先候補として固定'
        };
        await onCheckpoint?.({
          stage: 'move_destinations_fixed', cursor: 0, completedIds: [], remainingIds: [...targetIds],
          dataVersion: work.scope?.dataVersion || '', fixedMoveDestinations: fixedMoveDestinationPlan
        });
      }
    }
    if (!largeMoveWork) {
      return buildProposalInUnit({ work, plan, message, signal, onProgress,
        workContext: fixedMoveDestinationPlan
          ? { ...workContext, reorganizationStructurePlan: fixedMoveDestinationPlan }
          : workContext });
    }

    const batches = splitTargetIds(targetIds, TARGET_BATCH_SIZE);
    const proposalItems = [];
    const alternativeGroups = [];
    const targetReviews = [];
    const blocked = [];
    const scopeRequests = new Map();
    const batchProgressMetrics = { apiCalls: 0, totalTokens: 0, usageReportedCalls: 0, completedUnits: 0 };
    const referenceHierarchy = fullSnapshot.context?.referenceHierarchy === true;

    const processBatch = async (batchIds, index, unitLabel) => {
      if (signal?.aborted) return { terminal: { status: 'interrupted', message: '処理を中断しました。', checkpoint: { scope: work.scope || null } } };
      const unitSnapshot = editorContext.createSnapshot({
        message: '',
        selectedIds: batchIds,
        explicitlySelectedIds: fullSnapshot.scope?.explicitlySelectedIds || [],
        referenceHierarchy,
        includeDescendants: false,
        targetTypes: fullSnapshot.targetTypes,
        additionalReferenceIds: fixedMoveDestinationPlan?.categories.map((item) => item.classId) || []
      });
      if (unitSnapshot.fingerprint !== fullSnapshot.fingerprint || editorContext.getFingerprint() !== unitSnapshot.fingerprint) {
        return { terminal: { status: 'stale', checkpoint: { scope: work.scope || null }, message: '分割処理中にクラス階層が変わりました。最新状態で依頼し直してください。' } };
      }
      await onProgress?.({ type: 'batch_evaluation' });
      let unitResult;
      try {
        unitResult = await buildProposalInUnit({
          work,
          plan,
          message,
          signal,
          onProgress,
          includeTargetReviewSummary: false,
          workContext: {
            ...workContext,
            ...(fixedMoveDestinationPlan ? { reorganizationStructurePlan: fixedMoveDestinationPlan } : {}),
            scopeSnapshot: unitSnapshot,
            expandedScopeSnapshot: referenceHierarchy ? unitSnapshot : null
          }
        });
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') return { terminal: { status: 'interrupted', message: '処理を中断しました。', checkpoint: { scope: work.scope || null } } };
        if (error?.code === 'stale_scope') return { terminal: { status: 'stale', checkpoint: { scope: work.scope || null }, message: error.message } };
        if (error?.code === 'request_too_large' && batchIds.length > 1) {
          const halves = splitTargetIds(batchIds, Math.ceil(batchIds.length / 2));
          const children = [];
          for (let childIndex = 0; childIndex < halves.length; childIndex += 1) {
            children.push(await processBatch(halves[childIndex], index, `${unitLabel}.${childIndex + 1}`));
          }
          return { split: children };
        }
        const reason = error?.message || '詳細不明';
        return { failed: true, reason, targetIds: batchIds, unitLabel, metrics: error?.proposalMetrics || null };
      }
      if (unitResult?.status === 'stale' || unitResult?.status === 'awaiting_user'
        || unitResult?.status === 'unsupported' || unitResult?.status === 'interrupted') return { terminal: unitResult };
      if (unitResult?.status === 'failed') {
        return { failed: true, reason: unitResult.message || '詳細不明', targetIds: batchIds, unitLabel, metrics: unitResult.metrics || null };
      }
      batchProgressMetrics.completedUnits += 1;
      batchProgressMetrics.apiCalls += unitResult.metrics?.apiCalls || 0;
      batchProgressMetrics.totalTokens += unitResult.metrics?.totalTokens || 0;
      batchProgressMetrics.usageReportedCalls += unitResult.metrics?.usageReportedCalls || 0;
      await onProgress?.({
        type: 'batch_complete',
        text: `分割判定の処理単位${unitLabel}が完了しました（完了${batchProgressMetrics.completedUnits}単位、累計AI呼び出し${batchProgressMetrics.apiCalls}回、使用トークン${batchProgressMetrics.usageReportedCalls ? batchProgressMetrics.totalTokens : '不明'}）。`
      });
      const proposalIdMap = new Map();
      const unitPrefix = `unit_${unitLabel.replaceAll('.', '_')}_`;
      const unitProposals = (unitResult.proposals || []).map((item) => {
        const id = `${unitPrefix}${item.proposal.id}`;
        proposalIdMap.set(item.proposal.id, id);
        return { ...item, proposal: { ...item.proposal, id } };
      });
      const unitGroups = (unitResult.alternativeGroups || []).map((group) => ({
        ...group,
        id: `${unitPrefix}${group.id}`,
        proposalIds: group.proposalIds.map((id) => proposalIdMap.get(id)).filter(Boolean)
      })).filter((group) => group.proposalIds.length >= 2);
      return { unitResult, unitProposals, unitGroups, targetIds: batchIds, unitLabel };
    };

    const rootResults = await mapBatchesConcurrent(
      batches,
      (batchIds, index) => processBatch(batchIds, index, String(index + 1)),
      5
    );
    const flattenResults = (outcome) => outcome?.split
      ? outcome.split.flatMap(flattenResults)
      : [outcome];
    const unitResults = rootResults.flatMap(flattenResults);

    for (const outcome of unitResults) {
      if (outcome?.terminal) return outcome.terminal;
      if (outcome?.failed) {
        const classesById = new Map(editorContext.editor.getState().classes.map((item) => [item.id, item]));
        for (const targetId of outcome.targetIds) {
          const target = classesById.get(targetId);
          targetReviews.push({
            targetId,
            targetLabel: target?.label || targetId,
            disposition: 'unprocessed',
            reason: outcome.reason
          });
        }
        blocked.push({ reason: `対象${outcome.targetIds.length}件を含む処理単位${outcome.unitLabel}に失敗しました: ${outcome.reason}`, targetIds: outcome.targetIds, disposition: 'unprocessed' });
        continue;
      }
      if (!outcome) continue;
      const unitResult = outcome.unitResult;
      targetReviews.push(...(unitResult.targetReviews || []));
      blocked.push(...(unitResult.blocked || []));
      (unitResult.scopeRequests || []).forEach((request) => {
        const previous = scopeRequests.get(request.classId) || { ...request };
        previous.needsReference ||= request.needsReference;
        previous.needsChange ||= request.needsChange;
        scopeRequests.set(request.classId, previous);
      });
      proposalItems.push(...outcome.unitProposals);
      alternativeGroups.push(...outcome.unitGroups);
    }

    const scopeRequestList = [...scopeRequests.values()];
    const groups = groupValidatedMovesByParent(proposalItems, alternativeGroups, editorContext.editor);
    const failureReasons = blocked.map((item) => item.reason).filter(Boolean).slice(0, 12);
    const requestMetrics = unitResults.reduce((summary, outcome) => {
      const metrics = outcome?.unitResult?.metrics || outcome?.metrics;
      if (!metrics) return summary;
      summary.apiCalls += metrics.apiCalls || 0;
      summary.retries += metrics.retries || 0;
      summary.requestBytes += metrics.requestBytes || 0;
      summary.largestRequestBytes = Math.max(summary.largestRequestBytes, metrics.largestRequestBytes || 0);
      summary.inputTokens += metrics.inputTokens || 0;
      summary.outputTokens += metrics.outputTokens || 0;
      summary.totalTokens += metrics.totalTokens || 0;
      summary.usageReportedCalls += metrics.usageReportedCalls || 0;
      summary.elapsedMs += metrics.elapsedMs || 0;
      summary.requestElapsedMs += metrics.requestElapsedMs || 0;
      summary.validationExclusionCount += metrics.validationExclusionCount || 0;
      return summary;
    }, { apiCalls: 0, retries: 0, requestBytes: 0, largestRequestBytes: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, usageReportedCalls: 0, elapsedMs: 0, requestElapsedMs: 0, validationExclusionCount: 0 });
    const unprocessedCount = targetReviews.filter((review) => review.disposition === 'unprocessed').length;
    const outcomeMetrics = {
      apiCalls: 0, retries: 0, requestBytes: 0, largestRequestBytes: 0,
      inputTokens: 0, outputTokens: 0, totalTokens: 0, usageReportedCalls: 0,
      elapsedMs: 0, requestElapsedMs: 0, validationExclusionCount: 0
    };
    let generatedOutcomeSummary = '';
    try {
      const config = getApiRequestConfig();
      const outcomeResult = await runScopedAgentLoop({
        client, apiKey: config.apiKey, model: config.model, signal,
        diagnosticTaskLabel: '変更結果の要約',
        input: [
          { role: 'system', content: 'あなたはクラス変更案の最終報告文を作ります。提示された集計と提案概要から、どの基準・考え方で変更案をまとめたかを日本語で1〜2文にしてください。内部の思考過程は書かず、根拠のない解釈や個別の理由を加えず、結果に含まれる分類基準と提案概要を要約してください。' },
          { role: 'user', content: JSON.stringify({
            outcome: {
              targetCount: targetIds.length,
              dispositions: { move: targetReviews.filter((item) => item.disposition === 'move').length,
                unchanged: targetReviews.filter((item) => item.disposition === 'unchanged').length,
                hold: targetReviews.filter((item) => item.disposition === 'hold').length,
                unprocessed: unprocessedCount },
              proposals: groups.slice(0, 20).map((item) => ({ title: item.proposal?.title, summary: item.proposal?.summary }))
            }
          }) }
        ],
        tools: [], executeTool: async () => ({}), allowTools: false,
        textFormat: { type: 'json_schema', name: 'work_outcome_summary', strict: true, schema: {
          type: 'object', additionalProperties: false,
          properties: { overallSummary: { type: 'string', minLength: 20, maxLength: 240 } },
          required: ['overallSummary']
        } },
        maxOutputTokens: Math.min(Number(config.maxOutputTokens) || 350, 400),
        maxRequestBytes: 20_000,
        onRequest: ({ requestBytes, attempt }) => {
          outcomeMetrics.apiCalls += 1;
          if (attempt > 0) outcomeMetrics.retries += 1;
          outcomeMetrics.requestBytes += requestBytes;
          outcomeMetrics.largestRequestBytes = Math.max(outcomeMetrics.largestRequestBytes, requestBytes);
        },
        onRequestTiming: ({ elapsedMs }) => { outcomeMetrics.requestElapsedMs += elapsedMs; },
        onRequestUsage: ({ usage }) => {
          if (Number.isSafeInteger(usage?.total_tokens) || Number.isSafeInteger(usage?.input_tokens)
            || Number.isSafeInteger(usage?.output_tokens)) outcomeMetrics.usageReportedCalls += 1;
          outcomeMetrics.inputTokens += Number.isSafeInteger(usage?.input_tokens) ? usage.input_tokens : 0;
          outcomeMetrics.outputTokens += Number.isSafeInteger(usage?.output_tokens) ? usage.output_tokens : 0;
          outcomeMetrics.totalTokens += Number.isSafeInteger(usage?.total_tokens) ? usage.total_tokens
            : (Number.isSafeInteger(usage?.input_tokens) ? usage.input_tokens : 0)
              + (Number.isSafeInteger(usage?.output_tokens) ? usage.output_tokens : 0);
        }
      });
      generatedOutcomeSummary = readGeneratedOutcomeSummary(requireText(outcomeResult.response));
    } catch {
      // The outcome summary is supplementary; validated proposals remain available.
    }
    Object.keys(outcomeMetrics).forEach((key) => {
      if (typeof requestMetrics[key] === 'number') requestMetrics[key] += outcomeMetrics[key];
    });
    const combinedMessage = summarizeWorkOutcome({
      targetCount: targetIds.length,
      targetReviews,
      proposals: groups,
      blockedCount: blocked.length,
      unprocessedCount,
      rationale: generatedOutcomeSummary
    });
    if (!groups.length && !blocked.length && !scopeRequestList.length) return {
      status: 'completed', message: combinedMessage || '評価の結果、変更案はありません。', targetReviews,
      checkpoint: { stage: 'completed_no_changes', cursor: targetIds.length, completedIds: targetIds, remainingIds: [], dataVersion: work.scope?.dataVersion || '' },
      metrics: { ...requestMetrics, elapsedMs: Date.now() - proposalStartedAt, batchFailureCount: 0 }
    };
    if (!groups.length) {
      if (scopeRequestList.length) return {
        status: 'scope_blocked', scopeRequests: scopeRequestList, blocked, targetReviews,
        checkpoint: { scope: work.scope || null },
        metrics: { ...requestMetrics, elapsedMs: Date.now() - proposalStartedAt, batchFailureCount: blocked.filter((item) => item.disposition === 'unprocessed').length }
      };
      return {
        ...createProposalValidationFailure({ blocked, scopeRequests: scopeRequestList }, work.scope || null),
        targetReviews, blocked,
        metrics: { ...requestMetrics, elapsedMs: Date.now() - proposalStartedAt, batchFailureCount: blocked.filter((item) => item.disposition === 'unprocessed').length }
      };
    }
    return {
      status: 'proposal_review', message: combinedMessage,
      targetReviews,
      metrics: { ...requestMetrics, elapsedMs: Date.now() - proposalStartedAt, batchFailureCount: blocked.filter((item) => item.disposition === 'unprocessed').length },
      proposals: groups.map((item) => ({
        type: 'proposal', proposal: { ...item.proposal, operations: item.operations }, status: 'pending',
        excludedOperationIndexes: new Set(), editableIds: item.editableIds, availableIds: item.availableIds,
        operationPolicy: item.operationPolicy, baseFingerprint: item.baseFingerprint,
        baseDataHash: item.baseDataHash || work.scope?.dataVersion || ''
      })),
      alternativeGroups, blocked, scopeRequests: scopeRequestList
    };
  }

  return Object.freeze({ respond, buildProposal, searchClasses });
}
