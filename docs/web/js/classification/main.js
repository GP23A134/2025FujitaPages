(() => {
  const workspace = window.appData;
  if (!workspace?.classData || !workspace?.instanceData) return;
  const instanceBody = document.getElementById('classification-instance-rows');
  if (!instanceBody) return;

  const classRecords = new Map();
  [...(workspace.classData.classes || []), ...(workspace.targetClassData?.classes || [])].forEach((item) => {
    if (item?.id) {
      const isTarget = (workspace.targetClassData?.classes || []).some((target) => target.id === item.id);
      const type = ['top', 'middle', 'class'].includes(item.type) ? item.type : isTarget ? 'class' : window.getClassType?.(item) || 'class';
      classRecords.set(item.id, { ...item, type });
    }
  });
  workspace.classData.classes = [...classRecords.values()];
  workspace.targetClassData = { ...(workspace.targetClassData || {}), classes: [] };
  document.title = 'インスタンス分類';
  const PAGE_SIZE = 100;
  const UNCLASSIFIED_URI = 'https://kozaki-lab.jp/REFV-KG/class/t_0';
  const instanceIdNamespace = workspace.workspaceMeta?.idNamespaces?.instances || {};
  const displayId = (id) => {
    const value = String(id ?? '');
    const recordedSuffix = instanceIdNamespace.suffixes?.[value];
    if (recordedSuffix) return recordedSuffix;
    if (instanceIdNamespace.prefix && value.startsWith(instanceIdNamespace.prefix)) {
      return value.slice(instanceIdNamespace.prefix.length);
    }
    return value.split(/[/?#]/u).filter(Boolean).at(-1) || value;
  };
  const classes = workspace.classData.classes ||= [];
  const hierarchy = workspace.classData.relations ||= [];
  const classesById = new Map(classes.map((item) => [item.id, item]));
  const parentByChild = new Map(hierarchy.map(({ child, parent }) => [child, parent]));
  const instances = workspace.instanceData.instances ||= [];
  workspace.instanceClassData ||= { relations: [] };
  workspace.instanceClassData.relations ||= [];
  const classById = () => classesById;
  let root = classes.find((item) => item.type === 'top' && (item.label === '未分類' || String(item.id).split('/').pop() === 't_0'));
  if (!root) {
    root = { id: UNCLASSIFIED_URI, label: '未分類', type: 'top' };
    classes.push(root);
  }
  classesById.set(root.id, root);
  const rootId = root.id;
  const instancesWithMembership = new Set(workspace.instanceClassData.relations.map((relation) => relation.instance));
  instances.forEach(({ id }) => {
    if (id && !instancesWithMembership.has(id)) workspace.instanceClassData.relations.push({ instance: id, class: rootId });
  });
  let selectedIds = new Set();
  let selectedDestinationId = '';
  let page = 0;

  const instanceSearch = document.getElementById('classification-instance-search');
  const instanceFilter = document.getElementById('classification-instance-filter');
  const classSearch = document.getElementById('classification-class-search');
  const upperFilter = document.getElementById('classification-upper-filter');
  const classResults = document.getElementById('classification-class-results');
  const destinationLabel = document.getElementById('classification-destination');
  const assignButton = document.getElementById('classification-assign');
  const summary = document.getElementById('classification-summary');
  const status = document.getElementById('classification-status');
  const parentPicker = document.getElementById('classification-new-class-parent');
  const labelInput = document.getElementById('classification-new-class-label');
  const selectedIdSet = () => new Set(selectedIds);
  const selectedMembershipMap = () => {
    const map = new Map();
    (workspace.instanceClassData.relations || []).forEach(({ instance, class: classId }) => {
      if (!map.has(instance)) map.set(instance, classId);
    });
    return map;
  };
  const pathForClass = (item) => {
    if (!item) return '';
    if (item.type === 'top') return item.label || item.id;
    const parentId = parentByChild.get(item.id);
    const parent = classById().get(parentId);
    let upper = parent;
    const visited = new Set([item.id]);
    while (upper && upper.type !== 'top' && !visited.has(upper.id)) {
      visited.add(upper.id);
      const nextParentId = parentByChild.get(upper.id);
      upper = classById().get(nextParentId);
    }
    const upperLabel = upper?.label && upper.id !== rootId ? upper.label : '';
    return [upperLabel, item.label || item.id].filter(Boolean).join(' › ');
  };
  const upperIdForClass = (item) => {
    if (item?.type === 'top') return item.id;
    const byId = classById();
    let current = item;
    const seen = new Set();
    while (current && current.type !== 'top' && !seen.has(current.id)) {
      seen.add(current.id);
      const parentId = parentByChild.get(current.id);
      current = byId.get(parentId);
    }
    return current?.type === 'top' ? current.id : '';
  };
  const classDestinations = () => classes.filter((item) => item.type === 'class'
    || (item.type === 'top' && item.id !== rootId));
  const setStatus = (message, isError = false) => {
    status.textContent = message;
    status.classList.toggle('is-error', isError);
  };
  const save = async (before, description) => {
    await window.dataWorkspace.save(workspace, before, [...selectedIds]);
    window.__dataWorkspaceUndoAvailable = true;
    window.__dataWorkspaceRedoAvailable = false;
    setStatus(description);
  };
  const cloneWorkspace = () => JSON.parse(JSON.stringify(workspace));
  const filteredInstances = () => {
    const query = instanceSearch.value.trim().toLocaleLowerCase('ja-JP');
    const assigned = selectedMembershipMap();
    return instances.filter((item) => {
      const isUnclassified = assigned.get(item.id) === rootId;
      if (instanceFilter.value === 'unclassified' && !isUnclassified) return false;
      if (!query) return true;
      return `${item.label || ''}\n${item.id}\n${displayId(item.id)}`.toLocaleLowerCase('ja-JP').includes(query);
    }).sort((a, b) => String(a.label || '').localeCompare(String(b.label || ''), 'ja') || String(a.id).localeCompare(String(b.id)));
  };
  const renderInstances = () => {
    const list = filteredInstances();
    const pageCount = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    page = Math.min(page, pageCount - 1);
    const visible = list.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const membershipsByInstance = selectedMembershipMap();
    instanceBody.replaceChildren();
    visible.forEach((instance) => {
      const row = document.createElement('tr');
      const selectCell = document.createElement('td');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selectedIds.has(instance.id);
      checkbox.setAttribute('aria-label', `${instance.label || instance.id}を選択`);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedIds.add(instance.id);
        else selectedIds.delete(instance.id);
        renderInstances();
        renderSelectionState();
      });
      selectCell.append(checkbox);
      const labelCell = document.createElement('td');
      labelCell.textContent = instance.label || '(ラベルなし)';
      const idCell = document.createElement('td');
      idCell.textContent = displayId(instance.id);
      const membershipCell = document.createElement('td');
      const classItem = classById().get(membershipsByInstance.get(instance.id));
      membershipCell.textContent = classItem ? pathForClass(classItem) : '所属なし';
      row.append(selectCell, labelCell, idCell, membershipCell);
      instanceBody.append(row);
    });
    document.getElementById('classification-page-label').textContent = `${list.length.toLocaleString('ja-JP')}件中 ${list.length ? page * PAGE_SIZE + 1 : 0}〜${Math.min((page + 1) * PAGE_SIZE, list.length)}件（${page + 1}/${pageCount}ページ）`;
    document.getElementById('classification-page-previous').disabled = page === 0;
    document.getElementById('classification-page-next').disabled = page >= pageCount - 1;
    const unclassifiedCount = instances.filter((item) => membershipsByInstance.get(item.id) === rootId).length;
    summary.textContent = `全${instances.length.toLocaleString('ja-JP')}件・未分類${unclassifiedCount.toLocaleString('ja-JP')}件・選択${selectedIds.size.toLocaleString('ja-JP')}件`;
    renderSelectionState();
  };
  const renderSelectionState = () => {
    assignButton.disabled = selectedIds.size === 0 || !selectedDestinationId;
    const renameButton = document.getElementById('classification-rename-class');
    const target = classById().get(selectedDestinationId);
    renameButton.disabled = !target || target.id === rootId || !['top', 'class'].includes(target.type);
    document.getElementById('classification-select-page').textContent = 'このページを選択';
  };
  const renderDestinations = () => {
    const query = classSearch.value.trim().toLocaleLowerCase('ja-JP');
    const candidates = classDestinations().filter((item) => {
      if (upperFilter.value && upperIdForClass(item) !== upperFilter.value) return false;
      if (!query) return true;
      return `${item.label || ''}\n${item.id}\n${displayId(item.id)}\n${pathForClass(item)}`.toLocaleLowerCase('ja-JP').includes(query);
    }).sort((a, b) => pathForClass(a).localeCompare(pathForClass(b), 'ja') || String(a.id).localeCompare(String(b.id)));
    classResults.replaceChildren();
    candidates.slice(0, 100).forEach((item) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'classification-class-option';
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', String(item.id === selectedDestinationId));
      const label = document.createElement('strong');
      label.textContent = item.label || '(ラベルなし)';
      const path = document.createElement('span');
      path.textContent = pathForClass(item);
      const id = document.createElement('code');
      id.textContent = displayId(item.id);
      button.append(label, path, id);
      button.addEventListener('click', () => {
        selectedDestinationId = item.id;
        destinationLabel.textContent = `割り当て先: ${pathForClass(item)}（${displayId(item.id)}）`;
        renderDestinations();
        renderSelectionState();
      });
      classResults.append(button);
    });
    if (candidates.length > 100) {
      const note = document.createElement('p');
      note.textContent = `候補が${candidates.length.toLocaleString('ja-JP')}件あります。検索語を追加してください。`;
      classResults.append(note);
    } else if (!candidates.length) {
      const note = document.createElement('p');
      note.textContent = '一致するクラスはありません。末端クラスを作成できます。';
      classResults.append(note);
    }
  };
  const renderParentOptions = () => {
    const tops = classes.filter((item) => item.type === 'top').sort((a, b) => String(a.label).localeCompare(String(b.label), 'ja'));
    parentPicker.replaceChildren();
    tops.forEach((item) => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = `${item.label || '(ラベルなし)'}${item.id === rootId ? '（仮置き）' : ''}`;
      parentPicker.append(option);
    });
    upperFilter.replaceChildren();
    const allOption = document.createElement('option');
    allOption.value = '';
    allOption.textContent = 'すべての上位クラス';
    upperFilter.append(allOption);
    tops.forEach((item) => {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.label || displayId(item.id);
      upperFilter.append(option);
    });
  };
  const createClassId = (prefix) => {
    const pattern = new RegExp(`(?:^|/)${prefix}_(\\d+)$`);
    const maxId = classes.reduce((max, item) => {
      const match = String(item.id).match(pattern);
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0);
    const namespaceId = classes.map((item) => String(item.id)).find((value) => /(?:^|\/)(?:[tmc]_\d+|t_0)$/.test(value));
    const namespaceSlash = namespaceId?.lastIndexOf('/') ?? -1;
    const namespace = namespaceSlash >= 0 ? namespaceId.slice(0, namespaceSlash) : '';
    return namespace ? `${namespace}/${prefix}_${maxId + 1}` : `${prefix}_${maxId + 1}`;
  };

  document.getElementById('classification-select-page').addEventListener('click', () => {
    filteredInstances().slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).forEach(({ id }) => selectedIds.add(id));
    renderInstances();
  });
  document.getElementById('classification-clear-selection').addEventListener('click', () => {
    selectedIds.clear();
    renderInstances();
  });
  document.getElementById('classification-page-previous').addEventListener('click', () => { page -= 1; renderInstances(); });
  document.getElementById('classification-page-next').addEventListener('click', () => { page += 1; renderInstances(); });
  instanceSearch.addEventListener('input', () => { page = 0; renderInstances(); });
  instanceFilter.addEventListener('change', () => { page = 0; renderInstances(); });
  classSearch.addEventListener('input', renderDestinations);
  upperFilter.addEventListener('change', renderDestinations);
  assignButton.addEventListener('click', async () => {
    const destination = classById().get(selectedDestinationId);
    if (!destination || !selectedIds.size) return;
    const before = cloneWorkspace();
    const moving = selectedIdSet();
    workspace.instanceClassData.relations = (workspace.instanceClassData.relations || []).filter((relation) => !moving.has(relation.instance));
    moving.forEach((instance) => workspace.instanceClassData.relations.push({ instance, class: destination.id }));
    try {
      await save(before, `${moving.size.toLocaleString('ja-JP')}件を「${destination.label}」に分類しました。`);
      selectedIds.clear();
      renderInstances();
    } catch (error) {
      setStatus(error.message || '分類結果を保存できませんでした。', true);
    }
  });
  document.getElementById('classification-create-class-button').addEventListener('click', async () => {
    const label = labelInput.value.trim();
    const parentId = parentPicker.value;
    if (!label || !parentId) return setStatus('クラス名と上位クラスを指定してください。', true);
    const before = cloneWorkspace();
    const id = createClassId('c');
    classes.push({ id, label, type: 'class' });
    classesById.set(id, classes[classes.length - 1]);
    hierarchy.push({ child: id, parent: parentId, relation: 'subClassOf' });
    parentByChild.set(id, parentId);
    selectedDestinationId = id;
    labelInput.value = '';
    renderParentOptions();
    renderDestinations();
    destinationLabel.textContent = `割り当て先: ${pathForClass(classById().get(id))}（${id}）`;
    try {
      await save(before, `末端クラス「${label}」を作成しました。`);
      renderInstances();
    } catch (error) {
      setStatus(error.message || 'クラスを保存できませんでした。', true);
    }
  });
  document.getElementById('classification-create-upper-button').addEventListener('click', async () => {
    const input = document.getElementById('classification-new-upper-label');
    const label = input.value.trim();
    if (!label) return setStatus('上位クラス名を入力してください。', true);
    const before = cloneWorkspace();
    const id = createClassId('t');
    const upper = { id, label, type: 'top' };
    classes.push(upper);
    classesById.set(id, upper);
    selectedDestinationId = id;
    input.value = '';
    renderParentOptions();
    renderDestinations();
    destinationLabel.textContent = `割り当て先: ${label}（${id}）`;
    try {
      await save(before, `上位クラス「${label}」を作成しました。`);
      renderInstances();
    } catch (error) {
      setStatus(error.message || '上位クラスを保存できませんでした。', true);
    }
  });
  document.getElementById('classification-rename-class').addEventListener('click', async () => {
    const target = classById().get(selectedDestinationId);
    if (!target || target.id === rootId || !['top', 'class'].includes(target.type)) return;
    const kind = target.type === 'top' ? '上位クラス' : '末端クラス';
    const nextLabel = window.prompt(`新しい${kind}名を入力してください。`, target.label || '');
    if (nextLabel == null || !nextLabel.trim() || nextLabel.trim() === target.label) return;
    const before = cloneWorkspace();
    target.label = nextLabel.trim();
    renderDestinations();
    renderInstances();
    try {
      await save(before, `${kind}名を「${target.label}」に変更しました。`);
    } catch (error) {
      setStatus(error.message || 'クラス名を保存できませんでした。', true);
    }
  });

  renderParentOptions();
  renderDestinations();
  renderInstances();
})();
