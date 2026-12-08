import { CHANGE_OPERATIONS } from './turn-plan.js?v=20261204-explicit-routing-v1';

const CLASS_TYPES = new Set(['top', 'middle', 'class']);
const SCOPE_KEYS = new Set([
  'workId', 'editableIds', 'referenceIds', 'allowedTargetTypes', 'allowedOperations',
  'dataFingerprint', 'dataVersion', 'budget'
]);
const BUDGET_KEYS = new Set(['maxCalls', 'maxElapsedMs', 'maxTokens', 'maxPages']);
const FORBIDDEN_PLAN_KEYS = new Set([
  'workId', 'editableIds', 'referenceIds', 'targetIds', 'authorizedScope',
  'allowedOperations', 'dataFingerprint', 'dataVersion', 'budget'
]);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim().length > 0;
const isUniqueTextList = (value) => Array.isArray(value)
  && value.every(isText)
  && new Set(value).size === value.length;
const isOptionalPositiveInteger = (value) => value === null || (Number.isSafeInteger(value) && value > 0);

export function validateAuthorizedScope(scope) {
  const errors = [];
  if (!isRecord(scope)) return { valid: false, errors: ['AuthorizedScopeはオブジェクトである必要があります。'] };
  if (Object.keys(scope).some((key) => !SCOPE_KEYS.has(key))) errors.push('AuthorizedScopeに未定義の項目があります。');
  if (!isText(scope.workId)) errors.push('workIdが必要です。');
  if (!isUniqueTextList(scope.editableIds) || scope.editableIds.length === 0) errors.push('editableIdsには重複のない対象IDが必要です。');
  if (!isUniqueTextList(scope.referenceIds)) errors.push('referenceIdsは重複のないID一覧である必要があります。');
  if (Array.isArray(scope.editableIds) && Array.isArray(scope.referenceIds)
    && scope.editableIds.some((id) => scope.referenceIds.includes(id))) {
    errors.push('編集対象IDと参照専用IDは重複できません。');
  }
  if (!Array.isArray(scope.allowedTargetTypes) || scope.allowedTargetTypes.length === 0
    || scope.allowedTargetTypes.some((type) => !CLASS_TYPES.has(type))
    || new Set(scope.allowedTargetTypes).size !== scope.allowedTargetTypes.length) {
    errors.push('allowedTargetTypesが不正です。');
  }
  if (!Array.isArray(scope.allowedOperations) || scope.allowedOperations.some((operation) => !CHANGE_OPERATIONS.includes(operation))
    || new Set(scope.allowedOperations).size !== scope.allowedOperations.length) {
    errors.push('allowedOperationsが不正です。');
  }
  if (!isText(scope.dataFingerprint)) errors.push('dataFingerprintが必要です。');
  if (scope.dataVersion !== null && !isText(scope.dataVersion)) errors.push('dataVersionは文字列または未設定である必要があります。');
  if (!isRecord(scope.budget)
    || Object.keys(scope.budget).some((key) => !BUDGET_KEYS.has(key))
    || !['maxCalls', 'maxElapsedMs', 'maxTokens', 'maxPages'].every((key) => isOptionalPositiveInteger(scope.budget[key]))) {
    errors.push('budgetには正の整数または未設定を指定してください。');
  }
  return { valid: errors.length === 0, errors };
}

export function createAuthorizedScope(input) {
  const scope = {
    workId: input?.workId,
    editableIds: Array.isArray(input?.editableIds) ? [...input.editableIds] : input?.editableIds,
    referenceIds: Array.isArray(input?.referenceIds) ? [...input.referenceIds] : input?.referenceIds,
    allowedTargetTypes: Array.isArray(input?.allowedTargetTypes) ? [...input.allowedTargetTypes] : input?.allowedTargetTypes,
    allowedOperations: Array.isArray(input?.allowedOperations) ? [...input.allowedOperations] : input?.allowedOperations,
    dataFingerprint: input?.dataFingerprint,
    dataVersion: input?.dataVersion,
    budget: isRecord(input?.budget) ? { ...input.budget } : input?.budget
  };
  const result = validateAuthorizedScope(scope);
  if (!result.valid) throw new TypeError(result.errors.join(' '));
  Object.freeze(scope.editableIds);
  Object.freeze(scope.referenceIds);
  Object.freeze(scope.allowedTargetTypes);
  Object.freeze(scope.allowedOperations);
  Object.freeze(scope.budget);
  return Object.freeze(scope);
}

// Call after validateTurnPlan; this gate checks authorization, not the TurnPlan schema.
export function validateProposedPlanAgainstScope(plan, scope) {
  const scopeResult = validateAuthorizedScope(scope);
  const errors = [...scopeResult.errors];
  if (!isRecord(plan)) return { valid: false, errors: [...errors, 'ProposedPlanはオブジェクトである必要があります。'] };
  if (Object.keys(plan).some((key) => FORBIDDEN_PLAN_KEYS.has(key))) errors.push('ProposedPlanにアプリ側だけが管理する項目があります。');
  if (!Array.isArray(plan.changeOperations)) errors.push('changeOperationsが必要です。');
  else {
    const unauthorized = plan.changeOperations.filter((operation) => !scope?.allowedOperations?.includes(operation));
    if (unauthorized.length) errors.push('計画に許可範囲外の操作が含まれています。');
  }
  if (!Array.isArray(plan.targetTypes)) errors.push('targetTypesが必要です。');
  else if (plan.targetTypes.some((type) => !scope?.allowedTargetTypes?.includes(type))) errors.push('計画に許可範囲外の階層が含まれています。');
  if (plan.scopeNeeds?.changeBeyondSelection === true) errors.push('選択範囲外への変更要求は許可されていません。');
  if (plan.scopeNeeds?.referenceBeyondSelection === true && !(scope?.referenceIds?.length > 0)) {
    errors.push('参照許可されたクラスがないため、選択範囲外の参照要求は許可されていません。');
  }
  if (plan.dataNeeds?.instanceContext && plan.dataNeeds.instanceContext !== 'none') {
    errors.push('インスタンス情報の取得要求は許可されていません。');
  }
  return { valid: errors.length === 0, errors };
}
