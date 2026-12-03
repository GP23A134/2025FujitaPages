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

  function createSnapshot({ message, referenceHierarchy = false, selectedIds = editor.selectedIds || [] }) {
    const state = editor.getState();
    const targetResolution = resolveTargets(message, selectedIds);
    const editableIds = targetResolution.selectedIds;
    const classesById = new Map(state.classes.map((item) => [item.id, item]));
    const parentByChild = new Map(state.relations.map(({ child, parent }) => [child, parent]));
    const referenceIds = new Set(editableIds);
    // Always include the current ancestor path as read-only context. The switch
    // controls additional destination candidates, not access to the edit target.
    editableIds.forEach((id) => {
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
    const relationContext = state.relations.filter(({ child, parent }) => referenceIds.has(child) && referenceIds.has(parent))
      .map(({ child, parent }) => ({ child: opaqueIdByLocalId.get(child), parent: opaqueIdByLocalId.get(parent) }));
    const editableOpaqueIds = editableIds.map((id) => opaqueIdByLocalId.get(id));
    const referenceOpaqueIds = [...referenceIds].map((id) => opaqueIdByLocalId.get(id)).filter(Boolean);
    const fingerprint = JSON.stringify(stableClassState(state));
    const dataVersion = typeof getAppData()?.classDataVersion === 'string' ? getAppData().classDataVersion : null;

    return Object.freeze({
      editableIds: Object.freeze(editableIds),
      referenceIds: Object.freeze([...referenceIds]),
      editableOpaqueIds: Object.freeze(editableOpaqueIds),
      referenceOpaqueIds: Object.freeze(referenceOpaqueIds),
      opaqueIdByLocalId,
      localIdByOpaqueId,
      selectedClasses: Object.freeze(editableIds.map((id) => classesById.get(id)).filter(Boolean)),
      referenceClasses: Object.freeze(orderedIds.map((id) => classesById.get(id)).filter(Boolean)),
      context: Object.freeze({
        classes: contextClasses,
        relations: relationContext,
        editableIds: editableOpaqueIds,
        referenceIds: referenceOpaqueIds,
        referenceHierarchy: referenceHierarchy === true
      }),
      unresolvedTargets: Object.freeze(targetResolution.unresolved),
      fingerprint,
      dataVersion,
      scope: Object.freeze({
        rootIds: Object.freeze(editableIds),
        editableIds: Object.freeze(editableIds),
        referenceIds: Object.freeze([...referenceIds]),
        referenceHierarchy: referenceHierarchy === true,
        dataVersion,
        stateSignature: signatureFor(fingerprint)
      })
    });
  }

  return Object.freeze({ editor, createSnapshot, getFingerprint: () => JSON.stringify(stableClassState(editor.getState())) });
}
