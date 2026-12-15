export const TURN_DISPOSITIONS = Object.freeze([
  'respond',
  'answer_pending',
  'continue_work',
  'start_work'
]);

export const CHANGE_OPERATIONS = Object.freeze([
  'move_target_class',
  'move_middle_class',
  'move_top_class',
  'promote_middle_class',
  'delete_middle_class',
  'delete_top_class',
  'add_top_class',
  'add_middle_class',
  'rename_top_class',
  'rename_middle_class',
  'rename_target_class'
]);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim().length > 0;

export function validateTurnPlan(plan, conversationState) {
  const errors = [];
  if (!isRecord(plan)) return { valid: false, errors: ['TurnPlanはオブジェクトである必要があります。'] };
  if (!TURN_DISPOSITIONS.includes(plan.turnDisposition)) errors.push('turnDispositionが不正です。');
  if (!['ready', 'needs_clarification', 'partially_supported', 'unsupported'].includes(plan.status)) errors.push('statusが不正です。');
  if (!['read_only', 'change', 'mixed'].includes(plan.taskType)) errors.push('taskTypeが不正です。');
  if (!Array.isArray(plan.targetTypes) || plan.targetTypes.length < 1 || plan.targetTypes.length > 3
    || plan.targetTypes.some((type) => !['top', 'middle', 'class'].includes(type))
    || new Set(plan.targetTypes).size !== plan.targetTypes.length) errors.push('targetTypesが不正です。');
  if (!isText(plan.summary)) errors.push('summaryが必要です。');
  if (typeof plan.reply !== 'string') errors.push('replyは文字列が必要です。');
  if (plan.reorganizationStyle === 'rebuild_subclasses') {
    const notes = plan.conversationMemo;
    if (!isRecord(notes)
      || typeof notes.summary !== 'string'
      || !['confirmedPoints', 'preferences', 'labelRules', 'tentativeSuggestions', 'openItems']
        .every((key) => Array.isArray(notes[key]) && notes[key].every((item) => typeof item === 'string'))
      || !isRecord(notes.structureDesign)
      || !['groupingRules', 'otherConstraints']
        .every((key) => Array.isArray(notes.structureDesign[key])
          && notes.structureDesign[key].every((item) => typeof item === 'string'))
      || !(notes.structureDesign.maxDepthBelowFixedRoot === null
        || (Number.isSafeInteger(notes.structureDesign.maxDepthBelowFixedRoot)
          && notes.structureDesign.maxDepthBelowFixedRoot >= 1 && notes.structureDesign.maxDepthBelowFixedRoot <= 12))) {
      errors.push('再編計画の会話メモが不正です。');
    }
  }
  if (plan.progressComments !== undefined && (!isRecord(plan.progressComments)
    || ['scope', 'hierarchy', 'organization', 'answer', 'proposal', 'research', 'validation', 'repair']
      .some((key) => typeof plan.progressComments[key] !== 'string'))) {
    errors.push('progressCommentsが不正です。');
  }
  if (!Array.isArray(plan.changeOperations)
    || plan.changeOperations.some((operation) => !CHANGE_OPERATIONS.includes(operation))
    || new Set(plan.changeOperations).size !== plan.changeOperations.length) {
    errors.push('changeOperationsに不正な操作があります。');
  }
  if (!Array.isArray(plan.questions) || !Array.isArray(plan.unsupportedParts)
    || plan.questions.some((item) => !isRecord(item) || !isText(item.id) || !isText(item.text)
      || !Array.isArray(item.options) || item.options.length > 4
      || item.options.some((option) => !isRecord(option) || !isText(option.id) || !isText(option.label)))
    || plan.unsupportedParts.some((item) => !isRecord(item) || !isText(item.description) || !isText(item.reason))) {
    errors.push('questionsとunsupportedPartsの内容が不正です。');
  }
  if (!isRecord(plan.dataNeeds)
    || typeof plan.dataNeeds.hierarchyIndex !== 'boolean'
    || typeof plan.dataNeeds.selectedClassDetails !== 'boolean'
    || !['none', 'direct_parent', 'ancestor_chain'].includes(plan.dataNeeds.parentContext)
    || !['none', 'membership_summary', 'instance_content'].includes(plan.dataNeeds.instanceContext)) {
    errors.push('dataNeedsが不正です。');
  }
  if (!isRecord(plan.scopeNeeds)
    || typeof plan.scopeNeeds.referenceBeyondSelection !== 'boolean'
    || typeof plan.scopeNeeds.changeBeyondSelection !== 'boolean') errors.push('scopeNeedsが不正です。');
  if (plan.status === 'needs_clarification' && (!Array.isArray(plan.questions) || plan.questions.length === 0)) errors.push('確認待ちには質問が必要です。');
  if (plan.status === 'ready' && Array.isArray(plan.questions) && plan.questions.length > 0) errors.push('readyの計画に未解決の質問を含められません。');
  if (plan.status === 'unsupported' && Array.isArray(plan.unsupportedParts) && plan.unsupportedParts.length === 0) errors.push('unsupportedには未対応の内容と理由が必要です。');
  if (plan.status === 'partially_supported' && (!Array.isArray(plan.unsupportedParts) || plan.unsupportedParts.length === 0)) errors.push('partially_supportedには未対応の内容と理由が必要です。');
  if (plan.turnDisposition === 'respond' && plan.taskType === 'change') errors.push('変更作業を通常応答として処理できません。');
  if (plan.turnDisposition === 'answer_pending' && !conversationState?.pendingInteraction) errors.push('回答対象の保留中確認がありません。');
  if (plan.turnDisposition === 'answer_pending' && (plan.changeOperations?.length || plan.questions?.length)) errors.push('保留中の回答は既存作業を再開するため、新しい操作や確認を含められません。');
  if (plan.turnDisposition === 'continue_work' && !conversationState?.activeWorkId) errors.push('継続対象の作業がありません。');
  if (plan.turnDisposition === 'continue_work' && !['change', 'mixed'].includes(plan.taskType)) errors.push('作業継続にはchangeまたはmixedが必要です。');
  if (plan.turnDisposition === 'start_work' && !['change', 'mixed'].includes(plan.taskType)) errors.push('新規作業にはchangeまたはmixedが必要です。');
  if (plan.turnDisposition === 'start_work' && plan.status !== 'unsupported' && plan.changeOperations?.length === 0) errors.push('新規変更作業には要求操作が必要です。');
  if (plan.turnDisposition === 'start_work' && plan.status === 'unsupported' && plan.changeOperations?.length) errors.push('未対応の作業に実行候補の操作を含められません。');
  if (plan.turnDisposition === 'respond' && plan.taskType === 'read_only'
    && plan.dataNeeds && !plan.dataNeeds.hierarchyIndex && !plan.dataNeeds.selectedClassDetails
    && plan.dataNeeds.parentContext === 'none' && plan.dataNeeds.instanceContext === 'none' && !isText(plan.reply)) {
    errors.push('データ取得を伴わない応答にはreplyが必要です。');
  }
  if (plan.turnDisposition !== 'start_work' && plan.turnDisposition !== 'continue_work' && plan.changeOperations?.length) {
    errors.push('作業以外の発言に変更操作が含まれています。');
  }
  return { valid: errors.length === 0, errors };
}
