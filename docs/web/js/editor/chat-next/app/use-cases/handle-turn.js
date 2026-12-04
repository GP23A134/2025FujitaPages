import { validateTurnPlan } from '../../conversation/turn-plan.js';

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

export function createHandleTurn({
  planTurn,
  getConversationState,
  discussionResponder,
  pendingAnswerHandler,
  workCoordinator,
  authorizeRequestedOperations = async () => [],
  retrieveContextForPlan = async ({ uiSnapshot }) => uiSnapshot,
  createWorkContext = async ({ conversationState }) => ({ conversationId: conversationState.id })
}) {
  if (typeof planTurn !== 'function' || typeof getConversationState !== 'function') {
    throw new TypeError('計画作成と会話状態取得の依存が必要です。');
  }

  return async function handleTurn({ conversationId, message, signal, uiSnapshot = null, onProgress = null }) {
    if (typeof conversationId !== 'string' || !conversationId.trim()) throw new TypeError('会話IDが必要です。');
    if (typeof message !== 'string' || !message.trim()) throw new TypeError('送信文が必要です。');

    const conversationState = await getConversationState({ conversationId });
    const receivedPlan = await planTurn({ conversationState, message: message.trim(), signal, uiSnapshot });
    const pendingQuestion = String(conversationState.pendingInteraction?.question || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
    const normalizedMessage = message.normalize('NFKC').replace(/\s+/gu, ' ').trim();
    const quotesPendingQuestion = pendingQuestion.length > 0 && normalizedMessage.includes(pendingQuestion);
    const answeredPendingQuestion = conversationState.activeWork?.status === 'awaiting_user'
      && conversationState.pendingInteraction
      && receivedPlan?.turnDisposition !== 'answer_pending'
      && (quotesPendingQuestion || (receivedPlan?.turnDisposition === 'respond'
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
    const mixedRoutedPlan = mixedChangeRequest ? {
      ...routedPlan,
      turnDisposition: conversationState.activeWorkId ? 'continue_work' : 'start_work',
      reply: routedPlan.reply || 'ご依頼を確認し、回答と変更案を用意します。'
    } : routedPlan;
    const deniesReorganization = /(?:再編|再設計|組み直し?)(?:は|を|や|も)?(?:しない|行わない|不要|なし(?:で|に)?|せず(?:に)?|伴わない)/u.test(message);
    const deniesMovement = /(?:移動|移し替え?)(?:は|を|や|も)?(?:しない|行わない|不要|なし(?:で|に)?|せず(?:に)?|含めない)/u.test(message);
    const initialSelectedEditableClasses = (uiSnapshot?.scopeSnapshot?.context?.classes || [])
      .filter((item) => item.access === 'editable');
    const selectedMoveOperationByType = { top: 'move_top_class', middle: 'move_middle_class', class: 'move_target_class' };
    const moveOperations = new Set(Object.values(selectedMoveOperationByType));
    const selectedHierarchyMoveIntent = !conversationState.activeWork
      && initialSelectedEditableClasses.length > 0
      && initialSelectedEditableClasses.every((item) => selectedMoveOperationByType[item.type])
      && /選択/u.test(message)
      && !deniesMovement
      && !deniesReorganization
      && !/再編|再設計|組み直/u.test(message)
      && /移動|移し|移す|移せ/u.test(message);
    const hasValidTargetTypes = Array.isArray(mixedRoutedPlan?.targetTypes)
      && mixedRoutedPlan.targetTypes.length > 0
      && mixedRoutedPlan.targetTypes.length <= 3
      && mixedRoutedPlan.targetTypes.every((type) => ['top', 'middle', 'class'].includes(type))
      && new Set(mixedRoutedPlan.targetTypes).size === mixedRoutedPlan.targetTypes.length;
    const isMoveWork = ['start_work', 'continue_work'].includes(mixedRoutedPlan?.turnDisposition)
      && (mixedRoutedPlan.changeOperations?.some((operation) => moveOperations.has(operation))
        || (mixedRoutedPlan.turnDisposition === 'continue_work'
          && conversationState.activeWork?.requestedOperations?.some((operation) => moveOperations.has(operation))));
    const targetTypesPlan = hasValidTargetTypes && (isMoveWork || selectedHierarchyMoveIntent)
      ? mixedRoutedPlan
      : null;
    if (targetTypesPlan) {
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
      && selectedEditableClasses.length > 0
      && selectedMoveOperations.length > 0
      && selectedEditableClasses.every((item) => selectedMoveOperationByType[item.type])
      && /選択/u.test(message)
      && !deniesMovement
      && !deniesReorganization
      && !/再編|再設計|組み直/u.test(message)
      && /移動|移し|移す|移せ/u.test(message);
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
    const asksForReorganization = !deniesReorganization && (selectionAwarePlan?.reorganizationStyle === 'rebuild_subclasses'
      || /再編|再設計|組み直/u.test(message));
    const moveOperationList = [...moveOperations];
    const ordinaryMoveRequest = !asksForReorganization && !deniesMovement
      && selectionAwarePlan?.changeOperations?.length > 0
      && selectionAwarePlan.changeOperations.every((operation) => moveOperationList.includes(operation));
    const structureAwarePlan = deniesReorganization && ['start_work', 'continue_work'].includes(selectionAwarePlan?.turnDisposition)
      ? { ...selectionAwarePlan, structureMode: 'existing', reorganizationStyle: 'not_applicable' }
      : asksForReorganization && ['start_work', 'continue_work'].includes(selectionAwarePlan?.turnDisposition)
      ? { ...selectionAwarePlan, structureMode: 'design', reorganizationStyle: 'rebuild_subclasses' }
      : deniesMovement && ['start_work', 'continue_work'].includes(selectionAwarePlan?.turnDisposition)
        ? {
          ...selectionAwarePlan,
          structureMode: 'existing',
          changeOperations: (selectionAwarePlan.changeOperations || []).filter((operation) => !moveOperationList.includes(operation))
        }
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
    // A broad subclass-reorganization request authorizes drafting common structural
    // options for preview. It does not authorize applying them; the editor scope,
    // proposal validator, and explicit preview approval still gate every change.
    const reorganizationOperations = ['move_target_class', 'move_middle_class', 'move_top_class', 'add_middle_class', 'rename_target_class', 'rename_middle_class'];
    const structuralMoveRequest = structureAwarePlan?.turnDisposition === 'start_work'
      && structureAwarePlan.changeOperations?.some((operation) => ['move_target_class', 'move_middle_class', 'move_top_class'].includes(operation));
    const plannedWork = structureAwarePlan?.turnDisposition === 'start_work'
      && Array.isArray(structureAwarePlan.changeOperations)
      && structureAwarePlan.structureMode === 'design'
      ? { ...structureAwarePlan, changeOperations: [...new Set([...structureAwarePlan.changeOperations, ...reorganizationOperations])] }
      : structureAwarePlan;
    const plan = structuralMoveRequest && plannedWork?.dataNeeds?.instanceContext === 'instance_content'
      ? { ...plannedWork, dataNeeds: { ...plannedWork.dataNeeds, instanceContext: 'none' } }
      : plannedWork;
    const validation = validateTurnPlan(plan, conversationState);
    if (!validation.valid) return { status: 'invalid_turn_plan', errors: validation.errors };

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
      if (!needsData && plan.reply.trim()) return { status: 'responded', message: plan.reply, plan };
      return invoke(discussionResponder, 'respond', {
        conversationState, message, plan, signal,
        scopeSnapshot: uiSnapshot?.scopeSnapshot || null,
        expandedScopeSnapshot: uiSnapshot?.expandedScopeSnapshot || null
      });
    }
    if (plan.turnDisposition === 'answer_pending') {
      return invoke(pendingAnswerHandler, 'answer', {
        conversationState,
        pendingInteraction: conversationState.pendingInteraction,
        message,
        plan,
        signal,
        onProgress
      });
    }

    let conversationReply = '';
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
      conversationReply = answerResult.message;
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
