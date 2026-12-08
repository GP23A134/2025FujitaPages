import { stageDesignProposals } from './staged-reorganization.js?v=20261208-ai-parent-repair-v1';
import { createCombinedReorganizationPreviews } from './combined-reorganization-preview.js?v=20261208-grouped-reorganization-previews-v1';
import { groupValidatedMovesByParent } from './proposal-batching.js?v=20261207-shared-batch-size-v1';

export function stageReorganizationProposals(proposals, alternativeGroups, editor, structurePlanId) {
  const combined = createCombinedReorganizationPreviews(proposals, alternativeGroups, editor, structurePlanId);
  return combined
    ? { proposals: combined, alternativeGroups: [] }
    : stageDesignProposals(proposals, alternativeGroups, editor, structurePlanId);
}

export function attachStructureProposalDependencies(staged) {
  const structureIds = staged.proposals.filter((item) => item.stage === 'structure').map((item) => item.proposal.id);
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
  return {
    proposals: groupValidatedMovesByParent(staged.proposals, staged.alternativeGroups, editor),
    alternativeGroups: staged.alternativeGroups
  };
}

export function prepareReviewableReorganizationProposals(proposals, alternativeGroups, editor, structurePlanId) {
  const staged = attachStructureProposalDependencies(
    stageReorganizationProposals(proposals, alternativeGroups, editor, structurePlanId)
  );
  return groupReorganizationReviewProposals(staged, editor);
}
