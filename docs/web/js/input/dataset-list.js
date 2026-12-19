(() => {
  const status = document.getElementById('dataset-status');
  const savedList = document.getElementById('saved-dataset-list');
  const empty = document.getElementById('empty-datasets');
  const listView = document.getElementById('dataset-list-view');
  const uploadView = document.getElementById('upload-view');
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
      row.actions.forEach(({ href, label, secondary, deleteId }) => {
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
        renderTable(builtinList, [{
          name: '現在のWebデータ',
          kind: 'プログラム内',
          counts: `${instances.length.toLocaleString('ja-JP')} インスタンス / ${classes.length.toLocaleString('ja-JP')} クラス / ${memberships.length.toLocaleString('ja-JP')} 所属`,
          updated: 'プログラム内データ',
          actions: [
            { href: 'edit.html?mode=instance&source=program', label: 'インスタンス編集' },
            { href: 'edit.html?mode=hierarchy&source=program', label: 'クラス階層編集', secondary: true },
            { href: 'browse.html?source=program', label: '閲覧', secondary: true }
          ]
        }]);
      } else {
        builtinList.textContent = 'プログラム内のデータを読み込めません。';
      }
      datasets.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
      const savedRows = datasets.map((dataset) => {
        const when = dataset.updatedAt ? new Date(dataset.updatedAt).toLocaleString('ja-JP') : new Date(dataset.createdAt).toLocaleString('ja-JP');
        const hierarchyHref = `edit.html?datasetId=${encodeURIComponent(dataset.id)}&mode=hierarchy`;
        const instanceHref = `edit.html?mode=instance&datasetId=${encodeURIComponent(dataset.id)}`;
        const preferredHierarchy = dataset.preferredMode === 'hierarchy';
        return {
          name: dataset.name,
          kind: dataset.fileName || 'アップロードデータ',
          counts: `${Number(dataset.instanceCount || 0).toLocaleString('ja-JP')} インスタンス / ${Number(dataset.classCount || 0).toLocaleString('ja-JP')} クラス`,
          updated: when,
          actions: [
            { href: preferredHierarchy ? hierarchyHref : instanceHref, label: preferredHierarchy ? 'クラス階層編集' : 'インスタンス編集' },
            { href: preferredHierarchy ? instanceHref : hierarchyHref, label: preferredHierarchy ? 'インスタンス編集' : 'クラス階層編集', secondary: true },
            { href: `browse.html?datasetId=${encodeURIComponent(dataset.id)}`, label: '閲覧', secondary: true },
            { deleteId: dataset.id, label: '削除' }
          ]
        };
      });
      renderTable(savedList, savedRows);
      empty.hidden = datasets.length > 0;
      status.textContent = 'データ一覧を読み込みました。';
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
