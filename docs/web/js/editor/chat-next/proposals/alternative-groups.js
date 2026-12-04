export function connectAlternativeGroups(proposals, alternativeGroups) {
  const groups = Array.isArray(alternativeGroups) ? alternativeGroups : [];
  const groupByProposalId = new Map();
  groups.forEach((group) => {
    (group.proposalIds || []).forEach((proposalId) => groupByProposalId.set(proposalId, group.id));
  });
  const connectedProposals = (proposals || []).map((item) => {
    const groupId = groupByProposalId.get(item.proposal?.id);
    return groupId ? { ...item, alternativeGroupId: groupId } : item;
  });
  return { proposals: connectedProposals, alternativeGroups: groups };
}
