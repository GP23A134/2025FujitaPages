(() => {
  if (window.appMode !== 'instance' || !window.appData?.classData || !window.appData?.instanceData) return;

  const clone = (value) => JSON.parse(JSON.stringify(value));
  let canonical = clone(window.appData);
  const recordType = (item) => window.getClassType(item);
  const terminalIdsFor = (workspace) => new Set([
    ...(workspace.targetClassData?.classes || []).map((item) => item.id),
    ...(workspace.classData.classes || []).filter((item) => recordType(item) === 'class').map((item) => item.id)
  ]);
  const instanceIdsFor = (workspace) => new Set((workspace.instanceData?.instances || []).map((item) => item.id));
  const unclassifiedFor = (workspace, classes) => classes.find((item) => recordType(item) === 'top' && item.label === '未分類')
    || { id: 'https://kozaki-lab.jp/REFV-KG/class/t_0', label: '未分類', type: 'top' };

  const toView = (workspace) => {
    const terminalIds = terminalIdsFor(workspace);
    const instanceIds = instanceIdsFor(workspace);
    const structural = (workspace.classData.classes || []).filter((item) => !terminalIds.has(item.id));
    const terminalsById = new Map();
    [...(workspace.targetClassData?.classes || []), ...(workspace.classData.classes || []).filter((item) => terminalIds.has(item.id))]
      .forEach((item) => terminalsById.set(item.id, { ...item, type: 'middle' }));
    const instancesById = new Map((workspace.instanceData.instances || []).map((item) => [item.id, item]));
    const classes = [
      ...structural.map((item) => ({ ...item, type: recordType(item) })),
      ...terminalsById.values(),
      ...instancesById.values()].map((item) => ({ ...item }));
    instancesById.forEach((instance, id) => {
      const viewItem = classes.find((item) => item.id === id);
      if (viewItem) viewItem.type = 'class';
    });
    const relations = (workspace.classData.relations || []).map((item) => ({ ...item }));
    const assigned = new Set();
    (workspace.instanceClassData?.relations || []).forEach(({ instance, class: parent }) => {
      if (!instanceIds.has(instance) || !classes.some((item) => item.id === parent)) return;
      relations.push({ child: instance, parent, relation: 'subClassOf' });
      assigned.add(instance);
    });
    const root = unclassifiedFor(workspace, classes);
    if (!classes.some((item) => item.id === root.id)) classes.push(root);
    instancesById.forEach((_, id) => {
      if (!assigned.has(id)) relations.push({ child: id, parent: root.id, relation: 'subClassOf' });
    });
    return {
      ...workspace,
      classData: { ...(workspace.classData || {}), classes, relations },
      targetClassData: { ...(workspace.targetClassData || {}), classes: [] },
      // Shared editor helpers still read these original records for counts and detail dialogs.
      // Their parent IDs remain stable while the visible hierarchy is projected.
      instanceData: workspace.instanceData,
      instanceClassData: workspace.instanceClassData,
      workspaceMeta: { ...(workspace.workspaceMeta || {}), instanceModeProjection: true }
    };
  };

  const fromView = (view) => {
    const originalTerminalIds = terminalIdsFor(canonical);
    const originalInstanceIds = instanceIdsFor(canonical);
    const viewById = new Map((view.classData.classes || []).map((item) => [item.id, item]));
    const isTerminalViewItem = (item) => item.type === 'middle'
      && (originalTerminalIds.has(item.id) || /(?:^|\/)new-c_\d+$/.test(String(item.id)));
    const terminals = [];
    const structural = [];
    (view.classData.classes || []).forEach((item) => {
      if (originalInstanceIds.has(item.id)) return;
      if (isTerminalViewItem(item)) terminals.push({ ...item, type: 'class' });
      else if (['top', 'middle'].includes(item.type)) structural.push({ ...item });
    });
    const classIds = new Set([...structural, ...terminals].map((item) => item.id));
    const relations = (view.classData.relations || []).filter((relation) =>
      !originalInstanceIds.has(relation.child)
      && classIds.has(relation.child)
      && classIds.has(relation.parent)
      && !originalInstanceIds.has(relation.parent)
    ).map((item) => ({ ...item }));
    const terminalById = new Set(terminals.map((item) => item.id));
    const invalidParent = relations.find((relation) => terminalById.has(relation.child) && terminalById.has(relation.parent));
    if (invalidParent) throw new Error('末端クラスを別の末端クラスの下へ移動できません。上位または中間クラスを移動先にしてください。');

    const instanceClassRelations = [];
    const assignedInstances = new Set();
    const liveInstanceIds = new Set((view.classData.classes || [])
      .filter((item) => originalInstanceIds.has(item.id)).map((item) => item.id));
    (view.classData.relations || []).forEach(({ child, parent }) => {
      if (!liveInstanceIds.has(child) || !classIds.has(parent) || assignedInstances.has(child)) return;
      instanceClassRelations.push({ instance: child, class: parent });
      assignedInstances.add(child);
    });
    const root = unclassifiedFor(canonical, structural);
    if (!classIds.has(root.id)) structural.push(root);
    liveInstanceIds.forEach((id) => {
      if (!assignedInstances.has(id)) instanceClassRelations.push({ instance: id, class: root.id });
    });
    const viewInstances = [...viewById.values()].filter((item) => originalInstanceIds.has(item.id));
    const sourceInstances = new Map(viewInstances.map((item) => {
      const original = (canonical.instanceData.instances || []).find((instance) => instance.id === item.id);
      return [item.id, original ? { ...original, label: item.label || '' } : item];
    }));
    const workspaceMeta = { ...(canonical.workspaceMeta || {}) };
    delete workspaceMeta.instanceModeProjection;
    return {
      ...canonical,
      classData: { ...(canonical.classData || {}), classes: structural, relations },
      targetClassData: { ...(canonical.targetClassData || {}), classes: terminals },
      instanceData: { ...(canonical.instanceData || {}), instances: [...sourceInstances.values()] },
      instanceClassData: { ...(canonical.instanceClassData || {}), relations: instanceClassRelations },
      workspaceMeta
    };
  };

  const currentView = toView(canonical);
  window.appData = currentView;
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
