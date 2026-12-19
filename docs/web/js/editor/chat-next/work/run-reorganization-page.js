import { reportReorganizationMeasurement, startReorganizationMeasurement } from './reorganization-performance-metrics.js?v=20261209-dev3-reorganization-diagnostics-v2';

export function createReorganizationPageRunner({
  editorContext,
  fullSnapshot,
  work,
  workContext,
  plan,
  message,
  signal,
  onProgress,
  structurePlan,
  structureParentIds,
  reorganizationMoveDestinations = [],
  classes,
  buildProposalInUnit,
  addMetrics,
  totalMetrics,
  summarizePage,
  getPages,
  setPages,
  pageResultMap,
  persistPageState
}) {
  const runPage = async (page, feedback = null, taskLabel = feedback ? '再判定' : '初回判定', secondPass = false) => {
    if (signal?.aborted) return { terminal: { status: 'interrupted', message: '処理を中断しました。', checkpoint: { scope: work.scope || null } } };
    if (editorContext.getFingerprint() !== fullSnapshot.fingerprint) {
      return { terminal: { status: 'stale', checkpoint: { scope: work.scope || null }, message: 'ページ処理中にクラス階層が変わりました。最新状態で依頼し直してください。' } };
    }
    // Use the fixed plan's destinations as the page's only move allowlist.
    const referenceHierarchy = false;
    const pageSnapshot = editorContext.createSnapshot({
      message: '', selectedIds: page.targetIds, referenceHierarchy, includeDescendants: false,
      targetTypes: fullSnapshot.targetTypes,
      additionalReferenceIds: [...new Set([
        ...structureParentIds,
        ...reorganizationMoveDestinations.map((item) => item.classId)
      ])]
    });
    if (pageSnapshot.fingerprint !== fullSnapshot.fingerprint) {
      return { terminal: { status: 'stale', checkpoint: { scope: work.scope || null }, message: 'ページ取得時に階層指紋が一致しません。最新状態で依頼し直してください。' } };
    }
    await onProgress?.({ type: 'reorganization_page' });
    const pageMeasurement = startReorganizationMeasurement(work.conversationId);
    const pageNumber = Number.isInteger(page.diagnosticPageNumber)
      ? page.diagnosticPageNumber
      : Math.max(1, getPages().findIndex((item) => item.id === page.id) + 1);
    try {
      const structureAdditionOperations = structurePlan.additions.map((item) =>
        item.classType === 'top' ? 'add_top_class' : 'add_middle_class');
      const pagePlan = structureAdditionOperations.length
        ? { ...plan, effectiveOperations: [...new Set([...plan.effectiveOperations, ...structureAdditionOperations])] }
        : plan;
      const result = await buildProposalInUnit({
        work, plan: pagePlan, message, signal, onProgress, includeTargetReviewSummary: false, deferDesignStaging: true,
        workContext: {
          ...workContext,
          reorganizationStructurePlan: structurePlan,
          reorganizationMoveDestinations,
          reorganizationSecondPass: secondPass,
          reorganizationPageNumber: pageNumber,
          reorganizationTaskLabel: taskLabel,
          ...(feedback ? { reorganizationFeedback: feedback } : { reorganizationFeedback: null }),
          scopeSnapshot: pageSnapshot,
          expandedScopeSnapshot: referenceHierarchy ? pageSnapshot : null
        }
      });
      addMetrics(result.metrics);
      await onProgress?.({
        type: 'reorganization_page_complete',
        text: `再編ページ${page.id}が完了しました（${page.targetIds.length}件、累計AI呼び出し${totalMetrics.apiCalls}回、使用トークン${totalMetrics.usageReportedCalls ? totalMetrics.totalTokens : '不明'}）。`
      });
      if (editorContext.getFingerprint() !== fullSnapshot.fingerprint) {
        return { terminal: { status: 'stale', checkpoint: { scope: work.scope || null }, message: 'ページ評価中にクラス階層が変わりました。最新状態で依頼し直してください。' } };
      }
      if (result.status !== 'proposal_review' && result.status !== 'completed') {
        if (pageMeasurement) {
          reportReorganizationMeasurement('page_processing_terminal', pageMeasurement, {
            taskLabel,
            pageNumber,
            targetCount: page.targetIds.length,
            resultStatus: result.status,
            apiCalls: Number(result.metrics?.apiCalls) || 0,
            retries: Number(result.metrics?.retries) || 0,
            requestBytes: Number(result.metrics?.requestBytes) || 0,
            inputTokens: Number(result.metrics?.inputTokens) || 0,
            outputTokens: Number(result.metrics?.outputTokens) || 0,
            totalTokens: Number(result.metrics?.totalTokens) || 0,
            aiRequestElapsedMs: Math.round(Number(result.metrics?.requestElapsedMs) || 0),
            nonAiElapsedMs: Math.max(0, Math.round((globalThis.performance?.now?.() ?? Date.now())
              - pageMeasurement.startedAt - (Number(result.metrics?.requestElapsedMs) || 0)))
          });
        }
        return { terminal: result };
      }
      result.pageSummary = summarizePage(result, classes);
      if (pageMeasurement) {
        const aiRequestElapsedMs = Number(result.metrics?.requestElapsedMs) || 0;
        const dispositionCounts = { move: 0, unchanged: 0, hold: 0, unprocessed: 0 };
        for (const review of result.targetReviews || []) {
          if (Object.hasOwn(dispositionCounts, review.disposition)) dispositionCounts[review.disposition] += 1;
        }
        const operations = (result.proposals || []).flatMap((item) => item.operations || item.proposal?.operations || []);
        reportReorganizationMeasurement('page_processing', pageMeasurement, {
          taskLabel,
          pageNumber,
          targetCount: page.targetIds.length,
          apiCalls: Number(result.metrics?.apiCalls) || 0,
          retries: Number(result.metrics?.retries) || 0,
          requestBytes: Number(result.metrics?.requestBytes) || 0,
          inputTokens: Number(result.metrics?.inputTokens) || 0,
          outputTokens: Number(result.metrics?.outputTokens) || 0,
          totalTokens: Number(result.metrics?.totalTokens) || 0,
          moveCount: dispositionCounts.move,
          unchangedCount: dispositionCounts.unchanged,
          holdCount: dispositionCounts.hold,
          unprocessedCount: dispositionCounts.unprocessed,
          addClassOperationCount: operations.filter((operation) => operation.type === 'addClass').length,
          moveOperationCount: operations.filter((operation) => operation.type === 'moveClass').length,
          aiRequestElapsedMs: Math.round(aiRequestElapsedMs),
          nonAiElapsedMs: Math.max(0, Math.round((globalThis.performance?.now?.() ?? Date.now())
            - pageMeasurement.startedAt - aiRequestElapsedMs))
        });
      }
      return { result };
    } catch (error) {
      if (pageMeasurement) {
        const aiRequestElapsedMs = Number(error?.proposalMetrics?.requestElapsedMs) || 0;
        reportReorganizationMeasurement('page_processing_failed', pageMeasurement, {
          taskLabel,
          pageNumber,
          targetCount: page.targetIds.length,
          apiCalls: Number(error?.proposalMetrics?.apiCalls) || 0,
          aiRequestElapsedMs: Math.round(aiRequestElapsedMs),
          nonAiElapsedMs: Math.max(0, Math.round((globalThis.performance?.now?.() ?? Date.now())
            - pageMeasurement.startedAt - aiRequestElapsedMs))
        });
      }
      addMetrics(error?.proposalMetrics);
      if (error?.code === 'stale_scope') return { terminal: { status: 'stale', checkpoint: { scope: work.scope || null }, message: error.message } };
      if (error?.code === 'request_too_large' && page.targetIds.length > 1) {
        const midpoint = Math.ceil(page.targetIds.length / 2);
        const children = [
          { id: `${page.id}.1`, targetIds: page.targetIds.slice(0, midpoint), status: 'pending', result: null },
          { id: `${page.id}.2`, targetIds: page.targetIds.slice(midpoint), status: 'pending', result: null }
        ];
        setPages(getPages().flatMap((current) => current.id === page.id ? children : [current]));
        pageResultMap.delete(page.id);
        await persistPageState('reorganization_pages_resized');
        for (const child of children) {
          const outcome = await runPage(child, feedback, taskLabel, secondPass);
          if (outcome.terminal) return outcome;
          if (outcome.failed) return outcome;
          if (outcome.result) {
            child.status = 'completed';
            child.result = outcome.result;
            pageResultMap.set(child.id, outcome.result);
            await persistPageState('reorganization_page_completed');
          }
        }
        return { split: true };
      }
      return {
        failed: true, page, error,
        details: error?.diagnosticDetails || {
          kind: 'page_evaluation_exception',
          pageNumber,
          errorName: typeof error?.name === 'string' ? error.name : 'Error',
          errorCode: typeof error?.code === 'string' ? error.code : null
        }
      };
    }
  };
  return runPage;
}
