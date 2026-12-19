(() => {
  const status = document.getElementById('dataset-status');
  const savedList = document.getElementById('saved-dataset-list');
  const empty = document.getElementById('empty-datasets');
  const makeCard = ({ name, detail, editHref, browseHref }) => {
    const card = document.createElement('article');
    card.className = 'dataset-card';
    const info = document.createElement('div');
    const heading = document.createElement('h3');
    heading.textContent = name;
    const description = document.createElement('p');
    description.textContent = detail;
    info.append(heading, description);
    const actions = document.createElement('div');
    actions.className = 'dataset-actions';
    [[editHref, '編集・分類', false], [browseHref, '閲覧', true]].forEach(([href, label, secondary]) => {
      const link = document.createElement('a');
      link.href = href;
      link.textContent = label;
      if (secondary) link.className = 'secondary';
      actions.append(link);
    });
    card.append(info, actions);
    return card;
  };
  const render = async () => {
    try {
      const [classResponse, instanceResponse, datasets] = await Promise.all([
        fetch('web/data/generated/class-data.json', { cache: 'no-cache' }),
        fetch('web/data/generated/instance-data.json', { cache: 'no-cache' }),
        window.dataWorkspace.listDatasets()
      ]);
      const builtinList = document.getElementById('builtin-dataset-list');
      if (classResponse.ok && instanceResponse.ok) {
        const [classFile, instanceFile] = await Promise.all([classResponse.json(), instanceResponse.json()]);
        const classes = classFile.classData?.classes || [];
        const instances = instanceFile.instanceData?.instances || [];
        const memberships = instanceFile.instanceClassData?.relations || [];
        builtinList.append(makeCard({
          name: '現在のWebデータ',
          detail: `プログラム内のデータ · ${instances.length.toLocaleString('ja-JP')}インスタンス / ${classes.length.toLocaleString('ja-JP')}クラス / ${memberships.length.toLocaleString('ja-JP')}所属`,
          editHref: 'upload.html?convert=1',
          browseHref: 'upload.html?convert=1&next=browse.html'
        }));
      } else {
        builtinList.textContent = 'プログラム内のデータを読み込めません。';
      }
      savedList.replaceChildren();
      datasets.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
      datasets.forEach((dataset) => {
        const when = dataset.updatedAt ? new Date(dataset.updatedAt).toLocaleString('ja-JP') : new Date(dataset.createdAt).toLocaleString('ja-JP');
        const detail = `${dataset.fileName || 'アップロードデータ'} · ${Number(dataset.instanceCount || 0).toLocaleString('ja-JP')}インスタンス / ${Number(dataset.classCount || 0).toLocaleString('ja-JP')}クラス · 更新 ${when}`;
        savedList.append(makeCard({
          name: dataset.name,
          detail,
          editHref: `edit.html?datasetId=${encodeURIComponent(dataset.id)}`,
          browseHref: `browse.html?datasetId=${encodeURIComponent(dataset.id)}`
        }));
      });
      empty.hidden = datasets.length > 0;
      status.textContent = 'データ一覧を読み込みました。';
      status.classList.remove('is-error');
    } catch (error) {
      status.textContent = error.message || 'データ一覧を読み込めませんでした。';
      status.classList.add('is-error');
    }
  };
  render();
})();
