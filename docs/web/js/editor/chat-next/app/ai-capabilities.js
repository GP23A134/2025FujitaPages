import { DISCUSSION_SYSTEM_PROMPT, PROPOSAL_SYSTEM_PROMPT } from '../prompts/discussion/discussion-prompt.js?v=20261203-token-control-v1';
import { PROPOSAL_RESPONSE_SCHEMA } from '../proposals/proposal-schema.js';
import { validateProposalResponse } from '../proposals/proposal-contract.js';

const extractText = (response) => response?.output?.flatMap((item) => item.content || [])
  .find((item) => item.type === 'output_text')?.text;

function requireText(response) {
  const text = extractText(response);
  if (typeof text !== 'string' || !text.trim()) throw new Error('AIから回答を受け取れませんでした。');
  return text.trim();
}

function localizeReferences(response, context) {
  const value = JSON.parse(JSON.stringify(response));
  for (const proposal of value.proposals || []) {
    for (const operation of proposal.operations || []) {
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
  return value;
}

export function createAiCapabilities({ client, getApiRequestConfig, editorContext, getCurrentDataHash }) {
  async function respond({ conversationState, message, plan, signal, scopeSnapshot, expandedScopeSnapshot }) {
    if (plan.dataNeeds.instanceContext === 'instance_content') {
      return { status: 'responded', message: '個別インスタンスの内容は安全な画面APIから取得できないため回答できません。クラス名や階層についてなら回答できます。' };
    }
    if (!expandedScopeSnapshot
      && (plan.dataNeeds.hierarchyIndex || plan.scopeNeeds?.referenceBeyondSelection)) {
      return { status: 'responded', message: '選択範囲外の階層を参照する必要があります。上位・中間クラスの参照スイッチをONにするか、対象クラスを選択して依頼してください。' };
    }
    const responseScope = plan.dataNeeds.hierarchyIndex || plan.dataNeeds.parentContext !== 'none'
      || plan.scopeNeeds?.referenceBeyondSelection
      ? expandedScopeSnapshot || scopeSnapshot : scopeSnapshot;
    const config = getApiRequestConfig();
    const recentMessages = (conversationState.relevantMessages || [])
      .filter((item) => !(item?.role === 'user' && item.text?.trim() === message.trim()))
      .slice(-6);
    const response = await client.request({
      apiKey: config.apiKey, model: config.model, signal,
      input: [
        { role: 'system', content: DISCUSSION_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify({ message, summary: conversationState.aiSummary || '', recentMessages, scope: responseScope?.context || null, request: plan.summary }) }
      ],
      maxOutputTokens: config.maxOutputTokens
    });
    return { status: 'responded', message: requireText(response) };
  }

  async function buildProposal({ work, plan, message, signal, workContext }) {
    if (workContext.scopeIsStale) return { status: 'stale', checkpoint: { scope: work.scope || null } };
    const snapshot = workContext.expandedScopeSnapshot || workContext.scopeSnapshot;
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
    const response = await client.request({
      apiKey: config.apiKey, model: config.model, signal,
      input: [
        { role: 'system', content: PROPOSAL_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify({
          objective: work.objective,
          policy: work.policy,
          ...((message || '').trim() && (message || '').trim() !== work.objective ? { latestUserResponse: message.trim() } : {}),
          operationTypes: plan.effectiveOperations,
          scope: snapshot.context
        }) }
      ],
      textFormat: { type: 'json_schema', name: 'class_change_proposals', strict: true, schema: PROPOSAL_RESPONSE_SCHEMA },
      maxOutputTokens: config.maxOutputTokens
    });
    const raw = JSON.parse(requireText(response));
    const localized = localizeReferences(raw, snapshot);
    const result = validateProposalResponse(localized, {
      editor: editorContext.editor,
      referenceIds: snapshot.referenceIds,
      changeIds: snapshot.editableIds,
      allowedOperations: plan.effectiveOperations,
      targetRenameEnabled: plan.effectiveOperations.includes('rename_target_class'),
      dataVersion: snapshot.dataVersion
    });
    const proposals = result.proposals.map((item) => ({
      type: 'proposal', proposal: { ...item.proposal, operations: item.operations }, status: 'pending',
      excludedOperationIndexes: new Set(), editableIds: item.editableIds, availableIds: item.availableIds,
      operationPolicy: item.operationPolicy, baseFingerprint: item.baseFingerprint,
      baseDataHash: snapshot.dataVersion, candidate: item.candidate
    }));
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
    if (!proposals.length) return {
      status: 'awaiting_user',
      pendingInteraction: { question: result.blocked[0]?.reason || result.message || '安全に検証できる変更案を作れませんでした。対象や変更内容を具体化してください。', options: [] },
      checkpoint: { scope: work.scope || null }
    };
    return { status: 'proposal_review', message: result.message, proposals, blocked: result.blocked, scopeRequests: result.scopeRequests };
  }

  return Object.freeze({ respond, buildProposal });
}
