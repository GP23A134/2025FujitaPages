// Run page scripts in document order only after converter output has been restored.
document.addEventListener('DOMContentLoaded', async () => {
  const pageMode = document.body.dataset.mode === 'browse'
    ? 'browse'
    : new URLSearchParams(window.location.search).get('mode') === 'hierarchy' ? 'hierarchy' : 'classification';
  window.appMode = pageMode;
  document.body.dataset.appMode = pageMode;
  const scripts = [...document.querySelectorAll('script[data-app-script]')]
    .filter((placeholder) => !placeholder.dataset.appMode || placeholder.dataset.appMode === pageMode);
  for (const placeholder of scripts) {
    const script = document.createElement('script');
    script.src = placeholder.dataset.appScript;
    if (placeholder.dataset.appType) script.type = placeholder.dataset.appType;
    script.async = false;
    await new Promise((resolve, reject) => {
      script.onload = resolve;
      script.onerror = () => reject(new Error(`スクリプトを読み込めません: ${script.src}`));
      placeholder.replaceWith(script);
    });
    if (script.src.includes('/shared/data-workspace.js')) {
      await window.dataWorkspace.beginSession();
      window.addEventListener('pagehide', () => window.dataWorkspace.releaseSession(), { once: true });
      const selectedDatasetId = new URLSearchParams(window.location.search).get('datasetId');
      const workspace = selectedDatasetId
        ? await window.dataWorkspace.activateDataset(selectedDatasetId)
        : await window.dataWorkspace.restore() || await window.dataWorkspace.restoreDefault();
      if (!workspace) {
        const nextPage = document.body.dataset.mode === 'edit'
          ? pageMode === 'hierarchy' ? 'edit.html?mode=hierarchy' : 'edit.html'
          : 'browse.html';
        window.location.replace(`upload.html?next=${encodeURIComponent(nextPage)}&convert=1`);
        return;
      }
      window.appData = workspace;
      window.normalizeAppClassTypes?.(window.appData);
      window.__workspaceSelectionToRestore = document.body.dataset.mode === 'edit'
        ? await window.dataWorkspace.takeSelectionToRestore()
        : null;
      window.__dataWorkspaceUndoAvailable = await window.dataWorkspace.hasUndo();
      window.__dataWorkspaceRedoAvailable = await window.dataWorkspace.hasRedo();
    }
  }
});
