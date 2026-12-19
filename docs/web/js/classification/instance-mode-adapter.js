(() => {
  if (window.appMode !== 'instance' || !window.appData?.classData || !window.appData?.instanceData) return;

  const clone = (value) => JSON.parse(JSON.stringify(value));
  let canonical = clone(window.appData);
  const recordType = (item) => window.getClassType(item);
  const isAddedDataset = (workspace) => workspace.workspaceMeta?.kind !== 'program';
  const unclassifiedTopId = 'https://kozaki-lab.jp/REFV-KG/class/t_0';
  const unclassifiedMiddleId = 'https://kozaki-lab.jp/REFV-KG/class/m_0';
  const terminalIdsFor = (workspace) => new Set([
    ...(workspace.targetClassData?.classes || []).map((item) => item.id),
    ...(workspace.classData.classes || []).filter((item) => recordType(item) === 'class').map((item) => item.id)
  ]);
  const instanceIdsFor = (workspace) => new Set((workspace.instanceData?.instances || []).map((item) => item.id));
  const unclassifiedFor = (workspace, classes) => classes.find((item) => recordType(item) === 'top' && item.label === '未分類')
    || { id: unclassifiedTopId, label: '未分類', type: 'top' };
  const parentIndexFor = (relations) => new Map((relations || []).map(({ child, parent }) => [child, parent]));
  const visibleAncestor = (id, hiddenIds, parents, fallback) => {
    const visited = new Set();
    let current = id;
    while (current && !visited.has(current)) {
      visited.add(current);
      if (!hiddenIds.has(current)) return current;
      current = parents.get(current);
    }
    return fallback;
  };

  const toView = (workspace) => {
    const terminalIds = terminalIdsFor(workspace);
    const instanceIds = instanceIdsFor(workspace);
    const hideOriginalMiddleClasses = isAddedDataset(workspace);
    const hiddenMiddleIds = new Set(hideOriginalMiddleClasses
      ? (workspace.classData.classes || []).filter((item) => !terminalIds.has(item.id) && recordType(item) === 'middle').map((item) => item.id)
      : []);
    const sourceParents = parentIndexFor(workspace.classData.relations);
    const root = unclassifiedFor(workspace, workspace.classData.classes || []);
    const structural = (workspace.classData.classes || []).filter((item) =>
      !terminalIds.has(item.id) && !hiddenMiddleIds.has(item.id)
      && !(hideOriginalMiddleClasses && item.id === root.id));
    const terminalsById = new Map();
    [...(workspace.targetClassData?.classes || []), ...(workspace.classData.classes || []).filter((item) => terminalIds.has(item.id))]
      .forEach((item) => terminalsById.set(item.id, { ...item, type: 'middle' }));
    const instancesById = new Map((workspace.instanceData.instances || []).map((item) => [item.id, item]));
    const classes = [
      ...structural.map((item) => ({ ...item, type: recordType(item) })),
      ...terminalsById.values(),
      ...instancesById.values()
    ].map((item) => ({ ...item }));
    instancesById.forEach((_, id) => {
      const viewItem = classes.find((item) => item.id === id);
      if (viewItem) viewItem.type = 'class';
    });
    if (!hideOriginalMiddleClasses && !classes.some((item) => item.id === root.id)) classes.push(root);

    const syntheticMiddleId = hideOriginalMiddleClasses ? unclassifiedMiddleId : '';
    if (syntheticMiddleId && !classes.some((item) => item.id === syntheticMiddleId)) {
      classes.push({ id: syntheticMiddleId, label: '未分類', type: 'middle' });
    }
    const visibleIds = new Set(classes.map((item) => item.id));
    const relations = [];
    (workspace.classData.relations || []).forEach((relation) => {
      if (hiddenMiddleIds.has(relation.child)) return;
      let parent = relation.parent;
      if (hiddenMiddleIds.has(parent)) parent = visibleAncestor(parent, hiddenMiddleIds, sourceParents, root.id);
      if (visibleIds.has(relation.child) && visibleIds.has(parent)) relations.push({ ...relation, parent });
    });

    const assigned = new Set();
    (workspace.instanceClassData?.relations || []).forEach(({ instance, class: parent }) => {
      if (!instanceIds.has(instance)) return;
      let visibleParent = parent;
      if (syntheticMiddleId && parent === root.id) visibleParent = syntheticMiddleId;
      else if (hiddenMiddleIds.has(parent)) visibleParent = visibleAncestor(parent, hiddenMiddleIds, sourceParents, root.id);
      if (!visibleIds.has(visibleParent)) return;
      relations.push({ child: instance, parent: visibleParent, relation: 'subClassOf' });
      assigned.add(instance);
    });
    instancesById.forEach((_, id) => {
      if (!assigned.has(id)) relations.push({ child: id, parent: syntheticMiddleId || root.id, relation: 'subClassOf' });
    });

    return {
      ...workspace,
      classData: { ...(workspace.classData || {}), classes, relations },
      targetClassData: { ...(workspace.targetClassData || {}), classes: [] },
      // Shared editor helpers still read these original records for counts and detail dialogs.
      instanceData: workspace.instanceData,
      instanceClassData: workspace.instanceClassData,
      workspaceMeta: {
        ...(workspace.workspaceMeta || {}),
        instanceModeProjection: true,
        instanceModeSyntheticMiddleId: syntheticMiddleId
      }
    };
  };

  const fromView = (view) => {
    const originalTerminalIds = terminalIdsFor(canonical);
    const originalInstanceIds = instanceIdsFor(canonical);
    const hideOriginalMiddleClasses = isAddedDataset(canonical);
    const syntheticMiddleId = view.workspaceMeta?.instanceModeSyntheticMiddleId || '';
    const hiddenMiddleIds = new Set(hideOriginalMiddleClasses
      ? (canonical.classData.classes || []).filter((item) => !originalTerminalIds.has(item.id) && recordType(item) === 'middle').map((item) => item.id)
      : []);
    const isTerminalViewItem = (item) => item.type === 'middle' && item.id !== syntheticMiddleId;
    const terminals = [];
    const structural = [];
    (view.classData.classes || []).forEach((item) => {
      if (originalInstanceIds.has(item.id) || item.id === syntheticMiddleId) return;
      if (isTerminalViewItem(item)) terminals.push({ ...item, type: 'class' });
      else if (['top', 'middle'].includes(item.type)) structural.push({ ...item });
    });
    const hiddenMiddleClasses = [...(canonical.classData.classes || [])].filter((item) => hiddenMiddleIds.has(item.id));
    hiddenMiddleClasses.forEach((item) => {
      if (!structural.some((existing) => existing.id === item.id)) structural.push({ ...item });
    });
    const root = unclassifiedFor(canonical, structural);
    if (!structural.some((item) => item.id === root.id)) structural.push(root);
    const classIds = new Set([...structural, ...terminals].map((item) => item.id));
    const sourceRelations = canonical.classData.relations || [];
    const sourceParents = parentIndexFor(sourceRelations);
    const viewParents = parentIndexFor(view.classData.relations);
    const resolveVisibleAncestor = (id) => visibleAncestor(id, hiddenMiddleIds, sourceParents, root.id);
    const relations = [];

    if (hideOriginalMiddleClasses) {
      sourceRelations.forEach((relation) => {
        if (originalTerminalIds.has(relation.child) || originalInstanceIds.has(relation.child)) return;
        if (!hiddenMiddleIds.has(relation.child) && !hiddenMiddleIds.has(relation.parent)) return;
        const parent = classIds.has(relation.parent) ? relation.parent : root.id;
        relations.push({ ...relation, parent });
      });
    }
    (view.classData.relations || []).forEach((relation) => {
      if (originalInstanceIds.has(relation.child) || relation.child === syntheticMiddleId
        || !classIds.has(relation.child) || !classIds.has(relation.parent)
        || originalInstanceIds.has(relation.parent) || relation.parent === syntheticMiddleId) return;
      let parent = relation.parent;
      if (hideOriginalMiddleClasses && originalTerminalIds.has(relation.child)) {
        const originalParent = sourceParents.get(relation.child);
        if (originalParent && hiddenMiddleIds.has(originalParent) && resolveVisibleAncestor(originalParent) === parent) {
          parent = originalParent;
        }
      }
      if (!relations.some((existing) => existing.child === relation.child)) relations.push({ ...relation, parent });
    });

    const terminalById = new Set(terminals.map((item) => item.id));
    const invalidParent = relations.find((relation) => terminalById.has(relation.child) && terminalById.has(relation.parent));
    if (invalidParent) throw new Error('末端クラスを別の末端クラスの下へ移動できません。上位または中間クラスを移動先にしてください。');

    const knownClasses = [
      ...(canonical.classData.classes || []),
      ...(canonical.targetClassData?.classes || [])
    ];
    const classUri = knownClasses.map((item) => String(item.id || ''))
      .find((id) => /^https?:\/\//i.test(id) && /\/class\/[^/]+$/.test(id));
    const classIdPrefix = classUri
      ? classUri.slice(0, classUri.lastIndexOf('/') + 1)
      : 'https://kozaki-lab.jp/REFV-KG/class/';
    const existingIds = new Set(knownClasses.map((item) => item.id));
    const savedTerminalId = new Map(terminals
      .filter((item) => /^t_\d+$/.test(String(item.id)) && !existingIds.has(item.id))
      .map((item) => [item.id, `${classIdPrefix}${item.id}`]));
    const savedId = (id) => savedTerminalId.get(id) || id;

    const originalInstanceParents = new Map((canonical.instanceClassData?.relations || [])
      .map(({ instance, class: parent }) => [instance, parent]));
    const instanceClassRelations = [];
    const assignedInstances = new Set();
    const liveInstanceIds = new Set((view.classData.classes || [])
      .filter((item) => originalInstanceIds.has(item.id)).map((item) => item.id));
    (view.classData.relations || []).forEach(({ child, parent }) => {
      if (!liveInstanceIds.has(child) || assignedInstances.has(child)) return;
      if (parent === syntheticMiddleId) {
        const originalParent = originalInstanceParents.get(child);
        if (originalParent && originalParent === root.id) {
          instanceClassRelations.push({ instance: child, class: originalParent });
          assignedInstances.add(child);
        }
        return;
      }
      if (!classIds.has(parent)) return;
      const originalParent = originalInstanceParents.get(child);
      const canonicalParent = hideOriginalMiddleClasses && hiddenMiddleIds.has(originalParent)
        && resolveVisibleAncestor(originalParent) === parent ? originalParent : parent;
      instanceClassRelations.push({ instance: child, class: canonicalParent });
      assignedInstances.add(child);
    });

    const viewInstances = [...(view.classData.classes || [])].filter((item) => originalInstanceIds.has(item.id));
    const originalInstances = new Map((canonical.instanceData.instances || []).map((item) => [item.id, item]));
    const sourceInstances = viewInstances.map((item) => {
      const original = originalInstances.get(item.id);
      return original ? { ...original, label: item.label || '' } : item;
    });
    const workspaceMeta = { ...(canonical.workspaceMeta || {}) };
    delete workspaceMeta.instanceModeProjection;
    delete workspaceMeta.instanceModeSyntheticMiddleId;
    return {
      ...canonical,
      classData: {
        ...(canonical.classData || {}),
        classes: structural,
        relations: relations.map((relation) => ({ ...relation, child: savedId(relation.child), parent: savedId(relation.parent) }))
      },
      targetClassData: { ...(canonical.targetClassData || {}), classes: terminals.map((item) => ({ ...item, id: savedId(item.id) })) },
      instanceData: { ...(canonical.instanceData || {}), instances: sourceInstances },
      instanceClassData: {
        ...(canonical.instanceClassData || {}),
        relations: instanceClassRelations.map((relation) => ({ ...relation, class: savedId(relation.class) }))
      },
      workspaceMeta
    };
  };

  window.appData = toView(canonical);
  window.instanceModeAdapter = { toView, fromView };
  const save = window.dataWorkspace.save.bind(window.dataWorkspace);
  window.dataWorkspace.save = async (workspace, previousWorkspace, previousSelection) => {
    if (!workspace?.workspaceMeta?.instanceModeProjection) return save(workspace, previousWorkspace, previousSelection);
    const canonicalWorkspace = fromView(workspace);
    const canonicalPrevious = previousWorkspace?.workspaceMeta?.instanceModeProjection
      ? fromView(previousWorkspace) : previousWorkspace;
    const result = await save(canonicalWorkspace, canonicalPrevious, previousSelection);
    canonical = clone(canonicalWorkspace);
    return result;
  };
})();
