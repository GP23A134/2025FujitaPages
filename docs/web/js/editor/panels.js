// 編集画面の保持パネル、選択状態、クラス移動操作を扱う。編集状態と共通操作関数は state.js で定義する。
// ツリーと保持中パネルの描画
// ============================================================
function findTargetClasses(searchType, query) {
  return window.findTargetMatches(data, searchType, query, 'AND');
}
function renameClass(item) {
  const nextLabel = window.prompt('新しいクラス名を入力してください。', item.label);
  if (!nextLabel || !nextLabel.trim() || nextLabel.trim() === item.label) return;
  if (hasClassLabelConflict(classKind(item), nextLabel, item.id)) {
    logEditAction(classLabelConflictMessage(classKind(item), nextLabel.trim()), 'warn');
    return;
  }
  const undoBefore = snapshotEditState();
  item.label = nextLabel.trim();
  hasUnsavedChanges = true;
  recordEditHistory(undoBefore, '', '名称変更');
  logEditAction(`クラス名を「${item.label}」に変更しました。`);
  render();
}
function deleteClassTreeNode(item) {
  const directChildren = data.classData.relations
    .filter((relation) => relation.parent === item.id)
    .map((relation) => relation.child);
  const parentId = data.classData.relations.find((relation) => relation.child === item.id)?.parent;
  const deletedType = classKind(item);
  const middleChildren = directChildren.filter((id) => classKind(classById.get(id)) === 'middle');
  const memberDestinationId = deletedType === 'top' ? null : parentId;
  const moved = moveDirectClassMembers(item.id, memberDestinationId);
  data.classData.relations = data.classData.relations.filter((relation) => relation.child !== item.id && relation.parent !== item.id);
  if (middleChildren.length) {
    if (classKind(item) === 'top') {
      const { top } = ensureUnclassified();
      middleChildren.forEach((id) => {
        const child = classById.get(id);
        if (!child) return;
        child.type = 'top';
        addRelation(id, top.id);
      });
    } else {
      const parent = classById.get(parentId) || ensureUnclassified().top;
      middleChildren.forEach((id) => addRelation(id, parent.id));
    }
  }
  const index = classes.indexOf(item);
  if (index >= 0) classes.splice(index, 1);
  classById.delete(item.id);
  heldMiddleClasses.delete(item.id);
  heldTopClasses.delete(item.id);
  const promotionMessage = middleChildren.length
    ? deletedType === 'top'
      ? `直下の中間クラス${middleChildren.length}件を上位クラスにしました。`
      : `直下の中間クラス${middleChildren.length}件を親クラスへ移動しました。`
    : '';
  return { label: item.label, moved, promotionMessage, middleChildrenCount: middleChildren.length, parentId };
}
function deleteClass(item) {
  if (item.label === '未分類') return false;
  if (!window.confirm(`「${item.label}」を削除しますか？直下の対象クラスは直接の親へ移動し、親がない場合は未分類へ移動します。`)) return false;
  const undoBefore = snapshotEditState();
  const result = deleteClassTreeNode(item);
  selectAfterClassDeletion(classKind(item) === 'top' ? null : result.parentId);
  hasUnsavedChanges = true;
  recordEditHistory(undoBefore, '', '削除');
  logEditAction(`${result.label}を削除しました。${result.promotionMessage}直下の対象クラス${result.moved}件を親クラスまたは未分類へ移動しました。`);
  render();
  return true;
}
function selectAfterClassDeletion(classId) {
  heldInstances.clear();
  heldMiddleClasses.clear();
  heldTopClasses.clear();
  const item = classById.get(classId) || ensureUnclassified().top;
  if (classKind(item) === 'middle') {
    heldMiddleClasses.set(item.id, item);
    heldKindView = 'middle';
  } else {
    heldTopClasses.set(item.id, item);
    heldKindView = 'top';
  }
  syncTreeSelectionAppearance();
}
function deleteClasses(items) {
  const candidates = [...new Map((items || [])
    .filter((item) => item && ['top', 'middle'].includes(classKind(item)) && item.label !== '未分類')
    .map((item) => [item.id, classById.get(item.id)])
    .filter(([, item]) => Boolean(item))).values()];
  if (!candidates.length) return false;
  const labels = candidates.slice(0, 4).map((item) => `「${item.label}」`).join('、');
  const omitted = candidates.length > 4 ? `、ほか${candidates.length - 4}件` : '';
  const topCount = candidates.filter((item) => classKind(item) === 'top').length;
  const middleCount = candidates.length - topCount;
  const parentByChild = new Map(data.classData.relations.map(({ child, parent }) => [child, parent]));
  const depthOf = (id) => {
    let depth = 0;
    let parentId = parentByChild.get(id);
    const visited = new Set([id]);
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      depth += 1;
      parentId = parentByChild.get(parentId);
    }
    return depth;
  };
  candidates.sort((left, right) => depthOf(right.id) - depthOf(left.id));
  if (!window.confirm(`選択した上位${topCount}件・中間${middleCount}件（${labels}${omitted}）を削除しますか？直下の対象クラスは直接の親へ移動し、上位クラスに親がない場合は未分類へ移動します。`)) return false;
  const deletedIds = new Set(candidates.map((item) => item.id));
  const middleCandidates = candidates.filter((item) => classKind(item) === 'middle');
  const middleRoots = middleCandidates.filter((item) => {
    let parentId = parentByChild.get(item.id);
    const visited = new Set([item.id]);
    while (parentId && !visited.has(parentId)) {
      if (deletedIds.has(parentId) && classKind(classById.get(parentId)) === 'middle') return false;
      visited.add(parentId);
      parentId = parentByChild.get(parentId);
    }
    return true;
  });
  const selectedDeletionRoot = middleRoots.sort((left, right) => depthOf(left.id) - depthOf(right.id))[0] || null;
  const selectedParentId = selectedDeletionRoot
    ? parentByChild.get(selectedDeletionRoot.id)
    : null;
  const survivingSelectionId = selectedParentId && !deletedIds.has(selectedParentId)
    ? selectedParentId : null;
  const undoBefore = snapshotEditState();
  const results = candidates.map((item) => deleteClassTreeNode(item));
  selectAfterClassDeletion(survivingSelectionId);
  hasUnsavedChanges = true;
  syncTreeSelectionAppearance();
  recordEditHistory(undoBefore, '', 'クラス一括削除');
  const movedCount = results.reduce((sum, result) => sum + result.moved, 0);
  const promotionCount = results.reduce((sum, result) => sum + result.middleChildrenCount, 0);
  logEditAction(`上位・中間クラス${results.length}件を削除しました。${promotionCount ? `直下の中間クラス${promotionCount}件を付け替えました。` : ''}直下の対象クラス${movedCount}件を親クラスまたは未分類へ移動しました。`);
  render();
  return true;
}
function render() {
  renderTree();
  renderInstances();
}
let heldListResizeObserver = null;
let heldPageSizeUpdateScheduled = false;
function syncHeldPageSize() {
  const held = document.getElementById('held-instance-list');
  if (!held || held.clientHeight <= 0) return;
  const visibleTable = held.querySelector('.held-instance-table-container:not([hidden])');
  const bodyScroll = visibleTable?.querySelector('.held-instance-table-scroll');
  const table = visibleTable?.querySelector('.held-instance-table-body');
  if (!bodyScroll || bodyScroll.clientHeight <= 0) return;
  const rows = [...(table?.tBodies[0]?.rows || [])];
  const rowHeight = rows.length
    ? rows.reduce((total, row) => total + row.getBoundingClientRect().height, 0) / rows.length
    : 34;
  const nextPageSize = Math.max(1, Math.min(50, Math.floor((bodyScroll.clientHeight - 4) / rowHeight)));
  if (nextPageSize === HELD_PAGE_SIZE) return;
  HELD_PAGE_SIZE = nextPageSize;
  renderInstances();
}
function observeHeldListSize(held) {
  if (!heldListResizeObserver && typeof ResizeObserver !== 'undefined') {
    heldListResizeObserver = new ResizeObserver(() => {
      if (heldPageSizeUpdateScheduled) return;
      heldPageSizeUpdateScheduled = true;
      requestAnimationFrame(() => {
        heldPageSizeUpdateScheduled = false;
        syncHeldPageSize();
      });
    });
    heldListResizeObserver.observe(held);
  }
  if (!heldPageSizeUpdateScheduled) {
    heldPageSizeUpdateScheduled = true;
    requestAnimationFrame(() => {
      heldPageSizeUpdateScheduled = false;
      syncHeldPageSize();
    });
  }
}
function renderInstances() {
  // 保持中のクラスがある場合だけサイドパネルと移動用ボタンを表示する。
  // 解除操作後もこの関数だけを呼べば、件数と表示状態を同期できる。
  const held = document.getElementById('held-instance-list');
  observeHeldListSize(held);
  const heldPagination = document.getElementById('held-pagination');
  const panel = document.getElementById('held-panel');
  const kindLabel = document.getElementById('held-kind-label');
  const selectionKind = activeSelectionKind();
  document.body.classList.toggle('is-ai-chat-open', !heldPanelClosed && heldPanelView === 'chat');
  const aiChatOpen = !heldPanelClosed && heldPanelView === 'chat';
  document.querySelectorAll('#edit-tree .tree-add-row').forEach((button) => {
    button.disabled = aiChatOpen;
  });
  document.querySelectorAll('#edit-tree .tree-add-button.move-held-button').forEach((button) => {
    button.hidden = aiChatOpen;
  });
  document.querySelectorAll('#edit-tree .tree-class-edit-button').forEach((button) => {
    button.disabled = aiChatOpen;
  });
  const heldListView = document.getElementById('held-list-view');
  const destinationPicker = document.getElementById('held-destination-picker');
  const aiAssistantPanel = document.getElementById('ai-assistant-panel');
  const destinationList = document.getElementById('held-destination-list');
  const destinationSearch = document.getElementById('held-destination-search');
  const recentSection = document.getElementById('held-destination-recent');
  const recentList = document.getElementById('held-destination-recent-list');
  const applyDestination = document.getElementById('apply-held-destination');
  const historyAnchor = document.querySelector('.ai-history-anchor');
  const collapseToggle = document.getElementById('toggle-held-panel-collapse');
  const undoButton = document.getElementById('undo-edit');
  const redoButton = document.getElementById('redo-edit');
  const undoEntry = editUndoStack.at(-1);
  const redoEntry = editRedoStack.at(-1);
  const canUndoUpload = Boolean(window.__dataWorkspaceUndoAvailable);
  const canRedoUpload = Boolean(window.__dataWorkspaceRedoAvailable);
  undoButton.disabled = !undoEntry && !canUndoUpload;
  undoButton.title = undoEntry ? `元に戻す: ${undoEntry.actionLabel}` : canUndoUpload ? 'データ読み込みを元に戻す' : '元に戻す履歴はありません';
  redoButton.disabled = !redoEntry && !canRedoUpload;
  redoButton.title = redoEntry ? `やり直す: ${redoEntry.actionLabel}` : canRedoUpload ? 'データ読み込みをやり直す' : 'やり直す履歴はありません';
  const showHeldList = heldPanelView === 'held' && !heldPanelCollapsed;
  heldListView.hidden = !showHeldList;
  destinationPicker.hidden = heldPanelCollapsed || heldPanelView !== 'destination';
  aiAssistantPanel.hidden = heldPanelCollapsed || heldPanelView !== 'chat';
  panel.classList.toggle('is-collapsed', heldPanelCollapsed);
  panel.hidden = heldPanelClosed;
  document.getElementById('toggle-tree-filter-open').hidden = !treeFilter?.hidden;
  collapseToggle.setAttribute('aria-expanded', heldPanelCollapsed ? 'false' : 'true');
  collapseToggle.title = heldPanelCollapsed ? '保持中欄を展開' : '保持中欄を折りたたむ';
  collapseToggle.setAttribute('aria-label', heldPanelCollapsed ? '保持欄を展開' : '保持欄を最小化');
  document.querySelectorAll('.held-destination-tab').forEach((tab) => {
    const isActive = tab.dataset.destinationKind === heldDestinationKind;
    tab.classList.toggle('is-active', isActive);
    tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  const destinationMoveHint = document.getElementById('held-destination-move-hint');
  const movingTopClasses = [...heldTopClasses.values()].some((item) => !isUnclassified(item));
  const convertsTopToMiddle = heldDestinationKind === 'middle' && movingTopClasses;
  if (destinationMoveHint) {
    destinationMoveHint.hidden = !convertsTopToMiddle;
    destinationMoveHint.textContent = convertsTopToMiddle
      ? window.appMode === 'instance' ? 'トップをクラスに変換し、配下を保って移動します。' : '上位クラスを中間クラスに変換し、配下の階層を保って移動します。'
      : '';
  }
  applyDestination.textContent = convertsTopToMiddle
    ? window.appMode === 'instance' ? 'トップをクラス化して移動' : '上位を中間化して移動'
    : '選択先へ移動';
  applyDestination.title = convertsTopToMiddle
    ? window.appMode === 'instance' ? '選択したトップをクラスに変換し、配下を保って移動' : '選択した上位クラスを中間化し、配下を保って移動'
    : '選択中のクラスを選択先へ移動';
  if (kindLabel) kindLabel.textContent = heldPanelView === 'chat' ? 'AIチャット' : heldPanelView === 'destination' ? '移動先' : '保持中';
  document.querySelectorAll('.held-panel-mode-tab').forEach((tab) => {
    const isActive = !heldPanelClosed && tab.dataset.heldPanelView === heldPanelView;
    tab.classList.toggle('is-active', isActive);
    tab.setAttribute('aria-selected', String(isActive));
  });
  const selectionSummary = document.getElementById('edit-selection-summary');
  if (selectionSummary) {
    const total = heldInstances.size + heldMiddleClasses.size + heldTopClasses.size;
    const leafLabel = window.appMode === 'instance' ? 'インスタンス' : '対象';
    const leafAriaLabel = window.appMode === 'instance' ? 'インスタンス' : '対象クラス';
    const topLabel = window.appMode === 'instance' ? 'トップ' : '上位';
    const middleLabel = window.appMode === 'instance' ? 'クラス' : '中間';
    selectionSummary.textContent = `選択 ${total}件（${topLabel} ${heldTopClasses.size}・${middleLabel} ${heldMiddleClasses.size}・${leafLabel} ${heldInstances.size}）`;
    selectionSummary.setAttribute('aria-label', `選択中 ${total}件。${topLabel}${window.appMode === 'instance' ? '' : 'クラス'} ${heldTopClasses.size}件、${middleLabel}${window.appMode === 'instance' ? '' : 'クラス'} ${heldMiddleClasses.size}件、${leafAriaLabel} ${heldInstances.size}件`);
  }
  if (historyAnchor) historyAnchor.hidden = heldPanelView !== 'chat';
  document.querySelectorAll('.move-held-button').forEach((button) => {
    button.hidden = heldInstances.size === 0;
  });
  document.querySelectorAll('.move-held-middle-button').forEach((button) => {
    // 上位・中間・クラスのいずれかを保持中なら移動先として表示する。
    const destinationIsSelected = heldMiddleClasses.has(button.dataset.destinationClassId)
      || heldTopClasses.has(button.dataset.destinationClassId);
    button.hidden = destinationIsSelected
      || (heldMiddleClasses.size === 0 && heldTopClasses.size === 0 && heldInstances.size === 0);
  });
  const instanceMode = window.appMode === 'instance';
  const leafKindLabel = instanceMode ? 'インスタンス' : '対象クラス';
  const middleKindLabel = instanceMode ? 'クラス' : '中間クラス';
  const heldKindCounts = { top: heldTopClasses.size, middle: heldMiddleClasses.size, target: heldInstances.size };
  document.querySelector('.held-kind-tabs')?.setAttribute('aria-label', `保持中の${instanceMode ? '項目' : 'クラス種類'}`);
  const topTab = document.querySelector('.held-kind-tab[data-held-kind="top"]');
  if (topTab?.firstChild) topTab.firstChild.textContent = `${instanceMode ? 'トップ' : '上位クラス'} `;
  const middleTab = document.querySelector('.held-kind-tab[data-held-kind="middle"]');
  if (middleTab?.firstChild) middleTab.firstChild.textContent = `${middleKindLabel} `;
  const leafTab = document.querySelector('.held-kind-tab[data-held-kind="target"]');
  if (leafTab?.firstChild) leafTab.firstChild.textContent = `${leafKindLabel} `;
  document.querySelectorAll('[data-held-kind-count]').forEach((badge) => {
    badge.textContent = String(heldKindCounts[badge.dataset.heldKindCount] || 0);
  });
  document.querySelectorAll('.held-destination-tab[data-destination-kind="top"]').forEach((tab) => { tab.textContent = instanceMode ? 'トップ' : '上位クラス'; });
  document.querySelectorAll('.held-destination-tab[data-destination-kind="middle"]').forEach((tab) => { tab.textContent = middleKindLabel; });
  const makeHeldTable = (kind, rows) => {
    const lastPage = Math.max(0, Math.ceil(rows.length / HELD_PAGE_SIZE) - 1);
    heldPageByKind[kind] = Math.min(heldPageByKind[kind] || 0, lastPage);
    const page = heldPageByKind[kind];
    const visibleRows = rows.slice(page * HELD_PAGE_SIZE, (page + 1) * HELD_PAGE_SIZE);
    const container = document.createElement('div');
    container.className = 'held-instance-table-container';
    container.dataset.heldKind = kind;
    container.hidden = kind !== heldKindView;
    const makeColumns = () => {
      const columns = document.createElement('colgroup');
      ['20%', '56%', '24%'].forEach((width) => {
        const column = document.createElement('col');
        column.style.width = width;
        columns.append(column);
      });
      return columns;
    };
    const headerTable = document.createElement('table');
    headerTable.className = 'held-instance-table held-instance-table-header';
    headerTable.append(makeColumns());
    const head = document.createElement('thead');
    const headerRow = document.createElement('tr');
    ['ID', kind === 'target' && instanceMode ? 'インスタンス名' : 'クラス名', '操作'].forEach((text) => {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = text;
      headerRow.append(cell);
    });
    head.append(headerRow);
    headerTable.append(head);
    const headerWrap = document.createElement('div');
    headerWrap.className = 'held-instance-table-header-wrap';
    headerWrap.append(headerTable);
    const bodyScroll = document.createElement('div');
    bodyScroll.className = 'held-instance-table-scroll';
    const bodyTable = document.createElement('table');
    bodyTable.className = 'held-instance-table held-instance-table-body';
    bodyTable.append(makeColumns());
    const body = document.createElement('tbody');
    visibleRows.forEach(({ item, remove }) => {
      const row = document.createElement('tr');
      const idCell = document.createElement('td');
      idCell.className = 'held-instance-table-id';
      idCell.textContent = item.id.match(/(?:^|\/)((?:c|m|t)_\d+)$/)?.[1] || item.id;
      const labelCell = document.createElement('td');
      labelCell.textContent = item.label || '(ラベルなし)';
      const actionCell = document.createElement('td');
      actionCell.className = 'held-instance-table-action';
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '解除';
      button.disabled = window.classEditorAI?.isSelectionLocked === true;
      button.title = remove.title || `${item.label || (instanceMode ? 'インスタンス' : 'クラス')}を解除`;
      button.addEventListener('click', remove.run);
      actionCell.append(button);
      row.append(idCell, labelCell, actionCell);
      body.append(row);
    });
    if (!rows.length) {
      const emptyRow = document.createElement('tr');
      const emptyCell = document.createElement('td');
      emptyCell.className = 'held-kind-empty';
      emptyCell.colSpan = 3;
      emptyCell.textContent = 'この種類の保持項目はありません。';
      emptyRow.append(emptyCell);
      body.append(emptyRow);
    }
    bodyTable.append(body);
    bodyScroll.append(bodyTable);
    container.append(headerWrap, bodyScroll);
    return container;
  };
  held.replaceChildren(
    makeHeldTable('top', [...heldTopClasses.values()].map((item) => ({
      item,
      remove: { title: `${item.label}と配下の選択を解除`, run: () => {
        applyTreeSubtreeSelection([item.id], false);
        syncTargetButtonAvailability();
        renderInstances();
      } }
    }))),
    makeHeldTable('middle', [...heldMiddleClasses.values()].map((item) => ({
      item,
      remove: { title: `${item.label}と配下の選択を解除`, run: () => {
        applyTreeSubtreeSelection([item.id], false);
        syncTargetButtonAvailability();
        renderInstances();
      } }
    }))),
    makeHeldTable('target', [...heldInstances.values()].map((item) => ({
      item,
      remove: { run: () => {
        heldInstances.delete(item.id);
        syncTreeSelectionAppearance();
        syncTargetButtonAvailability();
        renderInstances();
      } }
    })))
  );
  held.querySelectorAll('.held-instance-table-container:not([hidden])').forEach((container) => {
    const headerWrap = container.querySelector('.held-instance-table-header-wrap');
    const bodyScroll = container.querySelector('.held-instance-table-scroll');
    const scrollbarWidth = Math.max(0, bodyScroll.offsetWidth - bodyScroll.clientWidth);
    headerWrap.style.setProperty('--held-list-scrollbar-width', `${scrollbarWidth}px`);
  });
  heldPagination.replaceChildren();
  Object.entries({ top: heldTopClasses.size, middle: heldMiddleClasses.size, target: heldInstances.size }).forEach(([kind, total]) => {
    if (!total) return;
    const page = heldPageByKind[kind] || 0;
    const pageCount = Math.ceil(total / HELD_PAGE_SIZE);
    const start = page * HELD_PAGE_SIZE + 1;
    const end = Math.min((page + 1) * HELD_PAGE_SIZE, total);
    const navigation = document.createElement('nav');
    navigation.className = 'held-pagination';
    navigation.hidden = kind !== heldKindView;
    navigation.setAttribute('aria-label', `${kind === 'top' ? (instanceMode ? 'トップ' : '上位クラス') : kind === 'middle' ? middleKindLabel : leafKindLabel}一覧のページ`);
    const previous = document.createElement('button');
    previous.type = 'button';
    previous.textContent = '前へ';
    previous.disabled = page === 0;
    previous.addEventListener('click', () => {
      heldPageByKind[kind] = Math.max(0, page - 1);
      renderInstances();
    });
    const status = document.createElement('span');
    status.setAttribute('aria-live', 'polite');
    status.textContent = `${start}–${end}件 / ${total}件　${page + 1} / ${pageCount}ページ`;
    const next = document.createElement('button');
    next.type = 'button';
    next.textContent = '次へ';
    next.disabled = page >= pageCount - 1;
    next.addEventListener('click', () => {
      heldPageByKind[kind] = Math.min(pageCount - 1, page + 1);
      renderInstances();
    });
    navigation.append(previous, status, next);
    heldPagination.append(navigation);
  });
  document.querySelectorAll('.held-kind-tab').forEach((tab) => {
    const selected = tab.dataset.heldKind === heldKindView;
    tab.classList.toggle('is-active', selected);
    tab.setAttribute('aria-selected', String(selected));
  });
  const destinationClasses = classes
    .filter((item) => classKind(item) === heldDestinationKind
      && (heldDestinationKind === 'top'
        ? !(window.appMode === 'instance' && isUnclassified(item))
        : item.label !== '未分類' || (window.appMode === 'instance' && String(item.id).split('/').pop() === 'm_0')))
    .sort((a, b) => {
      if (heldDestinationKind === 'top' && isUnclassified(a) !== isUnclassified(b)) return isUnclassified(a) ? -1 : 1;
      return String(a.label || '').localeCompare(String(b.label || ''), 'ja');
    });
  const parentByChild = new Map();
  data.classData.relations.forEach(({ child, parent }) => {
    if (!parentByChild.has(child)) parentByChild.set(child, parent);
  });
  const hierarchyPath = (destination) => {
    const path = [];
    const seen = new Set();
    let currentId = destination.id;
    while (currentId && !seen.has(currentId)) {
      seen.add(currentId);
      const current = classById.get(currentId);
      if (!current) break;
      path.unshift(String(current.label || '(ラベルなし)'));
      currentId = parentByChild.get(currentId);
    }
    return path.join(' › ');
  };
  const searchTerm = destinationSearch.value.trim().toLocaleLowerCase();
  const matchesDestination = (destination) => {
    const visiblePath = heldDestinationKind === 'middle' ? hierarchyPath(destination) : '';
    return !searchTerm || `${destination.label || ''} ${displayClassId(destination.id)} ${visiblePath}`
      .toLocaleLowerCase().includes(searchTerm);
  };
  const makeDestinationOption = (destination, isRecent = false) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'held-destination-option';
    if (heldDestinationKind === 'top') button.classList.add('is-top-destination');
    if (isUnclassified(destination)) button.classList.add('is-unclassified');
    if (isRecent) button.classList.add('is-recent');
    button.classList.toggle('is-selected', heldDestinationId === destination.id);
    const name = document.createElement('span');
    name.className = 'held-destination-option-name';
    name.textContent = destination.label || '(ラベルなし)';
    const path = document.createElement('small');
    path.className = 'held-destination-option-path';
    path.textContent = hierarchyPath(destination);
    path.hidden = heldDestinationKind === 'top';
    button.append(name, path);
    button.setAttribute('aria-pressed', heldDestinationId === destination.id ? 'true' : 'false');
    button.addEventListener('click', () => {
      heldDestinationId = heldDestinationId === destination.id ? '' : destination.id;
      renderInstances();
    });
    return button;
  };
  const recentDestinations = recentHeldDestinationIds
    .map((id) => classById.get(id))
    .filter((item) => item && classKind(item) === heldDestinationKind
      && (item.label !== '未分類' || (window.appMode === 'instance' && String(item.id).split('/').pop() === 'm_0'))
      && matchesDestination(item));
  if (recentDestinations.length) {
    recentSection.hidden = false;
    recentList.replaceChildren(...recentDestinations.map((destination) => makeDestinationOption(destination, true)));
  } else {
    recentSection.hidden = true;
    recentList.replaceChildren();
  }
  const filteredDestinations = destinationClasses.filter(matchesDestination);
  destinationList.replaceChildren(...filteredDestinations.map((destination) => makeDestinationOption(destination)));
  if (!filteredDestinations.length) {
    const empty = document.createElement('p');
    empty.className = 'held-destination-empty';
    empty.textContent = destinationClasses.length ? '一致する移動先がありません。' : '移動先にできるクラスがありません。';
    destinationList.append(empty);
  }
  applyDestination.disabled = !heldDestinationId || !selectionKind;
  syncTargetButtonAvailability();
  window.editorChatIntegration?.onScopeChange?.();
}

function activeSelectionKind() {
  if (heldTopClasses.size) return 'top';
  if (heldMiddleClasses.size) return 'middle';
  if (heldInstances.size) return 'class';
  return null;
}

function syncTargetButtonAvailability() {
  targetButtonById.forEach((button) => {
    button.disabled = window.classEditorAI?.isSelectionLocked === true;
    button.title = '';
  });
}

function moveHeldClassesToTop(topId) {
  if (!heldMiddleClasses.size && !heldTopClasses.size && !heldInstances.size) return false;
  const movableTopEntries = [...heldTopClasses.entries()].filter(([, item]) => !isUnclassified(item));
  const unclassifiedEntries = [...heldTopClasses.entries()].filter(([, item]) => isUnclassified(item));
  const hasUnclassifiedSelection = unclassifiedEntries.length > 0;
  if (isUnclassified(classById.get(topId)) && (heldMiddleClasses.size || movableTopEntries.length)) {
    logEditAction(window.appMode === 'instance'
      ? '未分類の下にクラスを置くことはできません。インスタンスを選択して移動してください。'
      : '未分類の下に中間クラスを置くことはできません。対象クラスだけを選択して移動してください。', 'warn');
    return true;
  }
  if (!heldMiddleClasses.size && !movableTopEntries.length && !heldInstances.size) {
    logEditAction('未分類は受け皿のため移動できません。', 'warn');
    return true;
  }
  const selectedMiddleIds = new Set(heldMiddleClasses.keys());
  const selectedTopIds = new Set(movableTopEntries.map(([id]) => id));
  const selectedTargetIds = new Set(heldInstances.keys());
  if (selectedMiddleIds.has(topId) || selectedTopIds.has(topId)) {
    logEditAction('移動先として選択中のクラスは指定できません。', 'warn');
    return true;
  }
  // 選択した階層の全子孫を確認し、移動先が自分の配下になる循環を防ぐ。
  const movingHierarchyIds = new Set([...selectedMiddleIds, ...selectedTopIds]);
  const descendants = new Set(movingHierarchyIds);
  const children = buildChildrenMap();
  const pending = [...movingHierarchyIds];
  while (pending.length) {
    const current = pending.pop();
    (children.get(current) || []).forEach((childId) => {
      if (descendants.has(childId)) return;
      descendants.add(childId);
      pending.push(childId);
    });
  }
  if (descendants.has(topId)) { logEditAction('選択クラスの配下には移動できません。', 'warn'); return true; }

  // 親クラスを選択すると子孫も保持されるが、上位クラスへの移動では
  // 選択範囲の最上位だけを付け替え、子孫の親子関係を維持する。
  const belowSelectedTop = new Set();
  selectedTopIds.forEach((id) => descendantIds(id).forEach((descendantId) => belowSelectedTop.add(descendantId)));
  const selectedMiddleCandidates = [...selectedMiddleIds].filter((id) => !belowSelectedTop.has(id));
  const belowSelectedMiddle = new Set();
  selectedMiddleCandidates.forEach((id) => descendantIds(id).forEach((descendantId) => belowSelectedMiddle.add(descendantId)));
  const movingMiddleIds = new Set(selectedMiddleCandidates.filter((id) => !belowSelectedMiddle.has(id)));
  const belowMovingMiddle = new Set();
  movingMiddleIds.forEach((id) => descendantIds(id).forEach((descendantId) => belowMovingMiddle.add(descendantId)));
  const movingTargetIds = new Set([...selectedTargetIds].filter((id) =>
    !belowSelectedTop.has(id) && !belowMovingMiddle.has(id)));
  const movingRootIds = new Set([...selectedTopIds, ...movingMiddleIds, ...movingTargetIds]);

  const undoBefore = snapshotEditState();
  const convertedIds = new Map();
  movableTopEntries.forEach(([, top]) => {
    const oldId = top.id;
    const newId = allocateTemporaryClassId('middle');
    convertedIds.set(oldId, newId);
    classById.delete(oldId);
    top.id = newId;
    top.type = 'middle';
    classById.set(newId, top);
  });
  data.classData.relations = data.classData.relations
    .filter((relation) => !movingRootIds.has(relation.child))
    .map((relation) => ({ ...relation, parent: convertedIds.get(relation.parent) || relation.parent }));
  convertedIds.forEach((newId) => addRelation(newId, topId));
  movingMiddleIds.forEach((middleId) => addRelation(middleId, topId));
  movingTargetIds.forEach((targetId) => addRelation(targetId, topId));
  const movedCount = movingRootIds.size;
  heldMiddleClasses.clear();
  heldTopClasses.clear();
  unclassifiedEntries.forEach(([id, item]) => heldTopClasses.set(id, item));
  heldInstances.clear();
  heldDestinationId = '';
  hasUnsavedChanges = true;
  recordEditHistory(undoBefore, topId, 'クラス移動');
  logEditAction(`${window.appMode === 'instance'
    ? `${selectedTopIds.size}件のトップをクラス化し、合計${movedCount}件を移動しました。`
    : `${selectedTopIds.size}件の上位クラスを中間クラス化し、合計${movedCount}件を移動しました。`}${hasUnclassifiedSelection ? '未分類は移動対象から除外しました。' : ''}`);
  render();
  return true;
}

function moveHeldToMiddle(middleId) {
  if (window.appMode === 'instance' && String(middleId).split('/').pop() === 'm_0'
    && (heldMiddleClasses.size || heldTopClasses.size)) {
    logEditAction('未分類クラス m_0 の下へ移動できるのはインスタンスだけです。', 'warn');
    return;
  }
  const isInstanceTerminalDestination = window.appMode === 'instance'
    && String(middleId).split('/').pop() !== 'm_0';
  if (isInstanceTerminalDestination && (heldMiddleClasses.size || heldTopClasses.size)) {
    logEditAction('クラスは別のクラスの下へ移動できません。インスタンスだけを選択して移動してください。', 'warn');
    return;
  }
  const movableTopEntries = [...heldTopClasses.entries()].filter(([, item]) => !isUnclassified(item));
  const unclassifiedEntries = [...heldTopClasses.entries()].filter(([, item]) => isUnclassified(item));
  const hasUnclassifiedSelection = unclassifiedEntries.length > 0;
  if (!heldMiddleClasses.size && !movableTopEntries.length && !heldInstances.size) {
    logEditAction('未分類は受け皿のため移動できません。', 'warn');
    return;
  }
  const selectedMiddleIds = new Set(heldMiddleClasses.keys());
  const selectedTopIds = new Set(movableTopEntries.map(([id]) => id));
  const selectedTargetIds = new Set(heldInstances.keys());
  const selectedIds = new Set([...selectedMiddleIds, ...selectedTopIds, ...selectedTargetIds]);
  if (!selectedIds.size) return;
  if (selectedIds.has(middleId) || [...selectedIds].some((id) => descendantIds(id).has(middleId))) {
    logEditAction('選択クラス自身またはその配下には移動できません。', 'warn');
    return;
  }

  // 親クラスの選択で配下も保持されるが、移動時は選択された最上位だけを付け替え、
  // その配下の親子関係を保つ。別に選択された枝だけを個別の移動対象にする。
  const belowSelectedTop = new Set();
  selectedTopIds.forEach((id) => descendantIds(id).forEach((descendantId) => belowSelectedTop.add(descendantId)));
  const selectedMiddleCandidates = [...selectedMiddleIds].filter((id) => !belowSelectedTop.has(id));
  const belowSelectedMiddle = new Set();
  selectedMiddleCandidates.forEach((id) => descendantIds(id).forEach((descendantId) => belowSelectedMiddle.add(descendantId)));
  const movingMiddleIds = new Set(selectedMiddleCandidates.filter((id) => !belowSelectedMiddle.has(id)));
  const belowMovingMiddle = new Set();
  movingMiddleIds.forEach((id) => descendantIds(id).forEach((descendantId) => belowMovingMiddle.add(descendantId)));
  const movingTargetIds = new Set([...selectedTargetIds].filter((id) =>
    !belowSelectedTop.has(id) && !belowMovingMiddle.has(id)));
  const movingRootIds = new Set([...selectedTopIds, ...movingMiddleIds, ...movingTargetIds]);

  const undoBefore = snapshotEditState();
  const convertedTopIds = new Map();
  movableTopEntries.forEach(([, top]) => {
    const oldId = top.id;
    const newId = allocateTemporaryClassId('middle');
    convertedTopIds.set(oldId, newId);
    classById.delete(oldId);
    top.id = newId;
    top.type = 'middle';
    classById.set(newId, top);
  });
  data.classData.relations = data.classData.relations
    .filter((relation) => !movingRootIds.has(relation.child))
    .map((relation) => ({ ...relation, parent: convertedTopIds.get(relation.parent) || relation.parent }));
  movingMiddleIds.forEach((id) => addRelation(id, middleId));
  movingTargetIds.forEach((id) => addRelation(id, middleId));
  convertedTopIds.forEach((id) => addRelation(id, middleId));
  const movedCount = movingRootIds.size;
  heldMiddleClasses.clear();
  heldTopClasses.clear();
  unclassifiedEntries.forEach(([id, item]) => heldTopClasses.set(id, item));
  heldInstances.clear();
  heldDestinationId = '';
  hasUnsavedChanges = true;
  recordEditHistory(undoBefore, middleId, 'クラス移動');
  logEditAction(`${window.appMode === 'instance'
    ? `${movedCount}件をクラス「${classById.get(middleId)?.label || ''}」へ移動しました。トップはクラスに変更し、配下のインスタンスは維持しました。`
    : `${movedCount}件を中間クラス「${classById.get(middleId)?.label || ''}」へ移動しました。上位クラスは中間クラスに変更し、配下の階層は維持しました。`}${hasUnclassifiedSelection ? '未分類は移動対象から除外しました。' : ''}`);
  render();
}

function moveHeldToTop(topId) {
  if (!heldInstances.size) { logEditAction('先にクラスを選択してください。', 'warn'); return; }
  const undoBefore = snapshotEditState();
  const selectedIds = new Set(heldInstances.keys());
  data.classData.relations = data.classData.relations.filter((relation) => !selectedIds.has(relation.child));
  selectedIds.forEach((child) => addRelation(child, topId));
  const movedCount = selectedIds.size;
  heldInstances.clear();
  heldDestinationId = '';
  hasUnsavedChanges = true;
  recordEditHistory(undoBefore, topId, 'クラス移動');
  logEditAction(`${movedCount}件を${window.appMode === 'instance' ? 'トップ' : '上位クラス'}へ直接移動しました。`);
  render();
}
// ============================================================
