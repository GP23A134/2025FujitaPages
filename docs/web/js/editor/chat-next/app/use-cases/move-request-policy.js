const MOVE_OPERATIONS = new Set(['move_top_class', 'move_middle_class', 'move_target_class']);
const CLASS_ADDITION_OPERATIONS = new Set(['add_top_class', 'add_middle_class']);

function normalizeMessage(message) {
  return String(message || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
}

function isMoveRequest(message) {
  const text = normalizeMessage(message);
  const asksToMove = /(?:移動先|移動案|移動して|移して|移す|振り分け)/u.test(text);
  const asksForReorganization = /(?:再編|組み換え|作り直|分割|構造.{0,8}(?:見直|変更|作成))/u.test(text);
  return asksToMove && !asksForReorganization;
}

function explicitlyAllowsClassAddition(message) {
  const text = normalizeMessage(message);
  if (/(?:追加|新設|作成)(?:は|を|も)?(?:しない|しなくて|不要|いらない|なし|含めない|含めず|許可しない)/u.test(text)) return false;
  return /(?:必要なら|必要に応じて).{0,16}(?:中間|上位)?クラス.{0,8}(?:追加|新設|作成)/u.test(text)
    || /(?:(?:中間|上位)?クラス)?(?:追加|新設|作成).{0,16}(?:許可|してもいい|してよい|構わない|可能|認め)/u.test(text)
    || /(?:追加|新設|作成)(?:を|も)?許可/u.test(text);
}

export function normalizeMoveRequestPlan(message, plan) {
  if (!isMoveRequest(message) || plan?.status !== 'ready' || plan.turnDisposition !== 'start_work') return plan;

  const operations = Array.isArray(plan.changeOperations) ? plan.changeOperations : [];
  const requestedMoves = operations.filter((operation) => MOVE_OPERATIONS.has(operation));
  if (!requestedMoves.length) return plan;

  const hasStructuralPlan = plan.structureMode === 'design'
    || plan.reorganizationStyle === 'rebuild_subclasses'
    || operations.some((operation) => CLASS_ADDITION_OPERATIONS.has(operation));
  const allowsAddition = explicitlyAllowsClassAddition(message);
  if (hasStructuralPlan && !allowsAddition) {
    return {
      ...plan,
      status: 'needs_clarification',
      taskType: 'change',
      structureMode: 'existing',
      reorganizationStyle: 'targeted_adjustment',
      changeOperations: requestedMoves,
      questions: [{
        id: 'move-structure-addition-approval',
        text: '既存クラスへの移動先だけでは整理できない場合、必要な上位クラスや中間クラスを追加する変更案を作成してよいですか？',
        options: [
          { id: 'allow-class-addition', label: '必要なら上位・中間クラスの追加を許可する' },
          { id: 'existing-classes-only', label: '既存クラスだけで進める' }
        ]
      }]
    };
  }

  return {
    ...plan,
    taskType: 'change',
    structureMode: 'existing',
    reorganizationStyle: 'targeted_adjustment',
    changeOperations: allowsAddition
      ? operations.filter((operation) => MOVE_OPERATIONS.has(operation) || CLASS_ADDITION_OPERATIONS.has(operation))
      : requestedMoves
  };
}

export function normalizeReorganizationTargetPlan(plan) {
  if (plan?.reorganizationStyle !== 'rebuild_subclasses') return plan;
  const moveOperationMap = new Map([
    ['move_top_class', 'move_target_class'],
    ['move_middle_class', 'move_target_class'],
    ['move_target_class', 'move_target_class']
  ]);
  const operationFields = ['changeOperations', 'requestedOperations', 'effectiveOperations'];
  const hasMove = operationFields.some((field) => Array.isArray(plan[field])
    && plan[field].some((operation) => moveOperationMap.has(operation)));
  if (!hasMove) return plan;
  return {
    ...plan,
    targetTypes: ['class'],
    ...Object.fromEntries(operationFields
      .filter((field) => Array.isArray(plan[field]))
      .map((field) => [field, [...new Set(plan[field].map((operation) => moveOperationMap.get(operation) || operation))]]))
  };
}

export function resolveClassAdditionApproval(message) {
  const text = normalizeMessage(message);
  if (/(?:既存クラスだけ|追加しない|追加なし|許可しない|いいえ|不要)/u.test(text)) return 'declined';
  if (/(?:必要なら上位・中間クラスの追加を許可|必要なら(?:上位|中間)クラスを追加|必要な(?:上位|中間)クラスを追加|追加を許可|追加も許可|新設を許可|許可する|追加してよい|はい)/u.test(text)) return 'approved';
  return null;
}

export function getClassAdditionPermissionOperations(decision) {
  return decision === 'approved' ? ['add_top_class', 'add_middle_class'] : [];
}
