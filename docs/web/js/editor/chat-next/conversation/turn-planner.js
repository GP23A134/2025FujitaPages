import { TURN_PLAN_SCHEMA } from './turn-plan-schema.js?v=20261215-conversation-memo-v2';
import { TURN_PLAN_SYSTEM_PROMPT } from '../prompts/planning/turn-plan-prompt.js?v=20261221-instance-top-class-terms-v2';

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
    const instanceModePrompt = turnInput.editorMode === 'instance'
      ? `\n\nインスタンス編集モードの用語はトップ・クラス・インスタンスです。内部階層type=topはトップ、type=middleはクラス、type=classはインスタンスを表します。targetTypesもこの対応に従い、個々のインスタンスを対象にするときはclassを指定します。このモードに中間クラスという第4の階層はありません。依頼文で「トップ」と言われたら上位階層の構造案、「クラス」と言われたらトップ配下の分類、「インスタンス」と言われたら個々のデータとして解釈してください。元データのインスタンスラベルが英語でも、新設するトップ名・クラス名は意味を読み取り自然な日本語にしてください。既存のトップ・クラスを再利用する場合は名前を変更しません.`
      : '';
    const activeStructurePrompt = turnInput.activeInstanceStructureProposal
      ? `\n\n現在、次のインスタンス由来の上位クラス構造案が編集中です。今回の発言がこの案の修正依頼か、相談・別作業かを、単語の一致だけで決めず、依頼の意味と直近の会話から判断してください。構造案の修正依頼なら既存案を修正する専用処理へ渡すため、TurnPlanをturnDisposition=start_work、taskType=change、structureMode=design、reorganizationStyle=rebuild_subclasses、targetTypes=['class']、changeOperations=['add_top_class']にしてください。個別インスタンスの移動を求められていない限りmove_target_classは含めません。相談・質問・無関係な依頼なら、その意図に沿って通常どおり計画してください。チャット文だけで構造案を決定したり、移動案を開始したりしません。\n編集中の構造案: ${JSON.stringify(turnInput.activeInstanceStructureProposal)}`
      : '';
    const systemPrompt = `${TURN_PLAN_SYSTEM_PROMPT}${instanceModePrompt}${activeStructurePrompt}`;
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
