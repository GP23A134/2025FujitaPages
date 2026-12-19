// Run page scripts in document order only after converter output has been restored.
document.addEventListener('DOMContentLoaded', async () => {
  const requestedMode = new URLSearchParams(window.location.search).get('mode');
  const hasEditableHierarchy = (workspace) => [
    ...(workspace?.classData?.classes || []),
    ...(workspace?.targetClassData?.classes || [])
  ].some((item) => !(item.type === 'top'
    && (String(item.id || '').split('/').pop() === 't_0' || item.label === '未分類')));
  const pageMode = document.body.dataset.mode === 'browse'
    ? 'browse'
    : requestedMode === 'hierarchy' ? 'hierarchy' : requestedMode === 'instance' ? 'instance' : 'classification';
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
      const params = new URLSearchParams(window.location.search);
      const selectedDatasetId = params.get('datasetId');
      const programData = window.appData?.classData && window.appData?.instanceData ? window.appData : null;
      let workspace;
      if (selectedDatasetId) workspace = await window.dataWorkspace.activateDataset(selectedDatasetId);
      else if (params.get('source') === 'program') workspace = await window.dataWorkspace.openProgramWorkspace(programData);
      else workspace = await window.dataWorkspace.restore()
        || await window.dataWorkspace.restoreDefault()
        || await window.dataWorkspace.openProgramWorkspace(programData);
      if (!workspace) {
        window.location.replace('index.html');
        return;
      }
      if (pageMode === 'instance' && workspace.workspaceMeta?.kind === 'program') {
        window.location.replace('index.html?instance-mode-unavailable=program');
        return;
      }
      if (pageMode === 'hierarchy' && !hasEditableHierarchy(workspace)) {
        window.location.replace('index.html?hierarchy-mode-unavailable=1');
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
