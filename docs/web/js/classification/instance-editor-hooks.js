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
  document.title = '末端クラス編集';
  const title = document.querySelector('.page-header h1');
  if (title) title.textContent = '末端クラス編集';
  const description = document.querySelector('.page-header .page-description');
  if (description) description.textContent = 'クラス階層の表示と操作を使って、インスタンスの所属クラスを編集します。';
  document.querySelectorAll('#select-visible-tree, #clear-visible-tree-selection').forEach((button) => {
    button.title = button.title.replaceAll('中間クラス', '末端クラス');
  });
  document.querySelectorAll('.held-kind-tab[data-held-kind="middle"]').forEach((button) => {
    button.firstChild.textContent = '末端クラス ';
  });
  document.querySelectorAll('.held-destination-tab[data-destination-kind="middle"]').forEach((button) => {
    button.textContent = '末端クラス';
  });
  document.querySelector('.held-kind-tabs')?.setAttribute('aria-label', '保持中の項目');
  const scopeSwitch = document.getElementById('ai-full-graph-scope');
  if (scopeSwitch) {
    scopeSwitch.setAttribute('aria-label', '全上位・末端クラスを参照');
    scopeSwitch.title = scopeSwitch.title.replaceAll('中間クラス', '末端クラス');
    const scopeLabel = scopeSwitch.querySelector('span:last-child');
    if (scopeLabel) scopeLabel.textContent = '全上位・末端クラスを参照';
  }
  document.getElementById('open-data-import')?.setAttribute('hidden', '');
  const jsonExport = document.getElementById('toggle-json-export');
  if (jsonExport) {
    jsonExport.checked = false;
    jsonExport.disabled = true;
    jsonExport.closest('label')?.setAttribute('hidden', '');
  }
})();
