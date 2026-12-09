import { stageDesignProposals } from './staged-reorganization.js?v=20261209-approved-parent-batch-v1';
import { createCombinedReorganizationPreviews } from './combined-reorganization-preview.js?v=20261209-parent-layer-grouping-v1';
import { groupValidatedMovesByParent } from './proposal-batching.js?v=20261207-shared-batch-size-v1';

export function stageReorganizationProposals(proposals, alternativeGroups, editor, structurePlanId, structurePlan = null) {
  const combined = createCombinedReorganizationPreviews(
    proposals, alternativeGroups, editor, structurePlanId, structurePlan
  );
  return combined
    ? { proposals: combined, alternativeGroups: combined.alternativeGroups || [] }
    : stageDesignProposals(proposals, alternativeGroups, editor, structurePlanId);
}

export function attachStructureProposalDependencies(staged) {
  const containsAddition = (item) => (item.operations || item.proposal?.operations || [])
    .some((operation) => operation.type === 'addClass');
  const structureItems = staged.proposals.filter((item) => item.stage === 'structure' || containsAddition(item));
  const structureIds = structureItems.map((item) => item.proposal.id);
  const structureProposalByTemporaryId = new Map();
  structureItems.forEach((item) => {
    for (const operation of item.operations || item.proposal?.operations || []) {
      if (operation.type === 'addClass' && operation.temporaryId) {
        structureProposalByTemporaryId.set(operation.temporaryId, item.proposal.id);
      }
    }
  });
  structureItems.forEach((item) => {
    const parentProposalIds = [...new Set((item.operations || item.proposal?.operations || [])
      .filter((operation) => operation.type === 'addClass')
      .map((operation) => structureProposalByTemporaryId.get(operation.parentId))
      .filter((id) => id && id !== item.proposal.id))];
    if (!parentProposalIds.length) return;
    if (parentProposalIds.length > 1) {
      throw new Error('複数の独立した新設親に依存する構造案は、安全な順序を確定できないため分けてください。');
    }
    if (item.structureDependencyId && item.structureDependencyId !== parentProposalIds[0]) {
      throw new Error('親子クラスの提案依存先が一致しません。');
    }
    item.structureDependencyId = parentProposalIds[0];
    item.status = 'waiting_structure';
  });
  const parentLayerGroups = staged.proposals.length > 0
    && staged.proposals.every((item) => item.stage === 'combined');
  if (parentLayerGroups) return staged;
  const structureGroups = staged.alternativeGroups
    .map((group) => group.proposalIds.filter((id) => structureIds.includes(id)))
    .filter((ids) => ids.length > 1);
  const groupedIds = new Set(structureGroups.flat());
  const independentStructureIds = structureIds.filter((id) => !groupedIds.has(id));
  staged.proposals.filter((item) => item.stage === 'movement' && item.structureDependencyId).forEach((item) => {
    item.structureGateIds = independentStructureIds;
    item.structureGateGroups = structureGroups;
  });
  return staged;
}

export function groupReorganizationReviewProposals(staged, editor) {
  if (staged.proposals.length > 0 && staged.proposals.every((item) => item.stage === 'combined')) return staged;
  return {
    proposals: groupValidatedMovesByParent(staged.proposals, staged.alternativeGroups, editor),
    alternativeGroups: staged.alternativeGroups
  };
}

export function prepareReviewableReorganizationProposals(proposals, alternativeGroups, editor, structurePlanId, structurePlan = null) {
  const staged = attachStructureProposalDependencies(
    stageReorganizationProposals(proposals, alternativeGroups, editor, structurePlanId, structurePlan)
  );
  return groupReorganizationReviewProposals(staged, editor);
}
