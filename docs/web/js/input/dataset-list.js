(() => {
  const status = document.getElementById('dataset-status');
  const savedList = document.getElementById('saved-dataset-list');
  const empty = document.getElementById('empty-datasets');
  const listView = document.getElementById('dataset-list-view');
  const uploadView = document.getElementById('upload-view');
  const hasHierarchyData = (workspace) => [
    ...(workspace?.classData?.classes || []),
    ...(workspace?.targetClassData?.classes || [])
  ].some((item) => !(item.type === 'top' && (String(item.id || '').split('/').pop() === 't_0' || item.label === '未分類')));
  const setMode = (mode) => {
    const uploadMode = mode === 'upload';
    listView.hidden = uploadMode;
    uploadView.hidden = !uploadMode;
    document.title = uploadMode ? 'データ追加・アップロード' : 'データ一覧';
    const params = new URLSearchParams(window.location.search);
    if (uploadMode) params.set('mode', 'upload');
    else {
      params.delete('mode');
      params.delete('convert');
      params.delete('next');
    }
    history.replaceState(null, '', `index.html${params.size ? `?${params}` : ''}`);
  };
  const exportWorkspace = (workspace) => {
    const knownClasses = [
      ...(workspace.classData?.classes || []),
      ...(workspace.targetClassData?.classes || [])
    ];
    const uriId = knownClasses.map((item) => String(item.id || ''))
      .find((id) => /^https?:\/\//i.test(id) && /\/class\/[^/]+$/.test(id));
    const prefix = uriId ? uriId.slice(0, uriId.lastIndexOf('/') + 1) : 'https://kozaki-lab.jp/REFV-KG/class/';
    const ids = new Map(knownClasses
      .filter((item) => /^t_\d+$/.test(String(item.id)))
      .map((item) => [item.id, `${prefix}${item.id}`]));
    const savedId = (id) => ids.get(id) || id;
    const shortToFullInstanceIds = workspace.workspaceMeta?.idNamespaces?.instances?.shortToFull || {};
    const savedInstanceId = (id) => shortToFullInstanceIds[id] || id;
    const { instances: _instanceNamespace, ...remainingNamespaces } = workspace.workspaceMeta?.idNamespaces || {};
    const workspaceMeta = workspace.workspaceMeta ? {
      ...workspace.workspaceMeta,
      idNamespaces: Object.keys(remainingNamespaces).length ? remainingNamespaces : undefined
    } : workspace.workspaceMeta;
    return {
      ...workspace,
      workspaceMeta,
      classData: workspace.classData ? {
        ...workspace.classData,
        classes: (workspace.classData.classes || []).map((item) => ({ ...item, id: savedId(item.id) })),
        relations: (workspace.classData.relations || []).map((item) => ({ ...item, child: savedId(item.child), parent: savedId(item.parent) }))
      } : workspace.classData,
      targetClassData: workspace.targetClassData ? {
        ...workspace.targetClassData,
        classes: (workspace.targetClassData.classes || []).map((item) => ({ ...item, id: savedId(item.id) }))
      } : workspace.targetClassData,
      instanceData: workspace.instanceData ? {
        ...workspace.instanceData,
        instances: (workspace.instanceData.instances || []).map((item) => ({ ...item, id: savedInstanceId(item.id) }))
      } : workspace.instanceData,
      instanceClassData: workspace.instanceClassData ? {
        ...workspace.instanceClassData,
        relations: (workspace.instanceClassData.relations || []).map((item) => ({ ...item, instance: savedInstanceId(item.instance), class: savedId(item.class) }))
      } : workspace.instanceClassData
    };
  };
  const downloadWorkspace = (name, workspace) => {
    const blob = new Blob([`${JSON.stringify(exportWorkspace(workspace), null, 2)}\n`], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${String(name || 'dataset').replace(/[\\/:*?"<>|]/g, '_')}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  window.inputAppShowList = () => { setMode('list'); render(); };
  window.inputAppShowUpload = () => setMode('upload');
  const renderTable = (host, rows) => {
    if (!rows.length) {
      host.replaceChildren();
      return;
    }
    const wrapper = document.createElement('div');
    wrapper.className = 'dataset-table-scroll';
    const table = document.createElement('table');
    table.className = 'dataset-table';
    const headings = ['データ名', '種類', '件数', '更新', '操作'];
    const head = document.createElement('thead');
    const headerRow = document.createElement('tr');
    headings.forEach((label) => {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = label;
      headerRow.append(cell);
    });
    head.append(headerRow);
    const body = document.createElement('tbody');
    rows.forEach((row) => {
      const tr = document.createElement('tr');
      [row.name, row.kind, row.counts, row.updated].forEach((value) => {
        const cell = document.createElement('td');
        cell.textContent = value;
        tr.append(cell);
      });
      const actions = document.createElement('td');
      const links = document.createElement('div');
      links.className = 'dataset-actions';
      row.actions.forEach(({ href, label, secondary, deleteId, saveId, disabledReason }) => {
        if (disabledReason) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'unavailable';
          button.textContent = label;
          button.disabled = true;
          button.title = disabledReason;
          button.setAttribute('aria-label', `${label}。${disabledReason}`);
          links.append(button);
          return;
        }
        if (deleteId) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'danger';
          button.textContent = label;
          button.addEventListener('click', async () => {
            if (!window.confirm(`「${row.name}」をIndexedDBから削除しますか？`)) return;
            button.disabled = true;
            try {
              await window.dataWorkspace.deleteDataset(deleteId);
              await render();
            } catch (error) {
              status.textContent = error.message || 'データを削除できませんでした。';
              status.classList.add('is-error');
              button.disabled = false;
            }
          });
          links.append(button);
          return;
        }
        if (saveId) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'save-dataset';
          button.textContent = label;
          button.title = '正式IDに変換したJSONを保存';
          button.addEventListener('click', async () => {
            button.disabled = true;
            try {
              const stored = await window.dataWorkspace.getDataset(saveId);
              const workspace = stored?.workspace || stored;
              if (!workspace?.classData || !workspace?.instanceData) throw new Error('保存するデータを読み込めません。');
              downloadWorkspace(row.name, workspace);
              status.textContent = `「${row.name}」をJSONで保存しました。`;
              status.classList.remove('is-error');
            } catch (error) {
              status.textContent = error.message || 'データを保存できませんでした。';
              status.classList.add('is-error');
            } finally {
              button.disabled = false;
            }
          });
          links.append(button);
          return;
        }
        const link = document.createElement('a');
        link.href = href;
        link.textContent = label;
        if (secondary) link.className = 'secondary';
        links.append(link);
      });
      actions.append(links);
      tr.append(actions);
      body.append(tr);
    });
    table.append(head, body);
    wrapper.append(table);
    host.replaceChildren(wrapper);
  };
  const render = async () => {
    try {
      const [classResponse, instanceResponse, datasets] = await Promise.all([
        fetch('web/data/generated/class-data.json', { cache: 'no-cache' }),
        fetch('web/data/generated/instance-data.json', { cache: 'no-cache' }),
        window.dataWorkspace.listDatasets()
      ]);
      const builtinList = document.getElementById('builtin-dataset-list');
      builtinList.replaceChildren();
      if (classResponse.ok && instanceResponse.ok) {
        const [classFile, instanceFile] = await Promise.all([classResponse.json(), instanceResponse.json()]);
        const classes = classFile.classData?.classes || [];
        const instances = instanceFile.instanceData?.instances || [];
        const memberships = instanceFile.instanceClassData?.relations || [];
        const hierarchyAvailable = hasHierarchyData({
          classData: classFile.classData,
          targetClassData: classFile.targetClassData || instanceFile.targetClassData
        });
        renderTable(builtinList, [{
          name: '現在のWebデータ',
          kind: 'プログラム内',
          counts: `${instances.length.toLocaleString('ja-JP')} インスタンス / ${classes.length.toLocaleString('ja-JP')} クラス / ${memberships.length.toLocaleString('ja-JP')} 所属`,
          updated: 'プログラム内データ',
          actions: [
            { label: '末端クラス編集', disabledReason: 'プログラム内の元データでは末端クラス編集モードを利用できません。' },
            hierarchyAvailable
              ? { href: 'edit.html?mode=hierarchy&source=program', label: 'クラス階層編集', secondary: true }
              : { label: 'クラス階層編集', secondary: true, disabledReason: '編集できるクラス階層がありません。' },
            { href: 'browse.html?source=program', label: '閲覧', secondary: true }
          ]
        }]);
      } else {
        builtinList.textContent = 'プログラム内のデータを読み込めません。';
      }
      datasets.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
      const savedRows = await Promise.all(datasets.map(async (dataset) => {
        const stored = await window.dataWorkspace.getDataset(dataset.id);
        const workspace = stored?.workspace || stored;
        const hierarchyAvailable = hasHierarchyData(workspace);
        const when = dataset.updatedAt ? new Date(dataset.updatedAt).toLocaleString('ja-JP') : new Date(dataset.createdAt).toLocaleString('ja-JP');
        const hierarchyHref = `edit.html?datasetId=${encodeURIComponent(dataset.id)}&mode=hierarchy`;
        const instanceHref = `edit.html?mode=instance&datasetId=${encodeURIComponent(dataset.id)}`;
        const preferredHierarchy = dataset.preferredMode === 'hierarchy' && hierarchyAvailable;
        return {
          name: dataset.name,
          kind: dataset.fileName || 'アップロードデータ',
          counts: `${Number(dataset.instanceCount || 0).toLocaleString('ja-JP')} インスタンス / ${Number(dataset.classCount || 0).toLocaleString('ja-JP')} クラス`,
          updated: when,
          actions: [
            { href: preferredHierarchy ? hierarchyHref : instanceHref, label: preferredHierarchy ? 'クラス階層編集' : '末端クラス編集' },
            hierarchyAvailable
              ? { href: preferredHierarchy ? instanceHref : hierarchyHref, label: preferredHierarchy ? '末端クラス編集' : 'クラス階層編集', secondary: true }
              : { label: 'クラス階層編集', secondary: true, disabledReason: '編集できるクラス階層がありません。' },
            { href: `browse.html?datasetId=${encodeURIComponent(dataset.id)}`, label: '閲覧', secondary: true },
            { saveId: dataset.id, label: '保存' },
            { deleteId: dataset.id, label: '削除' }
          ]
        };
      }));
      renderTable(savedList, savedRows);
      empty.hidden = datasets.length > 0;
      const params = new URLSearchParams(window.location.search);
      status.textContent = params.has('instance-mode-unavailable')
        ? 'プログラム内の元データでは末端クラス編集モードを利用できません。'
        : params.has('hierarchy-mode-unavailable')
          ? 'このデータには編集できるクラス階層がないため、クラス階層編集モードを利用できません。'
          : 'データ一覧を読み込みました。';
      status.classList.remove('is-error');
    } catch (error) {
      status.textContent = error.message || 'データ一覧を読み込めませんでした。';
      status.classList.add('is-error');
    }
  };
  document.getElementById('show-upload-mode').addEventListener('click', () => setMode('upload'));
  document.getElementById('show-list-mode').addEventListener('click', () => window.inputAppShowList());
  const params = new URLSearchParams(window.location.search);
  setMode(params.get('mode') === 'upload' || params.get('convert') === '1' ? 'upload' : 'list');
  render();
})();
