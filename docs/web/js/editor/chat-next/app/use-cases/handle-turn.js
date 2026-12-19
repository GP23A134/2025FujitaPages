import { validateTurnPlan } from '../../conversation/turn-plan.js?v=20261215-conversation-memo-v2';
import { formatUnsupportedParts } from '../../conversation/unsupported-part-text.js?v=20261207-unsupported-parts-v1';
import { DEFAULT_CHAT_FEATURE_FLAGS } from '../feature-flags.js?v=20261207-tool-rollout-stages-v1';
import { normalizeMoveRequestPlan, normalizeReorganizationTargetPlan } from './move-request-policy.js?v=20261221-instance-structure-only-v1';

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
    conversationMemo: selection.conversationMemo || null,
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

function isInstanceUpperStructureRequest(message) {
  const text = String(message || '').normalize('NFKC');
  const topTerm = /(?:上位クラス|トップ)/u;
  const upperStructureIntent = topTerm.test(text)
    && (/(?:構造案|共通(?:する)?(?:分類|概念)|分類のまとまり)/u.test(text)
      || /(?:上位クラス|トップ).{0,24}(?:提案|案)|(?:提案|作成).{0,24}(?:上位クラス|トップ)/u.test(text));
  const explicitUpperProposal = /(?:上位クラス|トップ).{0,24}(?:提案(?:して|をして|してほしい)|案を(?:作って|出して|作成して)|構造案)/u.test(text)
    && !/(?:できますか|できるの|どう思う|なぜ|どうして|でしょうか|可能ですか)/u.test(text);
  return upperStructureIntent && (isExplicitChangeRequest(text) || explicitUpperProposal);
}

function createInstanceUpperStructurePlan(message, conversationState, uiSnapshot) {
  if (globalThis.window?.appMode !== 'instance' || !isInstanceUpperStructureRequest(message)) return null;
  const text = String(message || '').normalize('NFKC');
  const selectedClasses = uiSnapshot?.scopeSnapshot?.selectedClasses || [];
  if (!selectedClasses.length || !selectedClasses.every((item) => item.type === 'class')) return null;

  const existingMemo = conversationState?.conversationMemo || {};
  const strings = (value, limit) => Array.isArray(value)
    ? value.filter((item) => typeof item === 'string').slice(0, limit) : [];
  const previousDesign = existingMemo.structureDesign || {};
  const groupingRule = '選択中インスタンスのラベルからトップ（上位クラス）と、その下のクラス（末端クラス）までを提案する。各トップに少なくとも一つのクラスを置き、クラスが不要として省略しない。';
  const conversationMemo = {
    summary: typeof existingMemo.summary === 'string' ? existingMemo.summary : '選択中のインスタンスからトップとクラスの構造案を作成する。',
    confirmedPoints: strings(existingMemo.confirmedPoints, 12),
    preferences: strings(existingMemo.preferences, 8),
    labelRules: strings(existingMemo.labelRules, 8),
    tentativeSuggestions: strings(existingMemo.tentativeSuggestions, 8),
    openItems: strings(existingMemo.openItems, 8),
    structureDesign: {
      groupingRules: [...new Set([...strings(previousDesign.groupingRules, 11), groupingRule])],
      maxDepthBelowFixedRoot: Number.isSafeInteger(previousDesign.maxDepthBelowFixedRoot)
        && previousDesign.maxDepthBelowFixedRoot >= 1 && previousDesign.maxDepthBelowFixedRoot <= 12
        ? previousDesign.maxDepthBelowFixedRoot : null,
      otherConstraints: strings(previousDesign.otherConstraints, 8)
    }
  };
  const moveExplicitlyRequested = /(?:移動先|移動案|移動(?:して|する|させ)|所属(?:先|を|させ|する)|配置(?:先|して|する)|割り当て|振り分け|分類先)/u.test(text)
    && !/(?:移動(?:案|操作)?(?:は|を)?(?:含めず|含めない|作らない|不要|なし|除く|除いて)|移動しない|移動は不要|所属させない|配置しない)/u.test(text);
  const plan = createToolSelectedPlan(message, {
    structureMode: 'design', targetTypes: ['class'],
    changeOperations: [...(moveExplicitlyRequested ? ['move_target_class'] : []), 'add_top_class'],
    questions: [], unsupportedParts: [], conversationMemo
  });
  return {
    ...plan,
    summary: '選択中インスタンスのラベルをもとにトップとクラスの構造案を作成する。',
    reply: moveExplicitlyRequested
      ? '選択中のインスタンスラベルからトップとクラスを設計し、移動先とあわせてプレビューします。'
      : '選択中のインスタンスラベルから、AIが分類を判断してトップとクラスの構造案をプレビューします。',
    structureContextMode: /(?:既存|適合する既存).{0,16}(?:上位クラス|トップ).{0,16}(?:再利用|使う|使って)/u.test(text)
      ? 'use_existing_structure' : 'selected_targets_only'
  };
}

function inferStructureContextMode(message, conversationState) {
  const current = String(message || '').normalize('NFKC');
  if (/(?:現在|既存|今)の(?:中間クラス)?(?:構成|構造).{0,16}(?:参考|活か|維持|残す)/u.test(current)) {
    return 'use_existing_structure';
  }
  if (/(?:選択対象|対象クラス).{0,16}(?:だけ|から|を基に).{0,16}(?:新しい構造|分類)|(?:ゼロから|一から)新しい構造/u.test(current)) {
    return 'selected_targets_only';
  }
  const memo = conversationState?.conversationMemo || {};
  const confirmed = [
    ...(memo.confirmedPoints || []), ...(memo.preferences || []),
    ...(memo.structureDesign?.groupingRules || []), ...(memo.structureDesign?.otherConstraints || [])
  ].join(' ').normalize('NFKC');
  if (/(?:現在|既存|今)の(?:中間クラス)?(?:構成|構造).{0,16}(?:参考|活か|維持|残す)/u.test(confirmed)) {
    return 'use_existing_structure';
  }
  const recentUserMessages = (conversationState?.relevantMessages || [])
    .filter((item) => item?.role === 'user' && typeof item.text === 'string')
    .slice(-8).map((item) => item.text).join(' ').normalize('NFKC');
  return /(?:現在|既存|今)の(?:中間クラス)?(?:構成|構造).{0,16}(?:参考|活か|維持|残す)/u.test(recentUserMessages)
    ? 'use_existing_structure' : 'selected_targets_only';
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
    ? '(?:削除|消去|消す|取り除く|廃止|なくす)'
    : operation.startsWith('rename_')
      ? '(?:改名|名称変更|名前.{0,8}(?:変更|変える|変えて|にする))'
      : null;
  if (!terms) return false;
  const otherDestructiveTerm = operation.startsWith('delete_')
    ? '(?:改名|名称変更|名前.{0,8}(?:変更|変える|変えて|にする))'
    : '(?:削除|消去|消す|取り除く|廃止|なくす)';
  const negative = new RegExp(`${terms}(?:[・、/\\s]+${otherDestructiveTerm})?(?:は|を|など)?(?:なし|抜き|しない|しなくて|ではなく|含めない|含めず|不要|いらない|除く|除いた|除いて|除き)`, 'u');
  return negative.test(text);
}

function isExplicitChangeRequest(message) {
  const text = String(message || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  if (!text) return false;
  if (/(?:してもいい|してよい|していい[？?]|できますか|可能ですか|どうなる|どう思う|なぜ|どうして|でしょうか)/u.test(text)) return false;
  return /(?:移動先を提案|移動先.{0,16}(?:選びたい|選んで|決めたい|決めて)|移動案を|変更案を|作り直し|再編|整理|整えて|構造案|クラス.{0,12}(?:追加|新設|作成|改名|削除|分け)|(?:移動|移して|振り分け|追加|新設|作成|改名|削除|分割|見直し|修正|変更).{0,20}(?:する|して|してください|作って|出して|進め(?:て|る)|お願い|提案|実行))/u.test(text);
}

function isConsultationOnlyRequest(message) {
  const text = String(message || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  if (!text) return false;
  if (isExplicitChangeRequest(text)) return false;
  return /(?:相談|どうなる|どう思う|どうしたら|何が起きる|なぜ|どうして|教えて|知りたい|説明|評価|分析|傾向|どんな|どこがいい|可能ですか|できますか|できるの|できるか|でしょうか|かな\s*[？?]?$|[？?]$)/u.test(text);
}

function isExplicitCancellation(message) {
  const text = String(message || '').normalize('NFKC');
  return /^(?:(?:再編|作業|変更案|確認待ち|処理)(?:を)?)?(?:中止|キャンセル|取り消し|やめる)(?:する|して|してください)?[。.!！]*$/u.test(text.trim())
    || /^いいえ、?(?:中止|キャンセル)(?:する|して|してください)?[。.!！]*$/u.test(text.trim());
}

function isExplicitPendingAnswer(message, pendingInteraction) {
  const text = String(message || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  if (!pendingInteraction || isConsultationOnlyRequest(text) || isExplicitCancellation(text)) return false;
  if (pendingInteraction.id === 'move-structure-addition-approval') {
    return /(?:既存クラスだけ|追加しない|追加なし|許可しない|いいえ|不要|必要なら上位・中間クラスの追加を許可|追加を許可|追加も許可|新設を許可|許可する|追加してよい|はい)/u.test(text);
  }
  if (pendingInteraction.id === 'move-tool-retry') return /同じ作業を再試行/u.test(text);
  if (pendingInteraction.id === 'move-destination') return !isConsultationOnlyRequest(text);
  if (pendingInteraction.id === 'reorganization-structure-context-choice') {
    // Older saved work may still contain this now-optional question. Continue it
    // with the default unless the user explicitly provides a choice.
    return true;
  }
  if (pendingInteraction.id === 'reorganization-scope-mismatch') {
    return /現在の対象範囲で構造案を作り直す/u.test(text);
  }
  const question = String(pendingInteraction.question || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  return Boolean((question && text.includes(question))
    || /^(?:はい|いいえ|承認|拒否|続ける|続行|許可する|許可しない|既存クラスだけ)(?:[。.!！]?|\s|$)/u.test(text)
    || /(?:回答|選択肢|移動先は|移動先を|追加を許可)/u.test(text));
}

function convertAccidentalChangePlanToConsultation(plan) {
  return {
    ...plan,
    turnDisposition: 'respond',
    status: 'ready',
    taskType: 'read_only',
    structureMode: 'existing',
    reorganizationStyle: 'targeted_adjustment',
    reply: '選択範囲の情報を確認して回答します。',
    changeOperations: [],
    questions: [],
    unsupportedParts: [],
    dataNeeds: {
      ...(plan?.dataNeeds || {}),
      hierarchyIndex: true,
      selectedClassDetails: true,
      parentContext: 'ancestor_chain',
      instanceContext: 'none'
    },
    scopeNeeds: { referenceBeyondSelection: false, changeBeyondSelection: false }
  };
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
  updateConversationMemo = null,
  cancelWork = null,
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

    let conversationState = await getConversationState({ conversationId });
    const instanceStructureRequest = globalThis.window?.appMode === 'instance'
      && isInstanceUpperStructureRequest(message);
    const forcedInstanceUpperStructurePlan = createInstanceUpperStructurePlan(message, conversationState, uiSnapshot);
    if (instanceStructureRequest && !forcedInstanceUpperStructurePlan) return {
      status: 'responded',
      message: '選択中の対象をインスタンスとして確認できないため、トップと末端クラスの構造案を作成できません。インスタンスを選択してから、もう一度依頼してください。',
      ...(conversationState.activeWorkId ? { workId: conversationState.activeWorkId, pendingWorkPreserved: true } : {})
    };
    if (forcedInstanceUpperStructurePlan && conversationState.activeWork) {
      if (typeof cancelWork !== 'function') {
        return {
          status: 'work_not_resumable',
          workId: conversationState.activeWorkId,
          message: '進行中の案を選択中インスタンスから作り直す処理を開始できませんでした。現在の案は保持しています。'
        };
      }
      const cancelled = await invoke(cancelWork, 'cancel', {
        conversationId, workId: conversationState.activeWorkId, work: conversationState.activeWork
      });
      if (cancelled?.status !== 'cancelled') return {
        ...cancelled,
        message: cancelled?.message || '進行中の案を終了できなかったため、新しい構造案は開始していません。'
      };
      conversationState = {
        ...conversationState,
        activeWork: null,
        activeWorkId: null,
        pendingInteraction: null,
        relevantMessages: []
      };
    }
    const pendingInteraction = conversationState.pendingInteraction || null;
    const hasPendingWork = Boolean(conversationState.activeWork && pendingInteraction);
    const structureApprovalPending = hasPendingWork && pendingInteraction.id === 'reorganization-structure-approval';
    const scopeMismatchPending = hasPendingWork && pendingInteraction.id === 'reorganization-scope-mismatch';
    const consultationOnly = !hasPendingWork && !forcedInstanceUpperStructurePlan
      && !isExplicitChangeRequest(message) && isConsultationOnlyRequest(message);
    let pendingQuestion = hasPendingWork && isConsultationOnlyRequest(message) && !isExplicitCancellation(message);
    let pendingAnswer = hasPendingWork && !structureApprovalPending
      && isExplicitPendingAnswer(message, pendingInteraction);
    let plannedTurn = null;
    if (conversationState.activeWork && isExplicitCancellation(message)) {
      if (typeof cancelWork === 'function') {
        return invoke(cancelWork, 'cancel', {
          conversationId, workId: conversationState.activeWorkId, work: conversationState.activeWork
        });
      }
      return { status: 'responded', message: '中止処理を実行できませんでした。作業状態は保持されています。', workId: conversationState.activeWorkId };
    }
    if (structureApprovalPending && !isExplicitCancellation(message)) {
      const explicitStructureApproval = /(?:この構造案で続ける|この案で進める|構造案を承認|このまま進める|移動案を作成する|はい、?進める|進めてください)/u
        .test(String(message || '').normalize('NFKC'));
      const explicitStructureReplan = /(?:作り直し|作りなおし|再作成|再生成|構造案をやり直|案をやり直)/u
        .test(String(message || '').normalize('NFKC'));
      const directStructureLabelReplan = uiSnapshot?.directStructureLabelReplan === true
        && Array.isArray(uiSnapshot?.selectedStructureNodes)
        && (uiSnapshot.directStructureLabelAction === 'replan'
          || uiSnapshot.selectedStructureNodes.some((item) => item?.directLabelOverride === true));
      plannedTurn = directStructureLabelReplan || explicitStructureApproval || explicitStructureReplan ? {
        turnDisposition: 'answer_pending', status: 'ready', taskType: 'change',
        targetTypes: conversationState.activeWork?.targetTypes?.length
          ? conversationState.activeWork.targetTypes : ['class'],
        summary: directStructureLabelReplan
          ? '構造案カードで編集された内容を保留中の構造案へ反映する。'
          : explicitStructureReplan
            ? '保留中の構造案を現在の対象範囲と指示から作り直す。'
            : '利用者が承認した構造案を適用する。', reply: '',
        changeOperations: [], questions: [], unsupportedParts: [],
        dataNeeds: { hierarchyIndex: false, selectedClassDetails: false, parentContext: 'none', instanceContext: 'none' },
        scopeNeeds: { referenceBeyondSelection: false, changeBeyondSelection: false }
      } : await planTurn({ conversationState, message: message.trim(), signal, uiSnapshot });
      pendingAnswer = ['answer_pending', 'continue_work'].includes(plannedTurn?.turnDisposition);
      pendingQuestion = !directStructureLabelReplan && plannedTurn?.turnDisposition === 'respond';
      if (!pendingAnswer && !pendingQuestion) {
        return {
          status: conversationState.activeWork.status === 'proposal_review' ? 'proposal_review' : 'awaiting_user',
          message: pendingInteraction.question || '構造案への修正意見を送るか、承認または中止してください。',
          pendingInteraction, workId: conversationState.activeWorkId, pendingWorkPreserved: true
        };
      }
    }
    if (scopeMismatchPending && !isExplicitCancellation(message)) {
      if (!isExplicitPendingAnswer(message, pendingInteraction)) {
        return {
          status: 'awaiting_user',
          message: pendingInteraction.question || '対象範囲を確認してから再計画するか、中止してください。',
          pendingInteraction, workId: conversationState.activeWorkId, pendingWorkPreserved: true
        };
      }
      plannedTurn = {
        turnDisposition: 'answer_pending', status: 'ready', taskType: 'change',
        targetTypes: conversationState.activeWork?.targetTypes?.length
          ? conversationState.activeWork.targetTypes : ['class'],
        summary: '確認された現在の対象範囲で構造案を作り直す。', reply: '',
        changeOperations: [], questions: [], unsupportedParts: [],
        dataNeeds: { hierarchyIndex: false, selectedClassDetails: false, parentContext: 'none', instanceContext: 'none' },
        scopeNeeds: { referenceBeyondSelection: false, changeBeyondSelection: false }
      };
      pendingAnswer = true;
    }
    if (pendingQuestion) {
      const rawPlan = plannedTurn || await planTurn({ conversationState, message: message.trim(), signal, uiSnapshot });
      const plan = convertAccidentalChangePlanToConsultation(rawPlan);
      const needsData = plan.dataNeeds.hierarchyIndex || plan.dataNeeds.selectedClassDetails
        || plan.dataNeeds.parentContext !== 'none' || plan.dataNeeds.instanceContext !== 'none';
      const responseSnapshot = needsData
        ? await retrieveContextForPlan({ plan, uiSnapshot, message, conversationState })
        : uiSnapshot;
      const answer = await invoke(discussionResponder, 'respond', {
        conversationState, message, plan, signal,
        scopeSnapshot: responseSnapshot?.scopeSnapshot || null,
        expandedScopeSnapshot: responseSnapshot?.expandedScopeSnapshot || null
      });
      return { ...answer, pendingWorkPreserved: true, pendingInteraction, workId: conversationState.activeWorkId };
    }
    if (hasPendingWork && !pendingAnswer) {
      return {
        status: conversationState.activeWork.status === 'proposal_review' ? 'proposal_review' : 'awaiting_user',
        message: pendingInteraction.question || '保留中の確認に回答するか、中止してください。',
        pendingInteraction, workId: conversationState.activeWorkId, pendingWorkPreserved: true
      };
    }
    if (!hasPendingWork && !consultationOnly && !skipToolOrchestration
      && !forcedInstanceUpperStructurePlan
      && featureFlags.toolOrchestration && toolOrchestrator && isExplicitChangeRequest(message)) {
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
    const rawPlan = forcedInstanceUpperStructurePlan || selectedPlan || plannedTurn
      || await planTurn({ conversationState, message: message.trim(), signal, uiSnapshot });
    const receivedPlan = consultationOnly && ['start_work', 'continue_work'].includes(rawPlan?.turnDisposition)
      ? convertAccidentalChangePlanToConsultation(rawPlan)
      : rawPlan;
    const isPendingAnswerTurn = pendingAnswer && ['awaiting_user', 'proposal_review'].includes(conversationState.activeWork?.status)
      && conversationState.pendingInteraction;
    const routedPlan = isPendingAnswerTurn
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
    const movePolicyPlan = normalizeMoveRequestPlan(message, mixedRoutedPlan, conversationState.relevantMessages);
    mixedRoutedPlan = normalizeReorganizationTargetPlan(movePolicyPlan);
    mixedRoutedPlan = {
      ...mixedRoutedPlan,
      structureMode: mixedRoutedPlan?.reorganizationStyle === 'rebuild_subclasses' ? 'design' : 'existing'
    };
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
        if (expandedSnapshot?.scopeSnapshot) uiSnapshot = expandedSnapshot;
        if (targetTypesPlan.structureMode === 'design'
          && targetTypesPlan.reorganizationStyle === 'rebuild_subclasses'
          && !expandedSnapshot?.scopeSnapshot?.editableIds?.length) {
          return {
            status: 'needs_clarification',
            questions: ['選択範囲の配下に再編対象となる末端クラスがありません。対象クラスを確認してください。'],
            plan: targetTypesPlan
          };
        }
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
    if (['start_work', 'continue_work'].includes(plan.turnDisposition) && plan.reorganizationStyle === 'rebuild_subclasses'
      && (plan.questions || []).some((question) => question.id === 'reorganization-structure-context-choice')) {
      plan.questions = plan.questions.filter((question) => question.id !== 'reorganization-structure-context-choice');
      if (!plan.questions.length && plan.status === 'needs_clarification') plan.status = 'ready';
    }
    if (['start_work', 'continue_work'].includes(plan.turnDisposition)
      && plan.reorganizationStyle === 'rebuild_subclasses' && !plan.structureContextMode) {
      plan.structureContextMode = inferStructureContextMode(message, conversationState);
    }
    if (plan.status === 'ready' && plan.turnDisposition === 'start_work') {
      const declined = (plan.changeOperations || []).filter((operation) => explicitlyDeclinesOperation(message, operation));
      if (declined.length) {
        const remaining = plan.changeOperations.filter((operation) => !declined.includes(operation));
        if (!remaining.length) {
          return { status: 'responded', message: '改名・削除を含めない指定のため、変更案は作成しませんでした。', plan };
        }
        plan = { ...plan, changeOperations: remaining };
      }
      // Reorganization proposals already present their complete structural changes
      // for review. Keep the extra explicit-operation question for ordinary edits,
      // but let the reorganization plan decide whether labels/classes need cleanup.
      const mutationQuestions = plan.reorganizationStyle === 'rebuild_subclasses'
        ? []
        : explicitMutationQuestions(message, plan.changeOperations || []);
      if (mutationQuestions.length) return { status: 'needs_clarification', questions: mutationQuestions, plan };
    }
    const validation = validateTurnPlan(plan, conversationState);
    if (!validation.valid) return { status: 'invalid_turn_plan', errors: validation.errors };
    if (plan.conversationMemo && typeof updateConversationMemo === 'function') {
      await updateConversationMemo({ conversationId, memo: plan.conversationMemo });
    }
    if (plan.status === 'ready' && ['start_work', 'continue_work'].includes(plan.turnDisposition)
      && plan.reply.trim() && typeof onProgress === 'function') {
      await onProgress({ type: 'work_introduction', text: plan.reply.trim(), plan });
      await onProgress({ type: 'work_acknowledgement', plan });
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
      const preserveReviewedWork = conversationState.activeWork?.status === 'proposal_review';
      const preserveWork = (result) => preserveReviewedWork ? {
        ...result, workId: conversationState.activeWorkId, pendingWorkPreserved: true
      } : result;
      const needsData = plan.dataNeeds.hierarchyIndex || plan.dataNeeds.selectedClassDetails
        || plan.dataNeeds.parentContext !== 'none' || plan.dataNeeds.instanceContext !== 'none';
      if (!needsData && plan.reply.trim()) return {
        ...preserveWork({ status: 'responded', message: [plan.reply, unsupportedNotice].filter(Boolean).join('\n\n'), plan })
      };
      const answer = await invoke(discussionResponder, 'respond', {
        conversationState, message, plan, signal,
        scopeSnapshot: uiSnapshot?.scopeSnapshot || null,
        expandedScopeSnapshot: uiSnapshot?.expandedScopeSnapshot || null
      });
      const response = unsupportedNotice && answer?.status === 'responded'
        ? { ...answer, message: [answer.message, unsupportedNotice].filter(Boolean).join('\n\n') }
        : answer;
      return preserveWork(response);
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
