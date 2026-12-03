import { TURN_PLAN_SCHEMA } from './turn-plan-schema.js';
import { TURN_PLAN_SYSTEM_PROMPT } from '../prompts/planning/turn-plan-prompt.js?v=20261203-hierarchy-contract-v1';

const MAX_SUMMARY = 4000;
const MAX_MESSAGE_COUNT = 8;
const MAX_MESSAGE_LENGTH = 1200;

function extractText(response) {
  const text = response?.output?.flatMap((item) => item.content || [])
    .find((item) => item.type === 'output_text')?.text;
  if (typeof text !== 'string') throw new Error('AIからターン計画を受け取れませんでした。');
  return text;
}

export function buildTurnInput({ message, conversationState, uiSnapshot }) {
  let relevantSource = Array.isArray(conversationState?.relevantMessages)
    ? conversationState.relevantMessages.slice(-MAX_MESSAGE_COUNT).flatMap((item) => {
      if (!['user', 'assistant'].includes(item?.role) || typeof item.text !== 'string') return [];
      return [{ role: item.role, text: item.text.slice(-MAX_MESSAGE_LENGTH) }];
    }) : [];
  const last = relevantSource.at(-1);
  if (last?.role === 'user' && last.text.trim() === String(message || '').trim()) relevantSource = relevantSource.slice(0, -1);
  const activeWork = conversationState?.activeWork;
  const pending = conversationState?.pendingInteraction;
  return {
    message: String(message || '').trim().slice(-MAX_MESSAGE_LENGTH),
    conversationSummary: typeof conversationState?.aiSummary === 'string'
      ? conversationState.aiSummary.slice(-MAX_SUMMARY) : '',
    relevantMessages: relevantSource,
    activeWork: activeWork ? {
      objective: typeof activeWork.objective === 'string' ? activeWork.objective.slice(0, 1000) : '',
      policy: typeof activeWork.policy === 'string' ? activeWork.policy.slice(0, 1500) : '',
      status: typeof activeWork.status === 'string' ? activeWork.status : ''
    } : null,
    pendingInteraction: pending ? {
      question: typeof pending.question === 'string' ? pending.question.slice(0, 1200) : '',
      options: Array.isArray(pending.options) ? pending.options.slice(0, 4).map((option) => String(option.label || '').slice(0, 300)) : []
    } : null,
    scopeControls: {
      hasSelection: Array.isArray(uiSnapshot?.selectedIds) && uiSnapshot.selectedIds.length > 0,
      referenceParents: uiSnapshot?.referenceParents === true,
      referenceIntermediate: uiSnapshot?.referenceIntermediate === true
    },
    scopeContext: uiSnapshot?.scopeContext || null
  };
}

export function createTurnPlanner({ client, getApiRequestConfig }) {
  if (!client || typeof client.request !== 'function') throw new TypeError('AI通信クライアントが必要です。');
  if (typeof getApiRequestConfig !== 'function') throw new TypeError('API設定取得関数が必要です。');

  return async function planTurn({ conversationState, message, signal, uiSnapshot }) {
    const config = getApiRequestConfig();
    const response = await client.request({
      apiKey: config.apiKey,
      model: config.model,
      signal,
      input: [
        { role: 'system', content: TURN_PLAN_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(buildTurnInput({ message, conversationState, uiSnapshot })) }
      ],
      textFormat: { type: 'json_schema', name: 'class_editor_turn_plan', strict: true, schema: TURN_PLAN_SCHEMA }
    });
    try { return JSON.parse(extractText(response)); }
    catch (error) {
      if (error instanceof SyntaxError) throw new Error('AIのターン計画が有効なJSONではありません。');
      throw error;
    }
  };
}
