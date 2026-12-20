import { TURN_PLAN_SCHEMA } from './turn-plan-schema.js?v=20261215-conversation-memo-v2';
import { TURN_PLAN_SYSTEM_PROMPT } from '../prompts/planning/turn-plan-prompt.js?v=20261221-hierarchy-prompt-isolation-v1';
import { INSTANCE_TURN_PLAN_SYSTEM_PROMPT } from '../prompts/planning/instance-turn-plan-prompt.js?v=20261221-instance-prompt-isolation-v1';

const RECENT_CONTEXT_MESSAGES = 6;

function extractText(response) {
  const text = response?.output?.flatMap((item) => item.content || [])
    .find((item) => item.type === 'output_text')?.text;
  if (typeof text !== 'string') throw new Error('AIからターン計画を受け取れませんでした。');
  return text;
}

export function buildTurnInput({ message, conversationState, uiSnapshot }) {
  let relevantSource = Array.isArray(conversationState?.relevantMessages)
    ? conversationState.relevantMessages.slice(-RECENT_CONTEXT_MESSAGES).flatMap((item) => {
      if (!['user', 'assistant'].includes(item?.role) || typeof item.text !== 'string') return [];
      return [{ role: item.role, text: item.text }];
    }) : [];
  const last = relevantSource.at(-1);
  if (last?.role === 'user' && last.text.trim() === String(message || '').trim()) relevantSource = relevantSource.slice(0, -1);
  const activeWork = conversationState?.activeWork;
  const pending = conversationState?.pendingInteraction;
  return {
    message: String(message || '').trim(),
    editorMode: globalThis.window?.appMode === 'instance' ? 'instance' : 'hierarchy',
    conversationSummary: activeWork ? '' : typeof conversationState?.aiSummary === 'string' ? conversationState.aiSummary : '',
    conversationMemory: conversationState?.conversationMemo || null,
    relevantMessages: relevantSource,
    activeWork: activeWork ? {
      objective: typeof activeWork.objective === 'string' ? activeWork.objective.slice(0, 1000) : '',
      policy: typeof activeWork.policy === 'string' ? activeWork.policy.slice(0, 1500) : '',
      structureMode: activeWork.structureMode || 'existing',
      reorganizationStyle: activeWork.reorganizationStyle || 'not_applicable',
      status: typeof activeWork.status === 'string' ? activeWork.status : '',
      draftContext: activeWork.draftContext || null
    } : null,
    latestCompletedWork: conversationState?.latestCompletedWork ? {
      objective: conversationState.latestCompletedWork.objective || '',
      status: conversationState.latestCompletedWork.status || 'completed',
      draftContext: conversationState.latestCompletedWork.draftContext || null
    } : null,
    pendingInteraction: pending ? {
      question: typeof pending.question === 'string' ? pending.question.slice(0, 1200) : '',
      options: Array.isArray(pending.options) ? pending.options.slice(0, 4).map((option) => String(option.label || '').slice(0, 300)) : []
    } : null,
    scopeContext: uiSnapshot?.scopeContext || null,
    currentDataVersion: uiSnapshot?.scopeSnapshot?.dataVersion || uiSnapshot?.scopeSnapshot?.scope?.dataVersion || '',
    selectedClasses: (uiSnapshot?.scopeSnapshot?.context?.classes || [])
      .filter((item) => item.access === 'editable')
      .map(({ id, label, type, parentId, descendantTargetCount }) => ({
        id, label, type,
        ...(parentId ? { parentId } : {}),
        ...(Number.isSafeInteger(descendantTargetCount) ? { descendantTargetCount } : {})
      })),
    activeInstanceStructureProposal: globalThis.window?.appMode === 'instance'
      && Array.isArray(uiSnapshot?.previousInstanceUpperClassStructure?.upperClasses)
      ? {
        upperClasses: uiSnapshot.previousInstanceUpperClassStructure.upperClasses.map((upper) => ({
          name: String(upper?.name || ''),
          criteria: String(upper?.criteria || ''),
          terminalClasses: (Array.isArray(upper?.terminalClasses) ? upper.terminalClasses : []).map((terminal) => ({
            name: String(terminal?.name || ''),
            criteria: String(terminal?.criteria || '')
          }))
        }))
      } : null
  };
}

export function createTurnPlanner({ client, getApiRequestConfig }) {
  if (!client || typeof client.request !== 'function') throw new TypeError('AI通信クライアントが必要です。');
  if (typeof getApiRequestConfig !== 'function') throw new TypeError('API設定取得関数が必要です。');

  return async function planTurn({ conversationState, message, signal, uiSnapshot }) {
    const config = getApiRequestConfig();
    const turnInput = buildTurnInput({ message, conversationState, uiSnapshot });
    const systemPrompt = turnInput.editorMode === 'instance'
      ? `${INSTANCE_TURN_PLAN_SYSTEM_PROMPT}${turnInput.activeInstanceStructureProposal
        ? `\n\n編集中のインスタンス構造案:\n${JSON.stringify(turnInput.activeInstanceStructureProposal)}` : ''}`
      : TURN_PLAN_SYSTEM_PROMPT;
    const response = await client.request({
      apiKey: config.apiKey,
      model: config.model,
      diagnosticTaskLabel: '依頼内容の整理',
      signal,
      input: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: JSON.stringify(turnInput) }
      ],
      maxOutputTokens: config.maxOutputTokens,
      textFormat: { type: 'json_schema', name: 'class_editor_turn_plan', strict: true, schema: TURN_PLAN_SCHEMA }
    });
    try { return JSON.parse(extractText(response)); }
    catch (error) {
      if (error instanceof SyntaxError) throw new Error('AIのターン計画が有効なJSONではありません。');
      throw error;
    }
  };
}
