const normalizeLabel = (value) => String(value || '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();

export function clusterEquivalentMoveTargets(editableClasses = []) {
  const clustersByKey = new Map();
  for (const row of editableClasses) {
    if (!Array.isArray(row) || row.length < 4) continue;
    const [id, label, type, parentId = null] = row;
    if (typeof id !== 'string' || !id || typeof label !== 'string' || !type) continue;
    const key = JSON.stringify([normalizeLabel(label), type, parentId || null]);
    const cluster = clustersByKey.get(key) || { representativeId: id, members: [] };
    cluster.members.push(id);
    clustersByKey.set(key, cluster);
  }
  const clusters = [...clustersByKey.values()];
  return {
    editableClasses: editableClasses.filter((row) => clusters.some((cluster) => cluster.representativeId === row[0])),
    membersByRepresentative: new Map(clusters.map((cluster) => [cluster.representativeId, cluster.members]))
  };
}

export function expandClusteredMoveResponse(response, membersByRepresentative) {
  if (!response || !(membersByRepresentative instanceof Map) || !membersByRepresentative.size) return response;
  const membersFor = (id) => membersByRepresentative.get(id) || [id];
  return {
    ...response,
    proposals: (response.proposals || []).map((proposal) => ({
      ...proposal,
      operations: (proposal.operations || []).flatMap((operation) => {
        if (!Array.isArray(operation) || operation[0] !== 'm') return [operation];
        return membersFor(operation[1]).map((targetId) => [operation[0], targetId, ...operation.slice(2)]);
      })
    })),
    targetReviews: response.targetReviews && !Array.isArray(response.targetReviews)
      ? {
          ...response.targetReviews,
          unchangedIds: (response.targetReviews.unchangedIds || []).flatMap(membersFor),
          holds: (response.targetReviews.holds || []).flatMap((item) =>
            Array.isArray(item) ? membersFor(item[0]).map((targetId) => [targetId, ...item.slice(1)]) : [item])
        }
      : response.targetReviews
  };
}
