function categoryTemporaryIdsByKey(structurePlan) {
  return new Map((structurePlan?.categories || [])
    .filter((item) => item?.kind === 'new_middle' && item.key && item.tempId)
    .map((item) => [item.key, item.tempId]));
}

export function rebaseFixedReorganizationPageResults(pageResultMap, previousPlan, nextPlan) {
  const previousIds = categoryTemporaryIdsByKey(previousPlan);
  const nextIds = categoryTemporaryIdsByKey(nextPlan);
  const temporaryIdMap = new Map();
  for (const [key, previousId] of previousIds) {
    const nextId = nextIds.get(key);
    if (nextId && nextId !== previousId) temporaryIdMap.set(previousId, nextId);
  }
  const additionsById = new Map((nextPlan?.additions || []).map((item) => [item.temporaryId, item]));
  const remap = (id) => temporaryIdMap.get(id) || id;

  for (const result of pageResultMap?.values?.() || []) {
    result.proposals = (result.proposals || []).map((item) => {
      const operations = (item.operations || item.proposal?.operations || []).map((operation) => {
        if (operation.type === 'addClass') {
          const temporaryId = remap(operation.temporaryId);
          const approved = additionsById.get(temporaryId);
          return approved ? { ...operation, ...approved, temporaryId } : { ...operation, temporaryId };
        }
        if (operation.type === 'moveClass') return { ...operation, destinationId: remap(operation.destinationId) };
        return operation;
      });
      return { ...item, operations, proposal: { ...item.proposal, operations } };
    });
    result.targetReviews = (result.targetReviews || []).map((review) => review.destinationId
      ? { ...review, destinationId: remap(review.destinationId) } : review);
  }
  return pageResultMap;
}
