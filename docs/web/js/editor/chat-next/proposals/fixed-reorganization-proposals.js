function plannedAdditionOperationMatches(operation, addition) {
  const parent = operation?.newParent;
  const expectedParentId = addition?.parentId || null;
  const actualParentId = parent?.kind === 'temporary_class' ? parent.tempId
    : parent?.kind === 'existing_class' ? parent.classId : null;
  return operation?.type === (addition?.classType === 'top' ? 'add_top_class' : 'add_middle_class')
    && operation.tempId === addition?.temporaryId
    && actualParentId === expectedParentId;
}

/**
 * In a fixed reorganization, the approved structure plan is authoritative.
 * Rebuild its required additions around each page proposal that moves targets
 * into a planned class, and discard standalone copies of those additions.
 */
export function completeFixedReorganizationProposals(response, structurePlan) {
  if (!structurePlan || !Array.isArray(response?.proposals) || !Array.isArray(structurePlan.additions)) return response;
  const planned = new Map(structurePlan.additions
    .filter((item) => item?.temporaryId && (item.classType === 'top' || item.parentId))
    .map((item) => [item.temporaryId, item]));
  if (!planned.size) return response;

  const alternativeProposalIds = new Set((response.alternativeGroups || [])
    .flatMap((group) => Array.isArray(group?.proposalIds) ? group.proposalIds : []));
  const usedIds = new Set(response.proposals.map((proposal) => proposal?.id).filter(Boolean));
  const preparedProposals = [];
  for (const proposal of response.proposals) {
    const operations = (Array.isArray(proposal?.operations) ? proposal.operations : []).map((operation) => {
      const plannedAddition = ['add_top_class', 'add_middle_class'].includes(operation?.type)
        ? planned.get(operation.tempId) : null;
      if (plannedAddition) {
        return {
          ...operation,
          label: plannedAddition.label,
        newParent: plannedAddition.classType === 'top' ? null : planned.has(plannedAddition.parentId)
            ? { kind: 'temporary_class', classId: null, tempId: plannedAddition.parentId }
            : { kind: 'existing_class', classId: plannedAddition.parentId, tempId: null }
        };
      }
      const ref = operation?.newParent;
      if (ref?.kind !== 'existing_class' || !planned.has(ref.classId)) return operation;
      return {
        ...operation,
        newParent: { kind: 'temporary_class', classId: null, tempId: ref.classId }
      };
    });
    const moves = operations.filter((operation) => operation?.type?.startsWith('move_'));
    const destinations = new Set(moves.map((operation) => {
      const ref = operation.newParent;
      if (ref?.kind === 'temporary_class' && ref.tempId) return `temporary:${ref.tempId}`;
      if (ref?.kind === 'existing_class' && ref.classId) return `existing:${ref.classId}`;
      return 'invalid';
    }));
    if (moves.length && destinations.size > 1 && !destinations.has('invalid')
      && !alternativeProposalIds.has(proposal?.id)
      && operations.every((operation) => operation?.type?.startsWith('move_')
        || (['add_top_class', 'add_middle_class'].includes(operation?.type)
          && plannedAdditionOperationMatches(operation, planned.get(operation.tempId))))) {
      let index = 0;
      for (const destination of destinations) {
        index += 1;
        const groupId = `reorg-destination-${index}`;
        let id = `${proposal.id}-${groupId}`;
        let suffix = 1;
        while (usedIds.has(id)) id = `${proposal.id}-${groupId}-${++suffix}`;
        usedIds.add(id);
        preparedProposals.push({
          ...proposal,
          id,
          title: `${proposal.title}（移動先${index}）`,
          operations: moves.filter((operation) => {
            const ref = operation.newParent;
            const key = ref?.kind === 'temporary_class' ? `temporary:${ref.tempId}`
              : ref?.kind === 'existing_class' ? `existing:${ref.classId}` : 'invalid';
            return key === destination;
          })
        });
      }
    } else {
      preparedProposals.push({ ...proposal, operations });
    }
  }

  const proposals = preparedProposals.map((proposal) => {
    const operations = proposal.operations;
    const moves = operations.filter((operation) => operation?.type?.startsWith('move_'));
    if (!moves.length) {
      const onlyExactPlannedAdditions = operations.length > 0 && operations.every((operation) => {
        const addition = planned.get(operation?.tempId);
        return addition && plannedAdditionOperationMatches(operation, addition);
      });
      // The structure was already approved. A model-produced add-only proposal
      // is redundant; keeping it makes per-proposal validation reject the page.
      return onlyExactPlannedAdditions ? null : proposal;
    }

    const destinations = new Set(moves.map((operation) => {
      const ref = operation.newParent;
      if (ref?.kind === 'temporary_class' && ref.tempId) return `temporary:${ref.tempId}`;
      if (ref?.kind === 'existing_class' && ref.classId) return `existing:${ref.classId}`;
      return 'invalid';
    }));
    if (destinations.size !== 1 || destinations.has('invalid')) return proposal;
    const destination = [...destinations][0];
    const destinationId = destination.startsWith('temporary:') ? destination.slice('temporary:'.length) : '';
    if (destination.startsWith('temporary:') && !planned.has(destinationId)) return proposal;
    const chain = [];
    const seen = new Set();
    let currentId = destinationId;
    while (planned.has(currentId) && !seen.has(currentId)) {
      seen.add(currentId);
      const addition = planned.get(currentId);
      chain.push(addition);
      currentId = addition.parentId;
    }
    if ((destinationId && !chain.length) || seen.has(currentId)) return proposal;
    chain.reverse();

    const existingById = new Map(operations
      .filter((operation) => ['add_top_class', 'add_middle_class'].includes(operation?.type) && operation.tempId)
      .map((operation) => [operation.tempId, operation]));
    const chainOperations = chain.map((addition) => existingById.get(addition.temporaryId) || {
      type: addition.classType === 'top' ? 'add_top_class' : 'add_middle_class', target: null,
      newParent: addition.classType === 'top' ? null : planned.has(addition.parentId)
        ? { kind: 'temporary_class', classId: null, tempId: addition.parentId }
        : { kind: 'existing_class', classId: addition.parentId, tempId: null },
      tempId: addition.temporaryId, label: addition.label
    });
    const remaining = operations.filter((operation) =>
      !(['add_top_class', 'add_middle_class'].includes(operation?.type) && planned.has(operation.tempId)));
    return { ...proposal, operations: [...chainOperations, ...remaining] };
  }).filter(Boolean);

  const retainedIds = new Set(proposals.map((proposal) => proposal?.id).filter(Boolean));
  const alternativeGroups = Array.isArray(response.alternativeGroups)
    ? response.alternativeGroups.map((group) => ({
      ...group,
      proposalIds: (group.proposalIds || []).filter((id) => retainedIds.has(id))
    })).filter((group) => group.proposalIds.length >= 2)
    : response.alternativeGroups;
  return { ...response, proposals, alternativeGroups };
}
