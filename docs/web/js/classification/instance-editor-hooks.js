(() => {
  if (window.appMode !== 'instance') return;
  const allocateId = window.allocateTemporaryClassId;
  if (typeof allocateId === 'function') {
    window.allocateTemporaryClassId = (type) => {
      if (type !== 'middle') return allocateId(type);
      const serial = (window.appData.classData.classes || []).reduce((maximum, item) => {
        const match = String(item.id).split('/').pop().match(/^(?:new-)?t_0*(\d+)$/);
        return match ? Math.max(maximum, Number(match[1])) : maximum;
      }, 0) + 1;
      return `t_${serial}`;
    };
  }
  const labelConflict = window.hasClassLabelConflict;
  if (typeof labelConflict === 'function') window.hasClassLabelConflict = () => false;
  document.title = 'インスタンス分類';
  const title = document.querySelector('.page-header h1');
  if (title) title.textContent = 'インスタンス分類';
  const description = document.querySelector('.page-header .page-description');
  if (description) description.textContent = 'トップ・クラス・インスタンスの階層を使って、インスタンスの所属を編集します。';
  document.querySelectorAll('#select-visible-tree, #clear-visible-tree-selection').forEach((button) => {
    button.title = button.title.replaceAll('中間クラス', 'クラス').replaceAll('上位クラス', 'トップ');
  });
  document.querySelectorAll('.held-kind-tab[data-held-kind="middle"]').forEach((button) => {
    button.firstChild.textContent = 'クラス ';
  });
  document.querySelectorAll('.held-destination-tab[data-destination-kind="middle"]').forEach((button) => {
    button.textContent = 'クラス';
  });
  document.querySelector('.held-kind-tabs')?.setAttribute('aria-label', '保持中の項目');
  const scopeSwitch = document.getElementById('ai-full-graph-scope');
  if (scopeSwitch) {
    scopeSwitch.setAttribute('aria-label', '全トップ・クラスを参照');
    scopeSwitch.title = scopeSwitch.title.replaceAll('中間クラス', 'クラス').replaceAll('末端クラス', 'クラス').replaceAll('上位クラス', 'トップ');
    const scopeLabel = scopeSwitch.querySelector('span:last-child');
    if (scopeLabel) scopeLabel.textContent = '全トップ・クラスを参照';
  }
  document.getElementById('open-data-import')?.setAttribute('hidden', '');
  const jsonExport = document.getElementById('toggle-json-export');
  if (jsonExport) {
    jsonExport.checked = false;
    jsonExport.disabled = true;
    jsonExport.closest('label')?.setAttribute('hidden', '');
  }
})();
