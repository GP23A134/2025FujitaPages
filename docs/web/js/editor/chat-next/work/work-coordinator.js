export function createWorkCoordinator({ workRepository, buildProposal, authorizeExecution = null, now = () => Date.now() }) {
  if (!workRepository || typeof workRepository.create !== 'function' || typeof workRepository.get !== 'function'
    || typeof workRepository.update !== 'function') throw new TypeError('作業リポジトリが必要です。');
  if (typeof buildProposal !== 'function') throw new TypeError('提案作成機能が必要です。');

  async function startWork({ conversationId, message, plan, workContext, signal, onProgress }) {
    const work = await workRepository.create({
      conversationId,
      objective: plan.executionBrief.objective,
      policy: plan.summary,
      structureMode: plan.structureMode || 'existing',
      reorganizationStyle: plan.reorganizationStyle || 'not_applicable',
      structureContextMode: plan.structureContextMode || 'selected_targets_only',
      conversationMemo: plan.conversationMemo || null,
      targetTypes: plan.targetTypes || [],
      requestedOperations: plan.requestedOperations,
      effectiveOperations: plan.effectiveOperations,
      scope: workContext.scope || null,
      checkpoint: {
        stage: workContext.retrievalVerification?.status === 'verified' ? 'retrieval_verified' : 'proposal_generation',
        cursor: 0,
        completedIds: [],
        remainingIds: workContext.scope?.editableIds || [],
        dataVersion: workContext.scope?.dataVersion || ''
      },
      status: 'running',
      createdAt: now(),
      updatedAt: now()
    });
    if (!work || typeof work.id !== 'string' || !work.id) throw new Error('作業IDを保存層で発行できませんでした。');
    return run(work, { message, plan, workContext, signal, onProgress });
  }

  async function continueWork({ conversationId, workId, message, plan, workContext, signal, onProgress }) {
    let work = await workRepository.get({ conversationId, workId });
    if (!work || !['running', 'awaiting_user', 'interrupted', 'proposal_review'].includes(work.status)) {
      return { status: 'work_not_resumable', workId };
    }
    if (plan?.conversationMemo && JSON.stringify(plan.conversationMemo) !== JSON.stringify(work.conversationMemo)) {
      const saved = await workRepository.update({ id: work.id, patch: { conversationMemo: plan.conversationMemo } });
      if (!saved) throw new Error('最新の会話メモを継続作業へ保存できませんでした。');
      work = { ...work, conversationMemo: plan.conversationMemo };
    }
    return run(work, { message, plan, workContext, signal, onProgress });
  }

  async function awaitUser({ conversationId, plan, workContext, pendingInteraction, requestedOperations, effectiveOperations }) {
    const work = await workRepository.create({
      conversationId,
      objective: plan.executionBrief.objective,
      policy: plan.summary,
      structureMode: plan.structureMode || 'existing',
      reorganizationStyle: plan.reorganizationStyle || 'not_applicable',
      structureContextMode: plan.structureContextMode || 'selected_targets_only',
      conversationMemo: plan.conversationMemo || null,
      targetTypes: plan.targetTypes || [],
      requestedOperations,
      effectiveOperations,
      scope: workContext.scope || null,
      status: 'awaiting_user',
      pendingInteraction,
      createdAt: now(),
      updatedAt: now()
    });
    if (!work || typeof work.id !== 'string' || !work.id) throw new Error('確認待ち作業を保存できませんでした。');
    return work;
  }

  async function run(work, input) {
    if (typeof authorizeExecution === 'function') {
      let authorization;
      try {
        authorization = await authorizeExecution({ work, plan: input.plan, workContext: input.workContext });
      } catch (error) {
        authorization = { valid: false, errors: [error?.message || '実行範囲の検証に失敗しました。'] };
      }
      const authorized = authorization?.valid === true && authorization.scope?.workId === work.id;
      if (!authorized) {
        const reason = Array.isArray(authorization?.errors) && authorization.errors.length
          ? `\n理由: ${authorization.errors.join(' ')}`
          : '';
        const message = `アプリが確定した実行範囲と計画が一致しないため、変更案の作成を停止しました。${reason}`;
        const saved = await workRepository.update({ id: work.id, patch: {
          status: 'failed', errorCode: 'AUTHORIZED_SCOPE_REJECTED', updatedAt: now()
        } });
        return {
          status: 'failed', errorCode: 'AUTHORIZED_SCOPE_REJECTED', message,
          details: Array.isArray(authorization?.errors) && authorization.errors.length
            ? authorization.errors
            : ['実行境界がこの作業IDに対して有効ではありません。'],
          ...(!saved ? { persistenceWarning: '停止状態を作業記録へ保存できませんでした。' } : {}),
          workId: work.id
        };
      }
    }
    const started = await workRepository.update({ id: work.id, patch: {
      status: 'running',
      checkpoint: {
        ...(work.checkpoint || {}),
        stage: 'proposal_generation',
        cursor: work.checkpoint?.cursor || 0,
        completedIds: work.checkpoint?.completedIds || [],
        remainingIds: work.checkpoint?.remainingIds || work.scope?.editableIds || [],
        dataVersion: work.scope?.dataVersion || ''
      },
      ...(input.workContext?.scope ? { scope: input.workContext.scope } : {}),
      updatedAt: now()
    } });
    if (!started) throw new Error('作業状態を開始状態として保存できませんでした。');
    const persistCheckpoint = async (checkpoint) => {
      const { scope: nextScope, ...checkpointData } = checkpoint || {};
      const nextCheckpoint = { ...(work.checkpoint || {}), ...checkpointData };
      const saved = await workRepository.update({ id: work.id, patch: {
        checkpoint: nextCheckpoint,
        ...(nextScope && typeof nextScope === 'object' ? { scope: nextScope } : {}),
        updatedAt: now()
      } });
      if (!saved) {
        const error = new Error('ページ処理のチェックポイントを保存できませんでした。作業を安全に続行できません。');
        error.code = 'CHECKPOINT_PERSISTENCE_FAILED';
        throw error;
      }
      work.checkpoint = nextCheckpoint;
      if (nextScope && typeof nextScope === 'object') work.scope = nextScope;
    };
    try {
      const result = await buildProposal({ work, ...input, onCheckpoint: persistCheckpoint });
      if (!result || typeof result !== 'object') throw new Error('提案作成機能から有効な結果が返りませんでした。');
      if (result?.status === 'applied') throw new Error('提案作成処理から実データ適用結果が返されました。適用はプレビューUIの明示操作に限定します。');
      const status = result.status === 'needs_clarification' || result.status === 'scope_blocked'
        ? 'awaiting_user' : result.status;
      if (!['awaiting_user', 'proposal_review', 'completed', 'unsupported', 'interrupted', 'stale', 'failed'].includes(status)) {
        throw new Error(`提案作成機能が不正な状態を返しました: ${String(result.status)}`);
      }
      const checkpoint = result?.checkpoint || {
        stage: status === 'proposal_review' ? 'proposal_review' : status,
        cursor: status === 'proposal_review' ? work.scope?.editableIds?.length || 0 : 0,
        completedIds: status === 'proposal_review' ? work.scope?.editableIds || [] : [],
        remainingIds: status === 'proposal_review' ? [] : work.scope?.editableIds || [],
        dataVersion: work.scope?.dataVersion || ''
      };
      if (!checkpoint.pagedReorganization && work.checkpoint?.pagedReorganization) {
        checkpoint.pagedReorganization = work.checkpoint.pagedReorganization;
      }
      if (!checkpoint.fixedMoveDestinations && work.checkpoint?.fixedMoveDestinations) {
        checkpoint.fixedMoveDestinations = work.checkpoint.fixedMoveDestinations;
      }
      if (Array.isArray(result.targetReviews)) checkpoint.targetReviews = result.targetReviews;
      if (result.metrics && typeof result.metrics === 'object') checkpoint.metrics = result.metrics;
      if (result.structurePlan && typeof result.structurePlan === 'object') checkpoint.structurePlan = result.structurePlan;
      if (status === 'proposal_review') {
        checkpoint.proposals = (result.proposals || []).map((item) => ({
          type: item.type,
          proposal: item.proposal,
          status: item.status,
          stage: item.stage || null,
          structurePlanId: item.structurePlanId || null,
          reorganizationPairId: item.reorganizationPairId || null,
          structureDependencyId: item.structureDependencyId || null,
          structureGateIds: item.structureGateIds || [],
          structureGateGroups: item.structureGateGroups || [],
          failureReason: item.failureReason || '',
          dependencyFailureReason: item.dependencyFailureReason || '',
          alternativeGroupId: item.alternativeGroupId || null,
          choiceBundleId: item.choiceBundleId || null,
          choiceBundleRootId: item.choiceBundleRootId || null,
          choiceBundleMemberIds: item.choiceBundleMemberIds || [],
          resolvedTemporaryIds: item.resolvedTemporaryIds || {},
          excludedOperationIndexes: [...(item.excludedOperationIndexes || [])],
          selectedConflictChoices: item.selectedConflictChoices || {},
          editableIds: item.editableIds || [],
          availableIds: item.availableIds || [],
          operationPolicy: item.operationPolicy || null,
          baseFingerprint: item.baseFingerprint || '',
          baseDataHash: item.baseDataHash || '',
          executionJob: item.executionJob || null
        }));
      }
      const saved = await workRepository.update({ id: work.id, patch: {
        status,
        checkpoint,
        pendingInteraction: result?.pendingInteraction || null,
        updatedAt: now()
      } });
      if (!saved) {
        return {
          ...result,
          workId: work.id,
          persistenceWarning: '作業状態を保存できませんでした。この画面で変更案を確認できますが、作業状態は記録されていません。'
        };
      }
      return { ...result, workId: work.id };
    } catch (error) {
      const cancelledMove = error?.name === 'AbortError' && error?.moveToolCancelled === true;
      const latestWork = await workRepository.get({ conversationId: work.conversationId, workId: work.id }) || work;
      await workRepository.update({ id: work.id, patch: {
        status: cancelledMove ? 'interrupted' : 'failed',
        errorCode: cancelledMove ? 'USER_CANCELLED' : typeof error?.code === 'string' ? error.code : Number.isFinite(error?.status) ? `HTTP_${error.status}` : 'WORK_FAILED',
        errorMessage: String(error?.message || '処理に失敗しました。').slice(0, 1200),
        checkpoint: {
          ...(latestWork.checkpoint || {}),
          ...(error?.proposalMetrics ? { metrics: error.proposalMetrics } : {}),
          lastFailure: {
            code: typeof error?.code === 'string' ? error.code : 'WORK_FAILED',
            message: String(error?.message || '処理に失敗しました。').slice(0, 1200),
            occurredAt: now()
          }
        },
        updatedAt: now()
      } });
      throw error;
    }
  }

  return Object.freeze({ startWork, continueWork, awaitUser });
}
