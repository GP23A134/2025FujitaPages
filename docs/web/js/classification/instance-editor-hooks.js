(() => {
  if (window.appMode !== 'instance') return;
  const allocateId = window.allocateTemporaryClassId;
  if (typeof allocateId === 'function') {
    window.allocateTemporaryClassId = (type) => {
      if (type !== 'middle') return allocateId(type);
      const serial = (window.appData.classData.classes || []).reduce((maximum, item) => {
        const match = String(item.id).split('/').pop().match(/^(?:new-)?c_0*(\d+)$/);
        return match ? Math.max(maximum, Number(match[1])) : maximum;
      }, 0) + 1;
      return `new-c_${serial}`;
    };
  }
  const labelConflict = window.hasClassLabelConflict;
  if (typeof labelConflict === 'function') window.hasClassLabelConflict = () => false;
  document.title = 'インスタンス編集';
  const title = document.querySelector('.page-header h1');
  if (title) title.textContent = 'インスタンス編集';
  const description = document.querySelector('.page-header .page-description');
  if (description) description.textContent = 'クラス階層の表示と操作を使って、インスタンスの所属クラスを編集します。';
  document.getElementById('open-data-import')?.setAttribute('hidden', '');
  const jsonExport = document.getElementById('toggle-json-export');
  if (jsonExport) {
    jsonExport.checked = false;
    jsonExport.disabled = true;
    jsonExport.closest('label')?.setAttribute('hidden', '');
  }
})();
