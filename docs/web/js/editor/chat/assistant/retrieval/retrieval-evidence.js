// Confirms that an agent result is backed by complete, current, in-scope reads.
export function verifyAgentRetrieval(plan, evidence, selectedIds, allowedIds, editorState, getDataVersion) {
  const records = (evidence || []).filter((item) => item?.ok === true);
  const liveVersion = getDataVersion?.() || null;
  const versions = new Set(records.map((item) => item.data?.dataVersion));
  if (!liveVersion || (records.length && (versions.size !== 1 || !versions.has(liveVersion)))) return null;
  const completePages = (tool) => {
    const pages = records.filter((item) => item.tool === tool);
    if (!pages.length || pages.some((item) => item.data?.nextCursor)) return null;
    const items = pages.flatMap((item) => Array.isArray(item.data?.items) ? item.data.items : []);
    const totals = pages.map((item) => item.data?.totalCount);
    if (totals.some((count) => !Number.isSafeInteger(count)) || new Set(totals).size !== 1
      || items.length !== totals[0] || new Set(items.map((item) => item.id)).size !== items.length) return null;
    return { pages, items, totalCount: totals[0] };
  };
  const needs = plan.dataNeeds || {};
  const noDataRequired = !needs.hierarchyIndex && !needs.selectedClassDetails
    && needs.parentContext === 'none' && needs.instanceContext === 'none';
  if (plan.scopeNeeds?.changeBeyondSelection || (noDataRequired && plan.changeOperations?.length)) return null;
  const details = completePages('read_selected_class_details');
  const index = completePages('read_hierarchy_index');
  if (needs.hierarchyIndex) {
    const expectedHierarchy = (editorState?.classes || [])
      .filter((item) => ['top', 'middle'].includes(item.type) && allowedIds?.has(item.id))
      .map((item) => item.id).sort();
    const actualHierarchy = index?.items.map((item) => item.id).sort() || [];
    if (!index || JSON.stringify(actualHierarchy) !== JSON.stringify(expectedHierarchy)) return null;
  }
  if (needs.selectedClassDetails && (!details || details.pages[0].data.notFoundIds?.length
    || details.items.length !== new Set(selectedIds).size
    || [...new Set(selectedIds)].some((id) => !details.items.some((item) => item.id === id)))) return null;
  const referenceScope = completePages('read_reference_scope');
  if (plan.scopeNeeds?.referenceBeyondSelection) {
    const expected = [...(allowedIds || [])].sort();
    const actual = referenceScope?.items.map((item) => item.id).sort() || [];
    const selected = new Set(selectedIds || []);
    if (!referenceScope || !expected.some((id) => !selected.has(id))
      || JSON.stringify(actual) !== JSON.stringify(expected)) return null;
  }
  if (needs.parentContext === 'direct_parent') {
    const parentPages = records.filter((item) => ['read_selected_class_details', 'read_class_details'].includes(item.tool));
    const parentItems = parentPages.flatMap((item) => item.data?.items || []);
    if (!parentPages.length || parentPages.some((item) => item.arguments?.includeParentContext !== true)
      || new Set(parentItems.map((item) => item.id)).size !== new Set(selectedIds).size
      || parentPages.some((item) => item.data?.notFoundIds?.length)
      || [...new Set(selectedIds)].some((id) => !parentItems.some((item) => item.id === id))) return null;
    const parents = new Map((editorState?.relations || []).map(({ child, parent }) => [child, parent]));
    if (parentItems.some((item) => (item.parentId || null) !== (parents.get(item.id) || null))) return null;
  }
  if (needs.parentContext === 'ancestor_chain') {
    const chains = records.filter((item) => item.tool === 'read_ancestor_chains');
    const byId = new Map((editorState?.classes || []).map((item) => [item.id, item]));
    const parentByChild = new Map((editorState?.relations || []).map(({ child, parent }) => [child, parent]));
    const returned = chains.flatMap((item) => item.data?.items || []);
    const returnedIds = returned.map((item) => item.classId).sort();
    const expectedIds = [...new Set(selectedIds)].sort();
    if (!chains.length || chains.some((item) => item.data?.notFoundIds?.length)
      || JSON.stringify(returnedIds) !== JSON.stringify(expectedIds)) return null;
    for (const chain of returned) {
      const expectedAncestors = [];
      let parentId = parentByChild.get(chain.classId) || null;
      const seen = new Set([chain.classId]);
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        expectedAncestors.push(parentId);
        parentId = parentByChild.get(parentId) || null;
      }
      const ancestors = Array.isArray(chain.ancestors) ? chain.ancestors : [];
      if (!chain.rootReached || parentId || JSON.stringify(ancestors.map((item) => item.id)) !== JSON.stringify(expectedAncestors)
        || ancestors.some((item) => !allowedIds?.has(item.id) || !byId.has(item.id))) return null;
    }
  }
  if (needs.instanceContext !== 'none') {
    const instances = records.filter((item) => item.tool === 'read_instance_context');
    const expectedTargets = new Set((selectedIds || []).filter((id) => allowedIds?.has(id)));
    const covered = new Set(instances.flatMap((item) => Array.isArray(item.arguments?.classIds) ? item.arguments.classIds : []));
    if (!instances.length || instances.some((item) => item.data?.notFoundIds?.length
      || item.arguments?.context !== needs.instanceContext
      || (item.data?.items || []).some((entry) => entry.isPartial || entry.returnedCount < entry.totalCount))
      || [...expectedTargets].some((id) => !covered.has(id))) return null;
  }
  const allItems = records.flatMap((item) => Array.isArray(item.data?.items) ? item.data.items : []);
  const scopedItems = allItems.flatMap((item) => item.classId
    ? [{ id: item.classId }, ...(item.ancestors || []).map((ancestor) => ({ id: ancestor.id }))] : [item]);
  if (scopedItems.some((item) => !allowedIds?.has(item.id))
    || allItems.some((item) => item.parentId && !allowedIds?.has(item.parentId))) return null;
  const data = records.flatMap((item) => Array.isArray(item.data?.items) ? item.data.items : []);
  return {
    expectedCount: (needs.hierarchyIndex ? index.totalCount : 0) + (needs.selectedClassDetails ? details.totalCount : 0),
    processedCount: data.length,
    missingCount: 0,
    unresolvedCount: 0,
    scopeComplete: true,
    resultValidated: true,
    basis: 'application_verified_tool_results'
  };
}
