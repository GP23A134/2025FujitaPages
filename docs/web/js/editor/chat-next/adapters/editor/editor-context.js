const stableClassState = (state) => ({
  classes: (state?.classes || []).map(({ id, type, label }) => ({ id, type, label })),
  relations: (state?.relations || []).map(({ child, parent }) => ({ child, parent }))
});
const signatureFor = (value) => {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return `${value.length}-${(hash >>> 0).toString(16)}`;
};

export function createEditorContext(editor = window.classEditorAI, getAppData = () => window.appData) {
  if (!editor || typeof editor.getState !== 'function' || typeof editor.applyOperations !== 'function') {
    throw new Error('クラス編集APIに接続できません。');
  }

  function resolveTargets(message, selectedIds) {
    const state = editor.getState();
    const validIds = new Set((state.classes || []).map((item) => item.id));
    const selected = [...new Set((selectedIds || []).filter((id) => validIds.has(id)))];
    if (selected.length) return { selectedIds: selected, unresolved: [] };
    const text = String(message || '').normalize('NFKC');
    const matches = (state.classes || []).filter((item) => typeof item.label === 'string'
      && item.label.trim().length >= 2 && text.includes(item.label.trim()));
    const distinct = [...new Map(matches.map((item) => [item.id, item])).values()];
    if (distinct.length === 1) return { selectedIds: [distinct[0].id], unresolved: [] };
    return { selectedIds: [], unresolved: distinct.map(({ id, label, type }) => ({ id, label, type })) };
  }

  function createSnapshot({
    message,
    referenceHierarchy = false,
    selectedIds = editor.selectedIds || [],
    explicitlySelectedIds = [],
    includeDescendants = false,
    includeDescendantTargets = false,
    targetTypes = null,
    additionalReferenceIds = []
  }) {
    const state = editor.getState();
    const targetResolution = resolveTargets(message, selectedIds);
    const rootSelectionIds = targetResolution.selectedIds;
    const classesById = new Map(state.classes.map((item) => [item.id, item]));
    const explicitSelectionIds = [...new Set((explicitlySelectedIds || []).filter((id) => classesById.has(id)))];
    const parentByChild = new Map(state.relations.map(({ child, parent }) => [child, parent]));
    const selectionIds = [...rootSelectionIds];
    if (includeDescendantTargets && rootSelectionIds.length) {
      const childrenByParent = new Map();
      state.relations.forEach(({ child, parent }) => {
        if (!childrenByParent.has(parent)) childrenByParent.set(parent, []);
        childrenByParent.get(parent).push(child);
      });
      const visited = new Set(selectionIds);
      const queue = [...rootSelectionIds];
      while (queue.length) {
        const parentId = queue.shift();
        for (const childId of childrenByParent.get(parentId) || []) {
          if (visited.has(childId)) continue;
          visited.add(childId);
          selectionIds.push(childId);
          queue.push(childId);
        }
      }
    }
    const targetTypeSet = Array.isArray(targetTypes) && targetTypes.length ? new Set(targetTypes) : null;
    const editableIds = selectionIds.filter((id) => !targetTypeSet || targetTypeSet.has(classesById.get(id)?.type));
    const validClassIds = new Set(classesById.keys());
    const referenceIds = new Set([...selectionIds, ...(additionalReferenceIds || []).filter((id) => validClassIds.has(id))]);
    // Always include the current ancestor path as read-only context. The switch
    // controls additional destination candidates, not access to the edit target.
    [...referenceIds].forEach((id) => {
      let current = id;
      const seen = new Set();
      while (parentByChild.has(current) && !seen.has(current)) {
        seen.add(current);
        current = parentByChild.get(current);
        referenceIds.add(current);
      }
    });
    if (referenceHierarchy) {
      state.classes.filter((item) => item.type === 'top' || item.type === 'middle')
        .forEach((item) => referenceIds.add(item.id));
    }

    // Read-only review of a selected hierarchy may need its child classes. Keep
    // those IDs reference-only so retrieval never expands the edit permission.
    if (includeDescendants && editableIds.length) {
      const childrenByParent = new Map();
      state.relations.forEach(({ child, parent }) => {
        if (!childrenByParent.has(parent)) childrenByParent.set(parent, []);
        childrenByParent.get(parent).push(child);
      });
      const queue = [...selectionIds];
      const visited = new Set(queue);
      while (queue.length) {
        const parentId = queue.shift();
        for (const childId of childrenByParent.get(parentId) || []) {
          if (visited.has(childId)) continue;
          visited.add(childId);
          referenceIds.add(childId);
          queue.push(childId);
        }
      }
    }

    const orderedIds = state.classes.map((item) => item.id).filter((id) => referenceIds.has(id));
    const opaqueIdByLocalId = new Map(orderedIds.map((id, index) => [id, `C${index + 1}`]));
    const localIdByOpaqueId = new Map([...opaqueIdByLocalId].map(([localId, opaqueId]) => [opaqueId, localId]));
    const contextClasses = orderedIds.map((id) => {
      const item = classesById.get(id);
      return {
        id: opaqueIdByLocalId.get(id),
        type: item.type,
        label: item.label,
        access: editableIds.includes(id) ? 'editable' : 'reference_only',
        ...(parentByChild.has(id) && referenceIds.has(parentByChild.get(id))
          ? { parentId: opaqueIdByLocalId.get(parentByChild.get(id)) } : {}),
        ...(Number.isFinite(state.counts?.[id]) ? { descendantTargetCount: state.counts[id] } : {})
      };
    });
    const editableOpaqueIds = editableIds.map((id) => opaqueIdByLocalId.get(id));
    const referenceOpaqueIds = [...referenceIds].map((id) => opaqueIdByLocalId.get(id)).filter(Boolean);
    const fingerprint = JSON.stringify(stableClassState(state));
    const dataVersion = typeof getAppData()?.classDataVersion === 'string' ? getAppData().classDataVersion : null;

    return Object.freeze({
      editableIds: Object.freeze(editableIds),
      selectedIds: Object.freeze(selectionIds),
      targetTypes: Object.freeze(targetTypeSet ? [...targetTypeSet] : []),
      referenceIds: Object.freeze([...referenceIds]),
      editableOpaqueIds: Object.freeze(editableOpaqueIds),
      referenceOpaqueIds: Object.freeze(referenceOpaqueIds),
      opaqueIdByLocalId,
      localIdByOpaqueId,
      selectedClasses: Object.freeze(editableIds.map((id) => classesById.get(id)).filter(Boolean)),
      referenceClasses: Object.freeze(orderedIds.map((id) => classesById.get(id)).filter(Boolean)),
      context: Object.freeze({
        classes: contextClasses,
        referenceHierarchy: referenceHierarchy === true,
        ...(includeDescendants ? { descendantContext: true } : {})
      }),
      unresolvedTargets: Object.freeze(targetResolution.unresolved),
      fingerprint,
      dataVersion,
      retrieval: Object.freeze({
        stages: Object.freeze(['scope', ...(includeDescendants ? ['selected_descendants'] : []), ...(referenceHierarchy ? ['hierarchy_candidates'] : [])]),
        truncated: false
      }),
      scope: Object.freeze({
        rootIds: Object.freeze(rootSelectionIds),
        explicitlySelectedIds: Object.freeze(explicitSelectionIds),
        editableIds: Object.freeze(editableIds),
        referenceIds: Object.freeze([...referenceIds]),
        referenceHierarchy: referenceHierarchy === true,
        dataVersion,
        stateSignature: signatureFor(fingerprint)
      })
    });
  }

  function getFingerprint() {
    return JSON.stringify(stableClassState(editor.getState()));
  }

  return Object.freeze({
    editor,
    createSnapshot,
    getFingerprint,
    retrieveForPlan({ plan, uiSnapshot, message }) {
      const base = uiSnapshot?.scopeSnapshot;
      if (!base) return { ...uiSnapshot, retrievalVerification: { status: 'unavailable' } };
      const needsHierarchy = plan?.dataNeeds?.hierarchyIndex === true
        || plan?.dataNeeds?.selectedClassDetails === true
        || plan?.dataNeeds?.parentContext !== 'none'
        || plan?.scopeNeeds?.referenceBeyondSelection === true;
      if (!needsHierarchy) return { ...uiSnapshot, retrievalVerification: { status: 'not_required' } };
      const before = getFingerprint();
      const expanded = createSnapshot({
        message,
        selectedIds: base.editableIds,
        explicitlySelectedIds: base.scope?.explicitlySelectedIds || [],
        referenceHierarchy: uiSnapshot.referenceParents === true || uiSnapshot.referenceIntermediate === true,
        includeDescendants: plan?.dataNeeds?.hierarchyIndex === true || plan?.dataNeeds?.selectedClassDetails === true,
        targetTypes: base.targetTypes,
        additionalReferenceIds: base.referenceIds
      });
      const after = getFingerprint();
      if (before !== after || expanded.fingerprint !== after) {
        return { ...uiSnapshot, retrievalVerification: { status: 'stale' } };
      }
      return {
        ...uiSnapshot,
        scopeSnapshot: expanded,
        expandedScopeSnapshot: expanded.context.referenceHierarchy ? expanded : null,
        scopeContext: expanded.context,
        retrievalVerification: {
          status: 'verified',
          stages: expanded.retrieval.stages,
          classCount: expanded.context.classes.length,
          truncated: expanded.retrieval.truncated,
          fingerprint: expanded.fingerprint
        }
      };
    }
  });
}
