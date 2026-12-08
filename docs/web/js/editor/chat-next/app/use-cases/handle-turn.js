import { validateTurnPlan } from '../../conversation/turn-plan.js?v=20261204-explicit-routing-v1';
import { formatUnsupportedParts } from '../../conversation/unsupported-part-text.js?v=20261207-unsupported-parts-v1';
import { DEFAULT_CHAT_FEATURE_FLAGS } from '../feature-flags.js?v=20261207-tool-rollout-stages-v1';

function invoke(dependency, method, input) {
  if (typeof dependency === 'function') return dependency(input);
  if (typeof dependency?.[method] === 'function') return dependency[method](input);
  throw new TypeError(`処理 ${method} が接続されていません。`);
}

function applyTargetTypesToSnapshot(snapshot, targetTypes) {
  if (!snapshot) return snapshot;
  const allowedTypes = new Set(targetTypes);
  const selectedIds = [...(snapshot.selectedIds || [])];
  const selectedIdSet = new Set(selectedIds);
  const classesByOpaqueId = new Map((snapshot.context?.classes || []).map((item) => [item.id, item]));
  const editableIds = selectedIds.filter((localId) => {
    const opaqueId = snapshot.opaqueIdByLocalId?.get(localId);
    const item = classesByOpaqueId.get(opaqueId);
    return item && allowedTypes.has(item.type);
  });
  const editableIdSet = new Set(editableIds);
  const editableOpaqueIds = editableIds.map((localId) => snapshot.opaqueIdByLocalId?.get(localId)).filter(Boolean);
  const context = snapshot.context ? {
    ...snapshot.context,
    classes: (snapshot.context.classes || []).map((item) => {
      const localId = snapshot.localIdByOpaqueId?.get(item.id);
      return {
        ...item,
        access: localId && selectedIdSet.has(localId) && !editableIdSet.has(localId)
          ? 'reference_only'
          : selectedIdSet.has(localId) ? 'editable' : item.access
      };
    })
  } : snapshot.context;
  return {
    ...snapshot,
    editableIds,
    targetTypes: [...targetTypes],
    editableOpaqueIds,
    selectedClasses: (snapshot.selectedClasses || []).filter((item) => editableIdSet.has(item.id)),
    context,
    scope: snapshot.scope ? { ...snapshot.scope, editableIds } : snapshot.scope
  };
}

function applyPlanTargetTypes(uiSnapshot, plan) {
  if (!uiSnapshot || !Array.isArray(plan?.targetTypes)) return uiSnapshot;
  const scopeSnapshot = applyTargetTypesToSnapshot(uiSnapshot.scopeSnapshot, plan.targetTypes);
  const expandedScopeSnapshot = applyTargetTypesToSnapshot(uiSnapshot.expandedScopeSnapshot, plan.targetTypes);
  return {
    ...uiSnapshot,
    selectedIds: scopeSnapshot?.editableIds || uiSnapshot.selectedIds,
    scopeContext: scopeSnapshot?.context || uiSnapshot.scopeContext,
    scopeSnapshot,
    expandedScopeSnapshot
  };
}

function createToolSelectedPlan(message, selection) {
  if (!selection || !['existing', 'design'].includes(selection.structureMode)) return null;
  const operations = Array.isArray(selection.changeOperations) ? selection.changeOperations : [];
  if (!operations.length) return null;
  const questions = Array.isArray(selection.questions) ? selection.questions : [];
  const unsupportedParts = Array.isArray(selection.unsupportedParts) ? selection.unsupportedParts : [];
  const moving = operations.some((operation) => ['move_target_class', 'move_middle_class', 'move_top_class'].includes(operation));
  return {
    turnDisposition: 'start_work',
    status: questions.length ? 'needs_clarification' : unsupportedParts.length ? 'partially_supported' : 'ready',
    taskType: 'change',
    structureMode: selection.structureMode,
    reorganizationStyle: selection.structureMode === 'design' ? 'rebuild_subclasses' : 'targeted_adjustment',
    targetTypes: selection.targetTypes,
    summary: '選択範囲の変更案を作成する',
    reply: '依頼内容を確認し、変更案を作成します。',
    executionBrief: {
      objective: String(message || '').trim().slice(0, 1000) || '選択範囲のクラスを整理する',
      successCriteria: ['アプリケーションが許可した範囲と操作だけを提案する'],
      expectedResult: '確認画面で確認できる変更案'
    },
    steps: [],
    dataNeeds: {
      hierarchyIndex: true,
      selectedClassDetails: true,
      parentContext: moving || selection.structureMode === 'design' ? 'ancestor_chain' : 'none',
      instanceContext: 'none'
    },
    scopeNeeds: { referenceBeyondSelection: false, changeBeyondSelection: false },
    changeOperations: operations,
    questions,
    unsupportedParts
  };
}

function isMoveOnlyRequest(message) {
  const text = String(message || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  const requestsMove = /(?:移動先|移動案|移動して|移して|移す|振り分け)/u.test(text);
  const requestsStructureChange = /(?:再編|組み換え|作り直|追加|新設|分割|作成|構造.{0,8}(?:見直|変更|作成))/u.test(text);
  return requestsMove && !requestsStructureChange;
}

function explicitlyAllowsClassAddition(message) {
  const text = String(message || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  if (/(?:追加|新設|作成)(?:は|を|も)?(?:しない|しなくて|不要|いらない|なし|含めない|含めず|許可しない)/u.test(text)) return false;
  return /(?:必要なら|必要に応じて).{0,16}(?:中間|上位)?クラス.{0,8}(?:追加|新設|作成)/u.test(text)
    || /(?:(?:中間|上位)?クラス)?(?:追加|新設|作成).{0,16}(?:許可|してもいい|してよい|構わない|可能|認め)/u.test(text)
    || /(?:追加|新設|作成)(?:を|も)?許可/u.test(text);
}

function explicitlyRequestsOperation(message, operation) {
  const text = String(message || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  const patterns = operation.startsWith('delete_')
    ? { positive: /(?:削除|消去|消す|取り除く|廃止|なくす)/u, negative: /(?:削除|消去|消す|取り除く|廃止|なくす)(?:は|を|など)?(?:しない|しなくて|ではなく|不要|いらない|なし|抜き|含めない|含めず)/u }
    : operation.startsWith('rename_')
      ? { positive: /(?:改名|名称変更|名前.{0,8}(?:変更|変える|変えて|にする))/u, negative: /(?:改名|名称変更|名前.{0,8}(?:変更|変える|変えて|にする))(?:は|を|など)?(?:しない|しなくて|ではなく|不要|いらない|なし|抜き|含めない|含めず)/u }
      : null;
  return Boolean(patterns && patterns.positive.test(text) && !patterns.negative.test(text));
}

function explicitlyDeclinesOperation(message, operation) {
  const text = String(message || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  const terms = operation.startsWith('delete_')
    ? /(?:削除|消去|消す|取り除く|廃止|なくす)/u
    : operation.startsWith('rename_')
      ? /(?:改名|名称変更|名前.{0,8}(?:変更|変える|変えて|にする))/u
      : null;
  return Boolean(terms && terms.test(text)
    && /(?:なし|抜き|しない|しなくて|ではなく|含めない|含めず|不要|いらない)/u.test(text));
}

function explicitlyRequestsRemainingOperation(message, operation) {
  if (operation.startsWith('delete_') || operation.startsWith('rename_')) {
    return explicitlyRequestsOperation(message, operation);
  }
  const text = String(message || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  if (operation.startsWith('move_')) {
    return /(?:移動|移す|移して|振り分け|分類先|所属先)/u.test(text)
      && !/(?:移動|移す|移して|振り分け)(?:は|を|など)?(?:しない|せず|なし|不要)/u.test(text);
  }
  if (operation.startsWith('add_')) return /(?:追加|新設|新しく.{0,8}(?:作る|作成))/u.test(text);
  if (operation === 'promote_middle_class') return /(?:上位化|格上げ|上位クラスに)/u.test(text);
  return false;
}

function explicitMutationQuestions(message, operations) {
  const needsExplicit = operations.filter((operation) =>
    (operation.startsWith('delete_') || operation.startsWith('rename_'))
    && !explicitlyRequestsOperation(message, operation));
  if (!needsExplicit.length) return [];
  const labels = [...new Set(needsExplicit.map((operation) => operation.startsWith('delete_') ? '削除' : '改名'))];
  return [{
    id: 'explicit-mutation-approval',
    text: `${labels.join('・')}を含む変更は、依頼文で明示してください。含める場合は「${labels.join('・')}を含めて進める」、含めない場合は「${labels.join('・')}なしで進める」と回答してください。`,
    options: [
      { id: 'include-explicit-mutation', label: `${labels.join('・')}を含めて進める` },
      { id: 'exclude-explicit-mutation', label: `${labels.join('・')}なしで進める` }
    ]
  }];
}

export function createHandleTurn({
  planTurn,
  getConversationState,
  discussionResponder,
  pendingAnswerHandler,
  workCoordinator,
  featureFlags = DEFAULT_CHAT_FEATURE_FLAGS,
  toolOrchestrator = null,
  authorizeRequestedOperations = async () => [],
  retrieveContextForPlan = async ({ uiSnapshot }) => uiSnapshot,
  expandReorganizationScope = async ({ uiSnapshot }) => uiSnapshot,
  createWorkContext = async ({ conversationState }) => ({ conversationId: conversationState.id })
}) {
  if (typeof planTurn !== 'function' || typeof getConversationState !== 'function') {
    throw new TypeError('計画作成と会話状態取得の依存が必要です。');
  }

  return async function handleTurn({ conversationId, message, signal, uiSnapshot = null, onProgress = null, skipToolOrchestration = false, toolSelectedPlan = null }) {
    if (typeof conversationId !== 'string' || !conversationId.trim()) throw new TypeError('会話IDが必要です。');
    if (typeof message !== 'string' || !message.trim()) throw new TypeError('送信文が必要です。');

    const conversationState = await getConversationState({ conversationId });
    const revisingPendingStructure = conversationState.activeWork?.status === 'awaiting_user'
      && conversationState.pendingInteraction?.id === 'reorganization-structure-approval';
    if (!revisingPendingStructure && !skipToolOrchestration && featureFlags.toolOrchestration && toolOrchestrator) {
      try {
        const routed = await invoke(toolOrchestrator, 'handleTurn', {
          conversationId, message, signal, uiSnapshot, conversationState, onProgress,
          prepareClassChanges: ({ purpose, plan: selectedPlan } = {}) => handleTurn({
            conversationId, message, signal, uiSnapshot, onProgress,
            toolSelectedPlan: selectedPlan || null,
            skipToolOrchestration: true
          })
        });
        if (routed?.route === 'handled') {
          return routed.result && typeof routed.result === 'object'
            ? { ...routed.result, toolSummary: routed.toolSummary }
            : { status: 'tool_failed', toolSummary: routed.toolSummary };
        }
        if (routed?.route !== 'legacy') return routed;
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        // Keep the old planner and workflow as the fail-safe route.
      }
    }

    const selectedPlan = !conversationState.activeWork && !conversationState.pendingInteraction
      ? createToolSelectedPlan(message, toolSelectedPlan)
      : null;
    const receivedPlan = selectedPlan || await planTurn({ conversationState, message: message.trim(), signal, uiSnapshot });
    const pendingQuestion = String(conversationState.pendingInteraction?.question || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
    const normalizedMessage = message.normalize('NFKC').replace(/\s+/gu, ' ').trim();
    const quotesPendingQuestion = pendingQuestion.length > 0 && normalizedMessage.includes(pendingQuestion);
    const answeredPendingQuestion = ['awaiting_user', 'proposal_review'].includes(conversationState.activeWork?.status)
      && conversationState.pendingInteraction
      && receivedPlan?.turnDisposition !== 'answer_pending'
      && (revisingPendingStructure || quotesPendingQuestion || (receivedPlan?.turnDisposition === 'respond'
        && Array.isArray(receivedPlan.changeOperations) && receivedPlan.changeOperations.length > 0));
    const routedPlan = answeredPendingQuestion
      ? {
        ...receivedPlan,
        turnDisposition: 'answer_pending',
        status: 'ready',
        taskType: 'change',
        changeOperations: [],
        questions: [],
        unsupportedParts: []
      }
      : receivedPlan;
    const mixedChangeRequest = routedPlan?.status === 'ready'
      && routedPlan.taskType === 'mixed'
      && routedPlan.turnDisposition === 'respond'
      && routedPlan.changeOperations?.length > 0;
    let mixedRoutedPlan = mixedChangeRequest ? {
      ...routedPlan,
      turnDisposition: conversationState.activeWorkId ? 'continue_work' : 'start_work',
      reply: routedPlan.reply || 'ご依頼を確認し、回答と変更案を用意します。'
    } : routedPlan;
    const selectedMoveOperationByType = { top: 'move_top_class', middle: 'move_middle_class', class: 'move_target_class' };
    const moveOperations = new Set(Object.values(selectedMoveOperationByType));
    const moveOnlyRequest = isMoveOnlyRequest(message);
    const requestedMoveOperations = mixedRoutedPlan?.changeOperations?.filter((operation) => moveOperations.has(operation)) || [];
    const requestsStructurePlan = mixedRoutedPlan?.structureMode === 'design'
      || mixedRoutedPlan?.reorganizationStyle === 'rebuild_subclasses'
      || mixedRoutedPlan?.changeOperations?.includes('add_top_class')
      || mixedRoutedPlan?.changeOperations?.includes('add_middle_class');
    if (moveOnlyRequest
      && mixedRoutedPlan?.status === 'ready'
      && mixedRoutedPlan.turnDisposition === 'start_work'
      && requestedMoveOperations.length > 0) {
      if (requestsStructurePlan && !explicitlyAllowsClassAddition(message)) {
        mixedRoutedPlan = {
          ...mixedRoutedPlan,
          status: 'needs_clarification',
          taskType: 'change',
          structureMode: 'existing',
          reorganizationStyle: 'targeted_adjustment',
          changeOperations: requestedMoveOperations,
          questions: [{
            id: 'move-structure-addition-approval',
            text: '既存クラスへの移動先だけでは整理できない場合、必要な上位クラスや中間クラスを追加する変更案を作成してよいですか？',
            options: [
              { id: 'allow-class-addition', label: '必要なら上位・中間クラスの追加を許可する' },
              { id: 'existing-classes-only', label: '既存クラスだけで進める' }
            ]
          }]
        };
      } else if (!requestsStructurePlan) {
        mixedRoutedPlan = {
          ...mixedRoutedPlan,
          taskType: 'change',
          structureMode: 'existing',
          reorganizationStyle: 'targeted_adjustment',
          changeOperations: requestedMoveOperations
        };
      }
    }
    const hasValidTargetTypes = Array.isArray(mixedRoutedPlan?.targetTypes)
      && mixedRoutedPlan.targetTypes.length > 0
      && mixedRoutedPlan.targetTypes.length <= 3
      && mixedRoutedPlan.targetTypes.every((type) => ['top', 'middle', 'class'].includes(type))
      && new Set(mixedRoutedPlan.targetTypes).size === mixedRoutedPlan.targetTypes.length;
    const isMoveWork = ['start_work', 'continue_work'].includes(mixedRoutedPlan?.turnDisposition)
      && (mixedRoutedPlan.changeOperations?.some((operation) => moveOperations.has(operation))
        || (mixedRoutedPlan.turnDisposition === 'continue_work'
          && conversationState.activeWork?.requestedOperations?.some((operation) => moveOperations.has(operation))));
    const targetTypesPlan = hasValidTargetTypes && isMoveWork
      ? mixedRoutedPlan
      : null;
    if (targetTypesPlan) {
      const hierarchyRank = { top: 0, middle: 1, class: 2 };
      const selectedTypes = new Set((uiSnapshot?.scopeSnapshot?.selectedClasses || []).map((item) => item.type));
      const targetTypes = targetTypesPlan.targetTypes;
      const hasSelectedAncestorForTarget = [...selectedTypes].some((selectedType) =>
        Number.isInteger(hierarchyRank[selectedType])
        && targetTypes.some((targetType) => hierarchyRank[targetType] > hierarchyRank[selectedType])
      );
      const shouldExpandSelectedHierarchy = (targetTypesPlan.structureMode === 'design'
        && targetTypesPlan.reorganizationStyle === 'rebuild_subclasses')
        || hasSelectedAncestorForTarget;
      if (shouldExpandSelectedHierarchy && uiSnapshot?.scopeSnapshot?.selectedIds?.length) {
        const expandedSnapshot = await expandReorganizationScope({
          uiSnapshot, targetTypes, plan: targetTypesPlan, message
        });
        if (expandedSnapshot?.scopeSnapshot?.editableIds?.length) uiSnapshot = expandedSnapshot;
      }
      const originalEditableCount = uiSnapshot?.scopeSnapshot?.editableIds?.length || 0;
      uiSnapshot = applyPlanTargetTypes(uiSnapshot, targetTypesPlan);
      if (originalEditableCount && !uiSnapshot?.scopeSnapshot?.editableIds?.length) {
        const names = targetTypesPlan.targetTypes.map((type) => ({ top: '上位', middle: '中間', class: '末端' }[type]));
        return {
          status: 'needs_clarification',
          questions: [`選択範囲に${names.join('・')}クラスがありません。移動対象にする階層のクラスを選択してください。`],
          plan: targetTypesPlan
        };
      }
    }
    const selectedEditableClasses = (uiSnapshot?.scopeSnapshot?.context?.classes || [])
      .filter((item) => item.access === 'editable');
    const selectedMoveOperations = [...new Set(selectedEditableClasses
      .map((item) => selectedMoveOperationByType[item.type])
      .filter(Boolean))];
    const selectedHierarchyLevels = [...new Set(selectedEditableClasses.map((item) => ({
      top: '上位', middle: '中間', class: '末端'
    }[item.type])).filter(Boolean))];
    const selectedHierarchyMoveRequest = !conversationState.activeWork
      && mixedRoutedPlan?.turnDisposition === 'start_work'
      && selectedEditableClasses.length > 0
      && selectedMoveOperations.length > 0
      && selectedEditableClasses.every((item) => selectedMoveOperationByType[item.type])
      && mixedRoutedPlan.changeOperations?.length > 0
      && mixedRoutedPlan.changeOperations.every((operation) => moveOperations.has(operation))
      && mixedRoutedPlan.structureMode !== 'design'
      && mixedRoutedPlan.reorganizationStyle !== 'rebuild_subclasses'
      && mixedRoutedPlan.changeOperations?.some((operation) => moveOperations.has(operation));
    const selectionAwarePlan = selectedHierarchyMoveRequest ? {
      ...mixedRoutedPlan,
      turnDisposition: 'start_work',
      status: 'ready',
      taskType: 'change',
      structureMode: 'existing',
      reorganizationStyle: 'targeted_adjustment',
      summary: '選択したクラスの移動案を作成する。',
      reply: `選択中の${selectedHierarchyLevels.join('・')}クラス${selectedEditableClasses.length}件を確認し、既存の階層への移動案を作成します。`,
      executionBrief: {
        ...routedPlan.executionBrief,
        objective: '選択した上位・中間・末端クラスを既存の階層内で移動する案を作成する。',
        successCriteria: ['選択したクラスを対象にする', '既存の階層を移動先として提案する'],
        expectedResult: '選択したクラスの移動先を示す変更案'
      },
      changeOperations: selectedMoveOperations,
      questions: [],
      unsupportedParts: [],
      dataNeeds: {
        ...routedPlan.dataNeeds,
        hierarchyIndex: true,
        selectedClassDetails: true,
        parentContext: 'ancestor_chain',
        instanceContext: 'none'
      },
      scopeNeeds: { ...routedPlan.scopeNeeds, changeBeyondSelection: false }
    } : mixedRoutedPlan;
    const moveOperationList = [...moveOperations];
    const ordinaryMoveRequest = selectionAwarePlan?.reorganizationStyle !== 'rebuild_subclasses'
      && selectionAwarePlan?.structureMode !== 'design'
      && selectionAwarePlan?.changeOperations?.length > 0
      && selectionAwarePlan.changeOperations.every((operation) => moveOperationList.includes(operation));
    const structureAwarePlan = selectionAwarePlan?.reorganizationStyle === 'rebuild_subclasses'
      && ['start_work', 'continue_work'].includes(selectionAwarePlan?.turnDisposition)
      ? { ...selectionAwarePlan, structureMode: 'design' }
      : ordinaryMoveRequest && ['start_work', 'continue_work'].includes(selectionAwarePlan?.turnDisposition)
        ? {
          ...selectionAwarePlan,
          structureMode: 'existing',
          reorganizationStyle: 'targeted_adjustment',
          changeOperations: (selectionAwarePlan.changeOperations || []).filter((operation) => moveOperationList.includes(operation))
        }
        : ['start_work', 'continue_work'].includes(selectionAwarePlan?.turnDisposition)
          ? { ...selectionAwarePlan, structureMode: selectionAwarePlan.structureMode === 'design' ? 'design' : 'existing' }
          : selectionAwarePlan;
    // Keep the planner's requested operations intact. Reorganization mode changes
    // how proposals are composed; it does not grant permission for extra operations.
    const structuralMoveRequest = structureAwarePlan?.turnDisposition === 'start_work'
      && structureAwarePlan.changeOperations?.some((operation) => ['move_target_class', 'move_middle_class', 'move_top_class'].includes(operation));
    const plannedWork = structureAwarePlan;
    let plan = structuralMoveRequest && plannedWork?.dataNeeds?.instanceContext === 'instance_content'
      ? { ...plannedWork, dataNeeds: { ...plannedWork.dataNeeds, instanceContext: 'none' } }
      : plannedWork;
    if (plan.status === 'ready' && plan.turnDisposition === 'start_work') {
      const declined = (plan.changeOperations || []).filter((operation) => explicitlyDeclinesOperation(message, operation));
      if (declined.length) {
        const remaining = plan.changeOperations.filter((operation) => !declined.includes(operation));
        const explicitlyRequestedRemaining = remaining.filter((operation) => explicitlyRequestsRemainingOperation(message, operation));
        if (remaining.length && !explicitlyRequestedRemaining.length) {
          return {
            status: 'needs_clarification',
            questions: [{
              id: 'remaining-operation-confirmation',
              text: '改名・削除を除いた後に進める操作を、依頼文で明示してください。依存する操作を含めて再計画します。',
              options: []
            }],
            plan
          };
        }
        if (!explicitlyRequestedRemaining.length) {
          return { status: 'responded', message: '改名・削除を含めない指定のため、変更案は作成しませんでした。必要な操作を明示して依頼してください。', plan };
        }
        plan = { ...plan, changeOperations: explicitlyRequestedRemaining };
      }
      const mutationQuestions = explicitMutationQuestions(message, plan.changeOperations || []);
      if (mutationQuestions.length) return { status: 'needs_clarification', questions: mutationQuestions, plan };
    }
    const validation = validateTurnPlan(plan, conversationState);
    if (!validation.valid) return { status: 'invalid_turn_plan', errors: validation.errors };
    console.info('[AIチャット] 依頼判定', {
      turnDisposition: plan.turnDisposition,
      taskType: plan.taskType,
      structureMode: plan.structureMode,
      reorganizationStyle: plan.reorganizationStyle,
      requestedOperations: plan.changeOperations,
      selectedTargetCount: uiSnapshot?.scopeSnapshot?.editableIds?.length || 0
    });

    if (plan.status === 'ready' && ['start_work', 'continue_work'].includes(plan.turnDisposition)
      && plan.reply.trim() && typeof onProgress === 'function') {
      await onProgress({ type: 'work_acknowledgement', text: plan.reply.trim(), plan });
    }

    if (plan.dataNeeds.hierarchyIndex || plan.dataNeeds.selectedClassDetails
      || plan.dataNeeds.parentContext !== 'none' || plan.scopeNeeds.referenceBeyondSelection) {
      if (typeof onProgress === 'function') await onProgress({ type: 'hierarchy_retrieval', plan });
      uiSnapshot = await retrieveContextForPlan({ plan, uiSnapshot, message, conversationState });
      if (uiSnapshot?.retrievalVerification?.status === 'stale') {
        return { status: 'stale', message: '情報取得中にクラス階層が変わったため、最新状態で依頼し直してください。', plan };
      }
      if (typeof onProgress === 'function') await onProgress({ type: 'hierarchy_ready', plan, uiSnapshot });
    }

    if (plan.status === 'ready' && plan.turnDisposition === 'respond'
      && (plan.dataNeeds.hierarchyIndex || plan.dataNeeds.selectedClassDetails
        || plan.dataNeeds.parentContext !== 'none' || plan.dataNeeds.instanceContext !== 'none')
      && typeof onProgress === 'function') {
      await onProgress({ type: 'answer_generation', plan });
    }

    if (plan.status === 'unsupported') {
      return { status: 'unsupported', unsupportedParts: plan.unsupportedParts, plan };
    }
    const unsupportedNotice = plan.status === 'partially_supported'
      ? formatUnsupportedParts(plan.unsupportedParts)
      : '';
    if (plan.status === 'needs_clarification') {
      if (plan.turnDisposition === 'start_work' && plan.changeOperations.length > 0) {
        const requestedOperations = [...new Set(plan.changeOperations)];
        const effectiveOperations = await authorizeRequestedOperations({ conversationState, plan, requestedOperations, uiSnapshot });
        if (!Array.isArray(effectiveOperations)) throw new TypeError('操作許可判定は操作配列を返す必要があります。');
        const uniqueEffectiveOperations = [...new Set(effectiveOperations)];
        if (uniqueEffectiveOperations.some((operation) => !requestedOperations.includes(operation))) {
          throw new Error('許可判定が依頼されていない操作を追加しました。');
        }
        if (!uniqueEffectiveOperations.length) return { status: 'scope_blocked', requestedOperations, blockedOperations: requestedOperations, plan };
        const executablePlan = Object.freeze({
          ...plan,
          requestedOperations: Object.freeze(requestedOperations),
          effectiveOperations: Object.freeze(uniqueEffectiveOperations),
          blockedOperations: Object.freeze(requestedOperations.filter((operation) => !uniqueEffectiveOperations.includes(operation)))
        });
        const workContext = await createWorkContext({ conversationState, plan: executablePlan, uiSnapshot });
        const question = plan.questions[0];
        const pendingInteraction = {
          id: question.id,
          question: question.text,
          options: (question.options || []).map((option) => option.label)
        };
        const work = await invoke(workCoordinator, 'awaitUser', {
          conversationId,
          plan: executablePlan,
          workContext,
          pendingInteraction,
          requestedOperations,
          effectiveOperations: uniqueEffectiveOperations
        });
        return { status: 'awaiting_user', pendingInteraction, workId: work.id, plan };
      }
      return { status: 'needs_clarification', questions: plan.questions, plan };
    }

    if (plan.turnDisposition === 'respond') {
      const needsData = plan.dataNeeds.hierarchyIndex || plan.dataNeeds.selectedClassDetails
        || plan.dataNeeds.parentContext !== 'none' || plan.dataNeeds.instanceContext !== 'none';
      if (!needsData && plan.reply.trim()) return {
        status: 'responded', message: [plan.reply, unsupportedNotice].filter(Boolean).join('\n\n'), plan
      };
      const answer = await invoke(discussionResponder, 'respond', {
        conversationState, message, plan, signal,
        scopeSnapshot: uiSnapshot?.scopeSnapshot || null,
        expandedScopeSnapshot: uiSnapshot?.expandedScopeSnapshot || null
      });
      return unsupportedNotice && answer?.status === 'responded'
        ? { ...answer, message: [answer.message, unsupportedNotice].filter(Boolean).join('\n\n') }
        : answer;
    }
    if (plan.turnDisposition === 'answer_pending') {
      return invoke(pendingAnswerHandler, 'answer', {
        conversationState,
        pendingInteraction: conversationState.pendingInteraction,
        message,
        plan,
        uiSnapshot,
        signal,
        onProgress
      });
    }

    let conversationReply = unsupportedNotice;
    if (plan.taskType === 'mixed') {
      if (typeof onProgress === 'function') await onProgress({ type: 'answer_generation', plan });
      const answerResult = await invoke(discussionResponder, 'respond', {
        conversationState,
        message,
        plan,
        signal,
        scopeSnapshot: uiSnapshot?.scopeSnapshot || null,
        expandedScopeSnapshot: uiSnapshot?.expandedScopeSnapshot || null
      });
      if (answerResult?.status !== 'responded') return answerResult;
      conversationReply = [conversationReply, answerResult.message].filter(Boolean).join('\n\n');
    }

    const requestedOperations = [...new Set(plan.changeOperations.length
      ? plan.changeOperations
      : plan.turnDisposition === 'continue_work' ? conversationState.activeWork?.requestedOperations || [] : [])];
    const effectiveOperations = await authorizeRequestedOperations({
      conversationState,
      plan,
      requestedOperations,
      uiSnapshot
    });
    if (!Array.isArray(effectiveOperations)) throw new TypeError('操作許可判定は操作配列を返す必要があります。');
    const uniqueEffectiveOperations = [...new Set(effectiveOperations)];
    if (uniqueEffectiveOperations.some((operation) => !requestedOperations.includes(operation))) {
      throw new Error('許可判定が依頼されていない操作を追加しました。');
    }
    const blockedOperations = requestedOperations.filter((operation) => !uniqueEffectiveOperations.includes(operation));
    if (requestedOperations.length && uniqueEffectiveOperations.length === 0) {
      return { status: 'scope_blocked', requestedOperations, blockedOperations, plan, conversationReply };
    }
    const executablePlan = Object.freeze({
      ...plan,
      requestedOperations: Object.freeze(requestedOperations),
      effectiveOperations: Object.freeze(uniqueEffectiveOperations),
      blockedOperations: Object.freeze(blockedOperations)
    });
    const workContext = await createWorkContext({ conversationState, plan: executablePlan, uiSnapshot });

    if (typeof onProgress === 'function') {
      await onProgress({ type: 'interim_report', plan: executablePlan, uiSnapshot, workContext });
    }
    if (typeof onProgress === 'function') await onProgress({ type: 'proposal_generation', plan: executablePlan });

    if (plan.turnDisposition === 'continue_work') {
      const result = await invoke(workCoordinator, 'continueWork', {
        conversationId,
        workId: conversationState.activeWorkId,
        message,
        plan: executablePlan,
        workContext,
        signal,
        onProgress
      });
      return conversationReply ? { ...result, conversationReply } : result;
    }
    const result = await invoke(workCoordinator, 'startWork', {
      conversationId,
      message,
      plan: executablePlan,
      workContext,
      signal,
      onProgress
    });
    return conversationReply ? { ...result, conversationReply } : result;
  };
}
