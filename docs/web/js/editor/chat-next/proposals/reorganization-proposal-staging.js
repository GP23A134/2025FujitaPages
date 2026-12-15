import { createCombinedReorganizationPreviews } from './combined-reorganization-preview.js?v=20261214-structure-move-bundle-v1';
import { groupValidatedMovesByParent } from './proposal-batching.js?v=20261207-shared-batch-size-v1';

export function stageReorganizationProposals(proposals, alternativeGroups, editor, structurePlanId, structurePlan = null) {
  const combined = createCombinedReorganizationPreviews(
    proposals, alternativeGroups, editor, structurePlanId, structurePlan
  );
  if (!combined) {
    const error = new Error('変更案を一つのプレビューに統合できませんでした。元の作業データは保存されています。');
    error.code = 'REORGANIZATION_PROPOSAL_ASSEMBLY_FAILED';
    throw error;
  }
  return { proposals: combined, alternativeGroups: combined.alternativeGroups || [] };
}

export function attachStructureProposalDependencies(staged) {
  const containsAddition = (item) => (item.operations || item.proposal?.operations || [])
    .some((operation) => operation.type === 'addClass');
  const structureItems = staged.proposals.filter((item) => ['structure', 'combined'].includes(item.stage) || containsAddition(item));
  const structureIds = structureItems.map((item) => item.proposal.id);
  const structureProposalByTemporaryId = new Map();
  const proposalRootById = new Map(staged.proposals.map((item) => [item.proposal.id,
    item.choiceBundleRootId || item.proposal.id]));
  structureItems.forEach((item) => {
    for (const operation of item.operations || item.proposal?.operations || []) {
      if (operation.type === 'addClass' && operation.temporaryId) {
        structureProposalByTemporaryId.set(operation.temporaryId,
          proposalRootById.get(item.proposal.id) || item.proposal.id);
      }
    }
  });
  const alternativeGroupByProposalId = new Map();
  for (const group of staged.alternativeGroups || []) {
    for (const id of group.proposalIds || []) alternativeGroupByProposalId.set(id, group.proposalIds);
  }
  structureItems.forEach((item) => {
    const localTemporaryIds = new Set((item.operations || item.proposal?.operations || [])
      .filter((operation) => operation.type === 'addClass' && operation.temporaryId)
      .map((operation) => operation.temporaryId));
    const parentProposalIds = [...new Set((item.operations || item.proposal?.operations || [])
      .flatMap((operation) => operation.type === 'addClass' ? [operation.parentId]
        : ['structure', 'combined'].includes(item.stage) && operation.type === 'moveClass' ? [operation.destinationId] : [])
      .map((id) => localTemporaryIds.has(id) ? item.proposal.id : structureProposalByTemporaryId.get(id))
      .filter((id) => id && id !== item.proposal.id))];
    if (!parentProposalIds.length) return;
    // A reference to a temporary class ID requires the proposal that creates
    // that exact class. It cannot be satisfied by another choice in an
    // alternative group.
    const exactTemporaryClassDependencies = new Set(parentProposalIds);
    const requiredIds = new Set([
      ...(item.structureDependencyId ? [item.structureDependencyId] : []),
      ...(item.structureGateIds || []), ...parentProposalIds
    ].filter((id) => id && id !== item.proposal.id));
    const requiredGroups = [...(item.structureGateGroups || [])].map((ids) => [...ids]);
    for (const id of [...requiredIds]) {
      if (exactTemporaryClassDependencies.has(id)) continue;
      const alternativeIds = alternativeGroupByProposalId.get(id);
      if (!alternativeIds) continue;
      alternativeIds.forEach((alternativeId) => requiredIds.delete(alternativeId));
      if (!requiredGroups.some((group) => group.length === alternativeIds.length
        && group.every((groupId) => alternativeIds.includes(groupId)))) {
        requiredGroups.push([...alternativeIds]);
      }
    }
    if (requiredIds.size === 1 && !requiredGroups.length) {
      item.structureDependencyId = [...requiredIds][0];
      item.structureGateIds = [];
      item.structureGateGroups = [];
    } else {
      item.structureDependencyId = null;
      item.structureGateIds = [...requiredIds];
      item.structureGateGroups = requiredGroups;
    }
    if (item.structureDependencyId || item.structureGateIds.length || item.structureGateGroups.length) {
      item.status = 'waiting_structure';
    }
  });
  const parentLayerGroups = staged.proposals.length > 0
    && staged.proposals.every((item) => item.stage === 'combined');
  if (parentLayerGroups) return staged;
  const structureGroups = staged.alternativeGroups
    .map((group) => group.proposalIds.filter((id) => structureIds.includes(id)))
    .filter((ids) => ids.length > 1);
  if (!structureIds.length) return staged;
  const groupedIds = new Set(structureGroups.flat());
  const independentStructureIds = structureIds.filter((id) => !groupedIds.has(id));
  staged.proposals.filter((item) => item.stage === 'movement').forEach((item) => {
    item.structureGateIds = independentStructureIds;
    item.structureGateGroups = structureGroups;
    item.status = 'waiting_structure';
  });
  return staged;
}

export function groupReorganizationReviewProposals(staged, editor) {
  if (staged.proposals.length > 0 && staged.proposals.every((item) => item.stage === 'combined')) return staged;
  if (staged.proposals.length > 0 && staged.proposals.every((item) => ['structure', 'movement'].includes(item.stage))) {
    return staged;
  }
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
