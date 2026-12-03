export function createWorkCoordinator({ workRepository, buildProposal, now = () => Date.now() }) {
  if (!workRepository || typeof workRepository.create !== 'function' || typeof workRepository.get !== 'function'
    || typeof workRepository.update !== 'function') throw new TypeError('作業リポジトリが必要です。');
  if (typeof buildProposal !== 'function') throw new TypeError('提案作成機能が必要です。');

  async function startWork({ conversationId, message, plan, workContext, signal }) {
    const work = await workRepository.create({
      conversationId,
      objective: plan.executionBrief.objective,
      policy: plan.summary,
      requestedOperations: plan.requestedOperations,
      effectiveOperations: plan.effectiveOperations,
      scope: workContext.scope || null,
      status: 'running',
      createdAt: now(),
      updatedAt: now()
    });
    if (!work || typeof work.id !== 'string' || !work.id) throw new Error('作業IDを保存層で発行できませんでした。');
    return run(work, { message, plan, workContext, signal });
  }

  async function continueWork({ conversationId, workId, message, plan, workContext, signal }) {
    const work = await workRepository.get({ conversationId, workId });
    if (!work || !['running', 'awaiting_user', 'interrupted', 'proposal_review'].includes(work.status)) {
      return { status: 'work_not_resumable', workId };
    }
    return run(work, { message, plan, workContext, signal });
  }

  async function awaitUser({ conversationId, plan, workContext, pendingInteraction, requestedOperations, effectiveOperations }) {
    const work = await workRepository.create({
      conversationId,
      objective: plan.executionBrief.objective,
      policy: plan.summary,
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
    const started = await workRepository.update({ id: work.id, patch: {
      status: 'running',
      ...(input.workContext?.scope ? { scope: input.workContext.scope } : {}),
      updatedAt: now()
    } });
    if (!started) throw new Error('作業状態を開始状態として保存できませんでした。');
    try {
      const result = await buildProposal({ work, ...input });
      if (!result || typeof result !== 'object') throw new Error('提案作成機能から有効な結果が返りませんでした。');
      if (result?.status === 'applied') throw new Error('提案作成処理から実データ適用結果が返されました。適用はプレビューUIの明示操作に限定します。');
      const status = result.status === 'needs_clarification' || result.status === 'scope_blocked'
        ? 'awaiting_user' : result.status;
      if (!['awaiting_user', 'proposal_review', 'unsupported', 'interrupted', 'stale', 'failed'].includes(status)) {
        throw new Error(`提案作成機能が不正な状態を返しました: ${String(result.status)}`);
      }
      const saved = await workRepository.update({ id: work.id, patch: {
        status,
        checkpoint: result?.checkpoint || null,
        pendingInteraction: result?.pendingInteraction || null,
        updatedAt: now()
      } });
      if (!saved) throw new Error('作業結果を保存できませんでした。');
      return { ...result, workId: work.id };
    } catch (error) {
      await workRepository.update({ id: work.id, patch: {
        status: 'failed',
        errorCode: typeof error?.code === 'string' ? error.code : Number.isFinite(error?.status) ? `HTTP_${error.status}` : 'WORK_FAILED',
        updatedAt: now()
      } });
      throw error;
    }
  }

  return Object.freeze({ startWork, continueWork, awaitUser });
}
