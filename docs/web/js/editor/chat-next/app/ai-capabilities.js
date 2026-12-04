import { DISCUSSION_SYSTEM_PROMPT, PROPOSAL_SYSTEM_PROMPT } from '../prompts/discussion/discussion-prompt.js?v=20261204-concise-replies-v2';
import { PROPOSAL_RESPONSE_SCHEMA } from '../proposals/proposal-schema.js?v=20261204-target-coverage-v1';
import { validateProposalResponse, createProposalValidationFailure } from '../proposals/proposal-contract.js?v=20261204-target-review-alignment-v1';
import { connectAlternativeGroups } from '../proposals/alternative-groups.js?v=20261204-target-coverage-v1';
import { generateProposalWithSingleRepair } from '../proposals/generate-with-repair.js?v=20261204-no-change-evaluation-v1';
import { runScopedAgentLoop } from '../agent/scoped-agent-loop.js?v=20261203-chat-progress-stages-v1';
import { createScopedClassTools } from '../retrieval/scoped-class-tools.js?v=20261203-adaptive-retrieval-v1';

const extractText = (response) => response?.output?.flatMap((item) => item.content || [])
  .find((item) => item.type === 'output_text')?.text;
const PROPOSAL_OUTPUT_RULES = `会話と作業範囲
- 確認質問への回答履歴を指示として考慮します。継続作業では、確認された条件だけを更新し、元の目的と保存済み編集対象を縮小しません。「AIの判断で進めて」は合意済みの対象範囲を維持します。
- 全件の再分類を求められた場合は、合意した分類軸で対象全体を扱います。根拠なく一部を未整理として残しません。

通常移動の対象判定
- editableClassesの各idをtargetReviewsに一度ずつ含め、move・unchanged・holdのいずれかに判定します。targetIdはeditableClasses.idを使います。
- moveは根拠のある既存移動先候補を挙げられるクラスです。適合性が微妙でも候補として提案し、不確実性を該当proposalのuncertaintiesとmessageに明記します。候補が複数なら、比較可能な代替案として示します。
- unchangedは現在の配置が適切だと判断できたクラスだけに使い、理由に根拠を短く記載します。
- holdは根拠のある移動先候補を一つも挙げられない場合に限り、理由を必ず記載します。個別クラスがholdでも、判断できる他のクラスの提案を続けます。
- moveには対応する移動操作を含め、unchangedとholdには移動操作を含めません。全対象を判定し、unchangedとholdの理由は省略しません。
- 通常移動以外ではtargetReviewsを空配列にします。

質問と説明
- 個別クラスの不確実性だけで質問して全体を止めません。分類軸や選択範囲など、作業全体を左右し安全な提案に必要な条件だけquestionsで確認します。確認質問が残る場合はtargetReviewsを空配列にします。
- messageは口語のです・ます調で、確認した事実と提案内容を説明します。移動候補の不確実性は隠さず、確定した事実のように表現しません。unchangedやholdの件数・理由・現状維持は説明せず、アプリのtargetReviews集計に任せます。判定結果と食い違う説明をしません。
- 利用者向けの説明に不透明なクラスID（C123など）を含めず、クラス名で説明します。内部の検証・修復・再生成の経緯は説明しません。

提案の制約
- 1提案の操作は100件までです。超える場合は依存操作を分割せず、独立した提案に分けて対象を漏らしません。
- 1提案の質問は最大5件、各質問の選択肢は最大4件です。個別インスタンスの内容、結合操作、スキーマにない操作は扱いません。適用済みとは言わず、提案だけを返します。`;

function requireText(response) {
  const text = extractText(response);
  if (typeof text !== 'string' || !text.trim()) throw new Error('AIから回答を受け取れませんでした。');
  return text.trim();
}

function localizeReferences(response, context, { completeTargetCoverage = false } = {}) {
  const value = JSON.parse(JSON.stringify(response));
  const labelsByOpaqueId = new Map((context.context?.classes || []).map(({ id, label }) => [id, label]));
  const targetReviews = [];
  const unknownTargetReviewIds = [];
  const outOfSelectionReviewIds = [];
  const duplicateTargetReviewIds = [];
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
          if (!id) throw new Error('提案が今回の参照範囲外のクラスを指定しました。');
          ref.classId = id;
        }
      }
    }
  }
  if (completeTargetCoverage) {
    const proposedMoveIds = new Set((value.proposals || []).flatMap((proposal) => (proposal.operations || [])
      .filter((operation) => typeof operation.type === 'string' && operation.type.startsWith('move_') && operation.target?.kind === 'existing_class')
      .map((operation) => operation.target.classId)));
    const reviewedIds = new Set(targetReviews.map((review) => review.targetId));
    for (const id of editableIds) {
      if (reviewedIds.has(id)) continue;
      const isProposedMove = proposedMoveIds.has(id);
      targetReviews.push({
        targetId: id,
        disposition: isProposedMove ? 'move' : 'hold',
        reason: isProposedMove
          ? '移動操作が提案されているため、移動案として扱います。'
          : '有効な対象判定が返されなかったため、移動判断を保留します。'
      });
    }
  }
  value.targetReviews = targetReviews;
  const omittedReviewCount = unknownTargetReviewIds.length + outOfSelectionReviewIds.length + duplicateTargetReviewIds.length;
  if (omittedReviewCount) {
    const preview = [...unknownTargetReviewIds, ...outOfSelectionReviewIds, ...duplicateTargetReviewIds].slice(0, 20);
    console.warn('[AI変更案] 不正または重複した対象判定を除外しました。', {
      count: omittedReviewCount,
      ids: preview,
      truncated: omittedReviewCount > preview.length
    });
  }
  return value;
}

function createAgentSnapshot(editorContext, scopeSnapshot, expandedScopeSnapshot) {
  const base = expandedScopeSnapshot || scopeSnapshot;
  if (!base) return null;
  if (typeof editorContext.createSnapshot !== 'function') return base;
  const snapshot = editorContext.createSnapshot({
    message: '',
    selectedIds: base.editableIds || [],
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
    editableClasses: classes.filter((item) => item.access === 'editable').map(({ id, label, type, parentId }) => ({ id, label, type, ...(parentId ? { parentId } : {}) })),
    referenceDataAvailable: classes.some((item) => item.access === 'reference_only')
  };
}

function splitLargeParentMoveProposals(items, alternativeGroups, classLabels, threshold = 5) {
  const alternativeProposalIds = new Set((alternativeGroups || []).flatMap((group) => group.proposalIds || []));
  const usedIds = new Set(items.map((item) => item.proposal?.id).filter(Boolean));
  return items.flatMap((item) => {
    const proposal = item.proposal || {};
    const operations = item.operations || [];
    if (alternativeProposalIds.has(proposal.id) || proposal.questions?.length
      || proposal.conflictGroups?.length || operations.length < threshold
      || !operations.every((operation) => operation.type === 'moveClass' && operation.destinationId)) return [item];

    const byParent = new Map();
    operations.forEach((operation, index) => {
      if (!byParent.has(operation.destinationId)) byParent.set(operation.destinationId, []);
      byParent.get(operation.destinationId).push({ operation, index });
    });
    if (byParent.size < 2 || ![...byParent.values()].some((group) => group.length >= threshold)) return [item];

    return [...byParent.entries()].map(([parentId, group], groupIndex) => {
      const parentLabel = classLabels.get(parentId) || parentId;
      const title = `${proposal.title || '移動案'}（${parentLabel}）`;
      let id = `${proposal.id}__parent_${groupIndex + 1}`;
      let suffix = groupIndex + 1;
      while (usedIds.has(id)) id = `${proposal.id}__parent_${++suffix}`;
      usedIds.add(id);
      const groupOperations = group.map(({ operation }) => operation);
      return {
        ...item,
        proposal: {
          ...proposal,
          id,
          title,
          summary: `移動先「${parentLabel}」への変更 ${groupOperations.length}件`,
          operations: groupOperations
        },
        operations: groupOperations
      };
    });
  });
}

function createReadTools(editorContext, snapshot) {
  const scopedTools = createScopedClassTools({ editorContext, snapshot });
  return scopedTools;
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
        client, apiKey: config.apiKey, model: config.model, signal,
        input: [
          { role: 'system', content: DISCUSSION_SYSTEM_PROMPT },
          { role: 'user', content: JSON.stringify({ message, taskType: plan.taskType, summary: conversationState.aiSummary || '', recentMessages, scope: agentScopeSummary(agentSnapshot), request: plan.summary }) }
        ],
        tools: scopedTools.definitions,
        executeTool: scopedTools.execute,
        maxOutputTokens: config.maxOutputTokens
      });
      if (agentSnapshot && editorContext.getFingerprint() !== agentSnapshot.fingerprint) {
        return { status: 'stale', message: '回答を作成している間にクラス階層が変わりました。最新状態で依頼し直してください。' };
      }
      return { status: 'responded', message: requireText(result.response) };
    } catch (error) {
      if (error?.code === 'stale_scope') return { status: 'stale', message: error.message };
      throw error;
    }
  }

  async function buildProposal({ work, plan, message, signal, workContext, onProgress }) {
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
    const structureInstructions = structureMode === 'design'
      ? '再編モードです。現在の構成をそのまま前提にせず、依頼範囲に合う新しい構成を設計してください。提案は移動先の親クラスごとに分け、1提案につき移動先の親クラスを1つだけ扱ってください。同じ親クラスへ移動する対象は1提案にまとめてください。新しい中間クラスが必要なら、そのクラスの追加と、その配下へ移す対象の移動を同じ提案に含めてください。追加クラスが複数必要なら追加クラスごとに別の提案に分けてください。既存クラスを使う方が適切な部分は再利用できます。'
      : moveOnlyRequest
        ? '通常移動モードです。既存構成を維持し、取得済みの既存クラスだけを移動先にしてください。新しいクラスの追加、既存クラスの改名、対象外クラスの再編は提案しないでください。'
        : `標準編集モードです。再編は行わず、許可された操作（${plan.effectiveOperations.join('、')}）だけを提案してください。移動が許可操作に含まれていない場合はクラスを移動せず、追加が含まれている場合は依頼された階層への追加だけを提案してください。`;
    const proposalInput = [
      { role: 'system', content: `${PROPOSAL_SYSTEM_PROMPT}\n\n${PROPOSAL_OUTPUT_RULES}` },
      { role: 'user', content: JSON.stringify({
        objective: work.objective,
        policy: work.policy,
        structureMode,
        reorganizationStyle,
        targetTypes: plan.targetTypes,
        structureInstructions,
        clarificationHistory: (workContext.clarificationHistory || []).slice(-12).map(({ role, text }) => ({
          role: role === 'assistant' ? 'assistant' : 'user',
          text: String(text || '').slice(0, 1600)
        })),
        ...((message || '').trim() && (message || '').trim() !== work.objective ? { latestUserResponse: message.trim() } : {}),
        operationTypes: plan.effectiveOperations,
        scope: agentScopeSummary(snapshot)
      }) }
    ];
    const reportedResearchMilestones = new Set();
    const requestProposal = async ({ previousResponse, errors = [] } = {}) => {
      if (previousResponse) await onProgress?.({ type: 'proposal_repair', plan });
      const repairInput = previousResponse ? [
        ...(previousResponse.input || proposalInput),
        { role: 'assistant', content: extractText(previousResponse.response) || JSON.stringify(previousResponse.response) },
        { role: 'user', content: JSON.stringify({
          instruction: '直前の変更案は検証に通りませんでした。利用者に質問せず、同じ依頼・許可範囲・取得済み情報を保ち、検証エラーを修正してください。判断可能な操作は維持してください。通常移動では、根拠のある候補があるクラスを不確実性付きでも提案し、候補がないクラスだけ理由付きholdにしてください。個別クラスの不確実性で他の提案を取り下げず、質問は作業全体を左右する未確定条件に限ってください。安全な操作が一つも作れない場合に限り空の提案を返し、その理由をmessageに記載してください。',
          validationErrors: errors
        }) }
      ] : proposalInput;
      return runScopedAgentLoop({
        client, apiKey: config.apiKey, model: config.model, signal,
        input: repairInput,
        tools: scopedTools.definitions,
        executeTool: scopedTools.execute,
        textFormat: { type: 'json_schema', name: 'class_change_proposals', strict: true, schema: PROPOSAL_RESPONSE_SCHEMA },
        maxOutputTokens: config.maxOutputTokens,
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
            await onProgress?.({ type: 'interim_report', text: report, plan });
          }
        }
      });
    };
    let generated;
    try {
      generated = await generateProposalWithSingleRepair({
        generate: requestProposal,
        validate: async (response) => {
          await onProgress?.({ type: 'proposal_validation', plan });
          const raw = JSON.parse(requireText(response.response));
          const requireTargetCoverage = moveOnlyRequest && !raw.proposals?.some((proposal) => proposal.questions?.length);
          return validateProposalResponse(localizeReferences(raw, snapshot, { completeTargetCoverage: requireTargetCoverage }), {
            editor: editorContext.editor,
            referenceIds: snapshot.referenceIds,
            changeIds: snapshot.editableIds,
            allowedOperations: plan.effectiveOperations,
            structureMode,
            targetRenameEnabled: plan.effectiveOperations.includes('rename_target_class'),
            dataVersion: snapshot.dataVersion,
            requireTargetCoverage
          });
        }
      });
    } catch (error) {
      if (error?.code === 'stale_scope') return { status: 'stale', checkpoint: { scope: work.scope || null }, message: error.message };
      throw error;
    }
    const agentResult = generated.response;
    if (editorContext.getFingerprint() !== snapshot.fingerprint) {
      return { status: 'stale', checkpoint: { scope: work.scope || null }, message: '変更案を作成している間にクラス階層が変わりました。最新状態で依頼し直してください。' };
    }
    const result = generated.validation;
    const targetReviewCounts = { move: 0, unchanged: 0, hold: 0 };
    result.targetReviews?.forEach((review) => { targetReviewCounts[review.disposition] += 1; });
    const targetReviewSummary = (() => {
      if (!result.targetReviews?.length) return '';
      const parts = [`選択範囲${result.targetReviews.length}件の判定：移動案${targetReviewCounts.move}件、現在の配置が適切${targetReviewCounts.unchanged}件、判断保留${targetReviewCounts.hold}件。`];
      const holds = result.targetReviews.filter((review) => review.disposition === 'hold');
      if (holds.length) {
        const examples = holds.slice(0, 3).map((review) => review.targetLabel);
        const remaining = holds.length - examples.length;
        parts.push(`判断保留の例：${examples.join('、')}${remaining ? `、ほか${remaining}件` : ''}。`);
      }
      return parts.join('\n');
    })();
    const classLabels = new Map(editorContext.editor.getState().classes.map((item) => [item.id, item.label]));
    const splitProposals = moveOnlyRequest
      ? splitLargeParentMoveProposals(result.proposals, result.alternativeGroups, classLabels)
      : result.proposals;
    const proposalItems = splitProposals.map((item) => ({
      type: 'proposal', proposal: { ...item.proposal, operations: item.operations }, status: 'pending',
      excludedOperationIndexes: new Set(), editableIds: item.editableIds, availableIds: item.availableIds,
      operationPolicy: item.operationPolicy, baseFingerprint: item.baseFingerprint,
      baseDataHash: snapshot.dataVersion, candidate: item.candidate
    }));
    const { proposals, alternativeGroups } = connectAlternativeGroups(proposalItems, result.alternativeGroups);
    if (typeof getCurrentDataHash === 'function') {
      const baseDataHash = await getCurrentDataHash();
      proposals.forEach((item) => { item.baseDataHash = baseDataHash; });
    }
    const unanswered = proposals.find((item) => item.proposal.questions?.length);
    if (unanswered) return {
      status: 'awaiting_user',
      pendingInteraction: { question: unanswered.proposal.questions[0].text, options: unanswered.proposal.questions[0].options.map((option) => option.label) },
      checkpoint: { scope: work.scope || null }
    };
    if (!proposals.length && !result.blocked?.length && !result.scopeRequests?.length) {
      const evaluatedIds = work.scope?.editableIds || [];
      return {
        status: 'completed',
        message: [agentResult.message || '評価の結果、変更案はありません。', targetReviewSummary].filter(Boolean).join('\n\n'),
        checkpoint: {
          stage: 'completed_no_changes',
          cursor: evaluatedIds.length,
          completedIds: evaluatedIds,
          remainingIds: [],
          dataVersion: work.scope?.dataVersion || ''
        }
      };
    }
    if (!proposals.length) return createProposalValidationFailure(result, work.scope || null);
    return {
      status: 'proposal_review',
      message: [result.message, targetReviewSummary].filter(Boolean).join('\n\n'),
      proposals, alternativeGroups, blocked: result.blocked, scopeRequests: result.scopeRequests
    };
  }

  return Object.freeze({ respond, buildProposal });
}
