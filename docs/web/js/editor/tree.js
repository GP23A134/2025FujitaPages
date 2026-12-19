// 編集画面の階層ツリー、検索・件数絞り込み、ツリー上の編集操作を担当する。
// ツリーの絞り込み・描画・ツリー上の編集操作
// ============================================================
let targetConnectorLayoutFrame = 0;
let treeExactCountValues = [0];
let treeExactSelectedCount = null;
let treeCountRangeTouched = false;
let treeRenderFrame = 0;
let treeSearchDebounceTimer = 0;
let treeHierarchyEditModeEnabled = false;
let activeTreeDragIds = [];
let activeTreeAutoScroll = { direction: 0, startedAt: 0 };
let temporaryTreeDragSelection = null;
let touchTreeDrag = { timer: 0, source: null, startX: 0, startY: 0, active: false, destination: null, ids: [] };
let touchRangeSelection = null;
let treeSelectionMarquee = null;
let treeDragHoverOpenTimer = 0;
let treeDragHoverOpenTarget = null;
let treeDragSummary = null;
let treeDragSummaryLabel = '';
let treeDragSummaryCount = 0;
let treeDragRootIds = [];
let pendingSummaryOpen = null;
// 画面には選択中の条件だけ表示し、件数条件は一度設定した後もキーワード条件と併用する。
let treeCountFilterEnabled = false;
function scheduleTargetConnectorLayout() {
  if (targetConnectorLayoutFrame) return;
  targetConnectorLayoutFrame = requestAnimationFrame(() => {
    targetConnectorLayoutFrame = 0;
    const panel = document.getElementById('edit-tree-panel');
    if (!panel) return;
    window.updateTreeStickyOffsets(panel);
    window.updateTreeTargetRowStarts(panel);
  });
}
window.addEventListener('resize', scheduleTargetConnectorLayout);

let pendingTreeViewportAnchor = null;
function captureTreeViewportAnchor(details, closeAll = false) {
  pendingTreeViewportAnchor = null;
  const tree = document.getElementById('edit-tree');
  if (!tree) return;
  const toolbarBottom = document.querySelector('.edit-taskbar')?.getBoundingClientRect().bottom ?? 0;
  const treeFilter = document.getElementById('tree-filter');
  const filterBottom = treeFilter && !treeFilter.hidden ? treeFilter.getBoundingClientRect().bottom : 0;
  const visibleTop = Math.max(toolbarBottom, filterBottom) + 4;
  const visibleTopClass = [...tree.querySelectorAll('.tree-top-class > summary')]
    .map((element) => ({ element, bounds: element.getBoundingClientRect() }))
    .filter(({ bounds }) => bounds.bottom > visibleTop && bounds.top < window.innerHeight)
    .sort((a, b) => Math.abs(a.bounds.top - visibleTop) - Math.abs(b.bounds.top - visibleTop))[0]?.element;
  const anchor = closeAll
    ? visibleTopClass || details?.closest('.tree-top-class')?.querySelector(':scope > summary')
      || tree.querySelector('.tree-top-class > summary')
    : details?.querySelector(':scope > summary');
  if (!anchor) return;
  const bounds = anchor.getBoundingClientRect();
  pendingTreeViewportAnchor = {
    details,
    closeAll,
    anchor,
    top: bounds.top,
    visibleTop,
    visibleBottom: window.innerHeight
  };
}
function restoreTreeViewportAnchor(details) {
  const pending = pendingTreeViewportAnchor;
  if (!pending || (!pending.closeAll && pending.details !== details)) return;
  pendingTreeViewportAnchor = null;
  window.requestAnimationFrame(() => {
    const anchor = pending.anchor;
    if (!anchor?.isConnected || !anchor.getClientRects().length) return;
    const bounds = anchor.getBoundingClientRect();
    let difference = 0;
    if (bounds.bottom <= pending.visibleTop) difference = bounds.top - pending.top;
    else if (bounds.top >= pending.visibleBottom) difference = bounds.top - pending.top;
    if (difference) window.scrollBy(0, difference);
  });
}
function isTreeItemSelected(id) {
  const item = classById.get(id);
  if (!item || isUnclassified(item)) return false;
  const kind = classKind(item);
  const selection = kind === 'class' ? heldInstances : kind === 'middle' ? heldMiddleClasses : heldTopClasses;
  return selection.has(id);
}
function applySummarySelection(id, kind, selected, event) {
  const control = { dataset: { selectionId: id, selectionKind: kind } };
  applyTreeSelectionRange(control, event, selected);
}
function finishPendingSummaryOpen() {
  if (!pendingSummaryOpen) return;
  const pending = pendingSummaryOpen;
  pendingSummaryOpen = null;
  window.clearTimeout(pending.timer);
  if (pending.details.open) captureTreeViewportAnchor(pending.details);
  pending.details.open = !pending.details.open;
}

document.getElementById('edit-tree')?.addEventListener('click', (event) => {
  const summary = event.target.closest('summary');
  const details = summary?.parentElement;
  if (!details?.matches('.tree-top-class, .tree-middle-class')) return;
  if (event.target.closest('button, input, select, textarea, a')) return;
  if (event.detail === 0) {
    if (details.open) captureTreeViewportAnchor(details);
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  const node = { id: summary.dataset.selectionId, details };
  if (!node.id) return;
  if (event.detail > 1) {
    if (pendingSummaryOpen?.id === node.id) {
      window.clearTimeout(pendingSummaryOpen.timer);
      pendingSummaryOpen = null;
    }
    return;
  }
  finishPendingSummaryOpen();
  const pending = { ...node, timer: 0 };
  pending.timer = window.setTimeout(() => {
    if (pendingSummaryOpen !== pending) return;
    if (!pending.details.isConnected) {
      pendingSummaryOpen = null;
      return;
    }
    finishPendingSummaryOpen();
  }, 250);
  pendingSummaryOpen = pending;
}, true);
document.getElementById('edit-tree')?.addEventListener('dblclick', (event) => {
  const summary = event.target.closest('summary');
  const details = summary?.parentElement;
  if (!details?.matches('.tree-top-class, .tree-middle-class')
    || event.target.closest('button, input, select, textarea, a')) return;
  event.preventDefault();
  event.stopPropagation();
  if (pendingSummaryOpen?.id === summary.dataset.selectionId) {
    window.clearTimeout(pendingSummaryOpen.timer);
    pendingSummaryOpen = null;
  } else finishPendingSummaryOpen();
  const selection = { id: summary.dataset.selectionId, kind: summary.dataset.selectionKind };
  if (isUnclassified(classById.get(selection.id))) return;
  const selected = isTreeItemSelected(selection.id);
  applySummarySelection(selection.id, selection.kind, !selected, event);
}, true);

function renderTree() {
  const tree = document.getElementById('edit-tree');
  const previouslyOpenNodeIds = new Set(
    [...tree.querySelectorAll('.tree-top-class[open], .tree-middle-class[open]')]
      .map((details) => details.dataset.classId)
      .filter(Boolean)
  );
  targetButtonById.clear();
  middleTreeNodeById.clear();
  topTreeNodeById.clear();
  middleCheckboxById.clear();
  topCheckboxById.clear();

  const filterType = document.getElementById('tree-filter-type').value;
  const filterQuery = document.getElementById('tree-filter-query').value;
  const minInput = document.getElementById('tree-filter-count-min');
  const maxInput = document.getElementById('tree-filter-count-max');
  treeExactCountValues = [...new Set(classes
    .filter((item) => classKind(item) === 'class')
    .map((item) => countTargetInstances(item.id)))].sort((a, b) => a - b);
  if (!treeExactCountValues.length) treeExactCountValues = [0];
  if (treeExactSelectedCount === null || !treeExactCountValues.includes(treeExactSelectedCount)) {
    treeExactSelectedCount = treeExactCountValues.reduce((nearest, value) =>
      Math.abs(value - (treeExactSelectedCount ?? 0)) < Math.abs(nearest - (treeExactSelectedCount ?? 0))
        ? value : nearest, treeExactCountValues[0]);
  }
  const exactInput = document.getElementById('tree-filter-count-exact-input');
  exactInput.min = '0';
  exactInput.max = String(treeExactCountValues.length - 1);
  exactInput.value = String(treeExactCountValues.indexOf(treeExactSelectedCount));
  document.getElementById('tree-filter-count-exact-value').textContent = `${treeExactSelectedCount}件`;
  const exactBubble = document.getElementById('tree-filter-count-exact-bubble');
  exactBubble.textContent = `${treeExactSelectedCount}件`;
  exactBubble.style.left = `clamp(1rem, ${(Number(exactInput.value) / Math.max(1, treeExactCountValues.length - 1)) * 100}%, calc(100% - 1rem))`;
  document.getElementById('tree-filter-count-exact-min').textContent = `${treeExactCountValues[0]}件`;
  document.getElementById('tree-filter-count-exact-max').textContent = `${treeExactCountValues.at(-1)}件`;
  minInput.max = String(treeExactCountValues.length - 1);
  maxInput.max = String(treeExactCountValues.length - 1);
  if (minInput.dataset.initialized !== 'true') {
    minInput.value = '0';
    maxInput.value = String(treeExactCountValues.length - 1);
    minInput.dataset.initialized = 'true';
    maxInput.dataset.initialized = 'true';
  } else {
    minInput.value = String(Math.min(Number(minInput.value), treeExactCountValues.length - 1));
    maxInput.value = String(Math.min(Number(maxInput.value), treeExactCountValues.length - 1));
  }
  const minRangeIndex = Math.min(Number(minInput.value), Number(maxInput.value));
  const maxRangeIndex = Math.max(Number(minInput.value), Number(maxInput.value));
  const rangeMinCount = treeExactCountValues[minRangeIndex] ?? treeExactCountValues[0];
  const rangeMaxCount = treeExactCountValues[maxRangeIndex] ?? treeExactCountValues.at(-1);
  document.getElementById('tree-filter-count-min-value').textContent = `${rangeMinCount}件`;
  document.getElementById('tree-filter-count-max-value').textContent = `${rangeMaxCount}件`;
  updateTreeRangeBubbles();
  const countMode = document.getElementById('tree-filter-count-mode').value;
  const exactCount = treeExactSelectedCount;
  // 件数条件は利用者が操作した後にのみ有効化し、初期表示で結果を隠さない。
  const countFilterActive = treeCountFilterEnabled && (countMode === 'exact'
    ? exactCount !== null
    : treeCountRangeTouched);
  const activeQuery = [...treeFilterKeywords, ...(filterQuery.trim() ? [filterQuery.trim()] : [])];
  const filterActive = activeQuery.length > 0 || countFilterActive;
  const clearFiltersButton = document.getElementById('clear-tree-filters');
  if (clearFiltersButton) clearFiltersButton.disabled = !filterActive;
  renderTreeFilterKeywords();
  const preserveHierarchy = filterActive;
  const effectiveSearchType = activeQuery.length ? filterType : 'class';
  const { targets: matchedTargets } = findTargetClasses(effectiveSearchType, activeQuery);
  const filteredTargets = matchedTargets.filter((target) =>
    (!countFilterActive || (countMode === 'exact'
      ? countTargetInstances(target.id) === exactCount
      : countTargetInstances(target.id) >= rangeMinCount
        && countTargetInstances(target.id) <= rangeMaxCount)));
  const allTargetCount = classes.filter((item) => classKind(item) === 'class').length;
  const filterHidesTargets = filteredTargets.length < allTargetCount;
  const filterCount = document.getElementById('tree-filter-count');
  filterCount.textContent = `${filteredTargets.length}件`;
  const selectFilteredButton = document.getElementById('select-filtered-targets');
  const clearFilteredButton = document.getElementById('clear-filtered-targets-selection');
  selectFilteredButton.hidden = !filterActive;
  clearFilteredButton.hidden = !filterActive;
  selectFilteredButton.textContent = `検索結果を選択（${filteredTargets.length}件）`;
  selectFilteredButton.title = `現在の検索・件数条件に一致した対象クラス${filteredTargets.length}件を選択に追加`;
  clearFilteredButton.title = `検索結果に一致した対象クラス${filteredTargets.length}件の選択だけを解除`;

  // 閲覧画面と同じ階層モデル・描画関数を使い、モードごとの差は操作UIに限定する。
  const targetIds = filterActive ? new Set(filteredTargets.map((target) => target.id)) : null;
  const model = window.buildTreeModel(data.classData, targetIds, preserveHierarchy);
  const openNodeIds = filterActive && filterHidesTargets && filteredTargets.length > 0
    ? window.treeAncestorIds(data.classData, targetIds)
    : new Set();
  const addTreeButton = (label, handler) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tree-add-button';
    button.textContent = label;
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      handler();
    });
    return button;
  };
  const addTreeRow = (label, handler, rowClass = '') => {
    const row = document.createElement('li');
    if (rowClass) row.classList.add(rowClass);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tree-add-button tree-add-row';
    button.textContent = `＋ ${label}`;
    button.addEventListener('click', handler);
    row.append(button);
    return row;
  };
  currentFilteredTargetIds = filterActive ? targetIds : null;
  const addMiddleClass = (parentId) => {
    const parent = classById.get(parentId);
    if (window.appMode === 'instance' && parent?.type === 'middle') {
      logEditAction('クラスの下にクラスは追加できません。', 'warn');
      return;
    }
    const label = window.prompt(window.appMode === 'instance' ? 'クラス名を入力してください' : '中間クラス名を入力してください');
    if (!label || !label.trim()) return;
    const isMovingHeldTargets = heldInstances.size > 0;
    const undoBefore = snapshotEditState();
    const item = createClass('middle', label);
    if (!item) return;
    addRelation(item.id, parentId);
    if (heldInstances.size) {
      const selectedIds = [...heldInstances.keys()];
      const selectedIdSet = new Set(selectedIds);
      data.classData.relations = data.classData.relations.filter((relation) => !selectedIdSet.has(relation.child));
      selectedIds.forEach((childId) => addRelation(childId, item.id));
      heldInstances.clear();
      logEditAction(`${item.label}を追加し、保持中のクラスを移動しました。`);
    } else {
      logEditAction(`${window.appMode === 'instance' ? 'クラス' : '中間クラス'}「${item.label}」を追加しました。`);
    }
    hasUnsavedChanges = true;
    recordEditHistory(undoBefore, '', window.appMode === 'instance'
      ? isMovingHeldTargets ? 'クラス作成と移動' : 'クラス作成'
      : isMovingHeldTargets ? '中間クラス作成と移動' : '中間クラス作成');
    render();
  };
  const addTopClass = () => {
    if (heldMiddleClasses.size) {
      const selected = [...heldMiddleClasses.values()];
      const selectedIds = new Set(selected.map((item) => item.id));
      const conflicts = selected.filter((item) => classes.some((candidate) =>
        classKind(candidate) === 'top' && candidate.label.trim() === item.label.trim()));
      if (conflicts.length) {
        logEditAction(`${window.appMode === 'instance' ? '同じ名前のトップがあるためトップ化できません' : '同じ名前の上位クラスがあるため上位化できません'}: ${conflicts.map((item) => item.label).join('、')}`, 'warn');
        return;
      }
      const children = buildChildrenMap();
      const countTargets = createTargetCounter(children);
      const summary = selected.map((item) => `・${item.label}（配下 ${countTargets(item.id)}件）`).join('\n');
      if (!window.confirm(window.appMode === 'instance'
        ? `選択したクラスを、それぞれ独立したトップに変更します。\n名前と配下のインスタンスは引き継ぎます。\n\n${summary}\n\n実行しますか？`
        : `選択した中間クラスを、それぞれ独立した上位クラスに変更します。\n名前と配下のクラスは引き継ぎます。\n\n${summary}\n\n実行しますか？`)) return;

      const undoBefore = snapshotEditState();
      const promotedIds = new Map();
      selected.forEach((item) => {
        const oldId = item.id;
        const newId = allocateTemporaryClassId('top');
        promotedIds.set(oldId, newId);
        classById.delete(oldId);
        item.id = newId;
        item.type = 'top';
        classById.set(newId, item);
      });
      // 昇格対象自身の親（旧上位クラス）との関係は外し、配下からの
      // 参照だけ新しい上位クラスIDへ付け替える。
      data.classData.relations = data.classData.relations
        .filter((relation) => !selectedIds.has(relation.child))
        .map((relation) => ({ ...relation, parent: promotedIds.get(relation.parent) || relation.parent }));
      heldMiddleClasses.clear();
      heldDestinationId = '';
      hasUnsavedChanges = true;
      recordEditHistory(undoBefore, '', window.appMode === 'instance' ? 'クラスのトップ化' : '中間クラスの上位化');
      logEditAction(window.appMode === 'instance'
        ? `${selected.length}件のクラスを、それぞれトップに変更しました。`
        : `${selected.length}件の中間クラスを、それぞれ上位クラスに変更しました。`);
      render();
      return;
    }
    const label = window.prompt(window.appMode === 'instance' ? 'トップ名を入力してください' : '上位クラス名を入力してください');
    if (!label || !label.trim()) return;
    const isMovingHeldTargets = heldInstances.size > 0;
    const undoBefore = snapshotEditState();
    const item = createClass('top', label);
    if (!item) return;
    if (heldInstances.size) {
      const selectedIds = [...heldInstances.keys()];
      const selectedIdSet = new Set(selectedIds);
      data.classData.relations = data.classData.relations.filter((relation) => !selectedIdSet.has(relation.child));
      selectedIds.forEach((childId) => addRelation(childId, item.id));
      heldInstances.clear();
      logEditAction(`${item.label}を追加し、保持中のクラスを移動しました。`);
    } else {
      logEditAction(`${window.appMode === 'instance' ? 'トップ' : '上位クラス'}「${item.label}」を追加しました。`);
    }
    hasUnsavedChanges = true;
    recordEditHistory(undoBefore, '', window.appMode === 'instance'
      ? isMovingHeldTargets ? 'トップ作成と移動' : 'トップ作成'
      : isMovingHeldTargets ? '上位クラス作成と移動' : '上位クラス作成');
    render();
  };
  const renderTarget = (item, _parent, depth) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tree-add-button tree-leaf-class';
    button.dataset.instanceId = item.id;
    button.dataset.selectionId = item.id;
    button.dataset.selectionKind = 'target';
    button.dataset.dragClassId = item.id;
    button.draggable = window.classEditorAI?.isSelectionLocked !== true;
    button.title = 'クリックで選択・解除、Shift＋クリックで連続範囲を選択';
    button.style.setProperty('--tree-level-color', window.treeDepthColor(depth));
    const id = document.createElement('span');
    id.className = 'tree-leaf-id';
    id.textContent = displayClassId(item.id);
    const label = document.createElement('span');
    label.className = 'tree-leaf-label';
    label.textContent = window.treeLabel(item.label);
    const count = document.createElement('span');
    count.className = 'target-instance-count-badge';
    count.textContent = `(${countTargetInstances(item.id)}件)`;
    button.append(id, label, count);
    button.classList.toggle('is-selected', heldInstances.has(item.id));
    targetButtonById.set(item.id, button);
    button.addEventListener('click', (event) => {
      applyTreeSelectionRange(button, event, !heldInstances.has(item.id));
      button.classList.toggle('is-selected', heldInstances.has(item.id));
    });
    const li = document.createElement('li');
    li.style.setProperty('--tree-level-color', window.treeDepthColor(depth));
    li.append(button);
    const infoButton = document.createElement('button');
    infoButton.type = 'button';
    infoButton.className = 'tree-leaf-info-button';
    infoButton.textContent = 'i';
    infoButton.setAttribute('aria-label', `${item.label}に関連するインスタンスを表示`);
    infoButton.title = '関連インスタンスを表示';
    infoButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      showRelatedInstances(item);
    });
    li.append(infoButton);
    return li;
  };
  const decorateSummary = (summary, levelContent, node, depth) => {
    const item = classById.get(node.id);
    if (!item) return;
    const controls = document.createElement('div');
    controls.className = 'tree-summary-controls';
    controls.addEventListener('click', (event) => event.stopPropagation());
    const trailingControls = document.createElement('span');
    trailingControls.className = 'tree-summary-trailing-controls';
    controls.append(trailingControls);
    summary.dataset.dragClassId = item.id;
    summary.dataset.selectionId = item.id;
    summary.draggable = !isUnclassified(item) && window.classEditorAI?.isSelectionLocked !== true;
    if (classKind(item) === 'middle') {
      middleTreeNodeById.set(item.id, summary);
      summary.dataset.selectionKind = 'middle';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'tree-level-selection-checkbox';
      checkbox.disabled = isUnclassified(item) || window.classEditorAI?.isSelectionLocked === true;
      checkbox.checked = heldMiddleClasses.has(item.id);
      checkbox.dataset.selectionId = item.id;
      checkbox.dataset.selectionKind = 'middle';
      checkbox.title = '配下もまとめて選択・解除します。Shift＋クリックで連続範囲を選択します';
      checkbox.setAttribute('aria-label', `${item.label}と配下を選択`);
      checkbox.addEventListener('click', (event) => { event.stopPropagation(); checkbox.dataset.shiftKey = String(event.shiftKey); });
      checkbox.addEventListener('change', (event) => applyTreeSelectionRange(checkbox, event, checkbox.checked));
      middleCheckboxById.set(item.id, checkbox);
      summary.insertBefore(checkbox, summary.firstChild);
    }
    if (classKind(item) === 'top') {
      topTreeNodeById.set(item.id, summary);
      summary.dataset.selectionKind = 'top';
      if (!isUnclassified(item)) {
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'tree-level-selection-checkbox';
        checkbox.disabled = window.classEditorAI?.isSelectionLocked === true;
        checkbox.checked = heldTopClasses.has(item.id);
        checkbox.dataset.selectionId = item.id;
        checkbox.dataset.selectionKind = 'top';
        checkbox.title = '配下もまとめて選択・解除します。Shift＋クリックで連続範囲を選択します';
        checkbox.setAttribute('aria-label', `${item.label}と配下を選択`);
        checkbox.addEventListener('click', (event) => { event.stopPropagation(); checkbox.dataset.shiftKey = String(event.shiftKey); });
        checkbox.addEventListener('change', (event) => applyTreeSelectionRange(checkbox, event, checkbox.checked));
        topCheckboxById.set(item.id, checkbox);
        summary.insertBefore(checkbox, summary.firstChild);
      }
    }
    summary.classList.toggle('is-selected', classKind(item) === 'top'
      ? heldTopClasses.has(item.id)
      : classKind(item) === 'middle' && heldMiddleClasses.has(item.id));
    if ((classKind(item) === 'top' || classKind(item) === 'middle')
      && treeHierarchyEditModeEnabled && item.label !== '未分類') {
      const actions = document.createElement('span');
      actions.className = 'tree-class-edit-actions';
      actions.addEventListener('click', (event) => event.stopPropagation());
      const rename = document.createElement('button');
      rename.type = 'button';
      rename.className = 'rename-class-button tree-class-edit-button';
      rename.textContent = '名称変更';
      rename.setAttribute('aria-label', `${item.label}の名称変更`);
      rename.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        renameClass(item);
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'delete-class-button tree-class-edit-button';
      remove.textContent = '削除';
      remove.disabled = item.label === '未分類';
      remove.setAttribute('aria-label', `${item.label}を削除`);
      remove.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        deleteClass(item);
      });
      actions.append(rename, remove);
      trailingControls.append(actions);
    }
    if (classKind(item) === 'middle') {
      // 中間クラスの「＋」は、保持中のクラスをこの中間クラスへ移動する操作。
      // 対象・中間・上位クラスの選択中に移動先として表示する。
      const moveButton = addTreeButton('＋', () => moveHeldToMiddle(item.id));
      moveButton.classList.add('move-held-button', 'move-held-middle-button');
      moveButton.dataset.destinationClassId = item.id;
      moveButton.hidden = heldMiddleClasses.has(item.id)
        || (!heldInstances.size && !heldMiddleClasses.size && !heldTopClasses.size);
      moveButton.setAttribute('aria-label', 'ここへ移動');
      moveButton.title = heldTopClasses.size
        ? window.appMode === 'instance' ? 'トップをクラスに変換し、配下を保ってここへ移動' : '上位クラスを中間クラスに変換し、配下を保ってここへ移動'
        : '選択中のクラスをここへ移動';
      trailingControls.append(moveButton);
    }
    if (classKind(item) === 'top') {
      const isUnclassifiedTop = isUnclassified(item);
      // 未分類はクラスだけを受け入れ、他の上位クラスは保持中クラスを受け入れる。
      const addButton = addTreeButton('＋', () => {
        if (!isUnclassifiedTop) moveHeldClassesToTop(item.id);
        else moveHeldToTop(item.id);
      });
      // 中間クラス側の移動ボタンと同じスタイルを適用する。
      addButton.classList.add('move-held-button');
      if (!isUnclassifiedTop) {
        addButton.classList.add('move-held-middle-button');
        addButton.dataset.destinationClassId = item.id;
      }
      addButton.hidden = isUnclassifiedTop
        ? heldInstances.size === 0 || window.appMode === 'instance'
        : (heldMiddleClasses.size === 0 && heldTopClasses.size === 0 && heldInstances.size === 0)
          || heldTopClasses.has(item.id) || heldMiddleClasses.has(item.id);
      addButton.setAttribute('aria-label', 'ここへ移動');
      addButton.title = isUnclassifiedTop
        ? '保持中のクラスを未分類へ移動'
        : '保持中のクラスをここへ移動';
      trailingControls.append(addButton);
    }
    summary.append(controls);
  };
  window.renderHierarchyTree(tree, model, {
    displayId: displayClassId,
    targetCountFor: (item) => countTargetInstances(item.id),
    isOpen: (node) => openNodeIds.has(node.id) || previouslyOpenNodeIds.has(node.id),
    configureDetails: (details, node, depth) => {
      if (node.type === 'middle') details.style.setProperty('--middle-sticky-z', String(14 + depth));
    },
    onToggle: (details) => {
      if (!details.open) restoreTreeViewportAnchor(details);
    },
    decorateSummary,
    beforeChildren: (node, list) => {
      const item = classById.get(node.id);
      if (item && item.label !== '未分類'
        && !(window.appMode === 'instance' && classKind(item) === 'middle')) {
        list.append(addTreeRow(window.appMode === 'instance' ? 'クラスを追加' : '中間クラスを追加', () => addMiddleClass(item.id)));
      }
    },
    renderTarget,
    renderRootExtra: () => addTreeRow(
      heldMiddleClasses.size
        ? window.appMode === 'instance' ? `選択したクラスをトップ化（${heldMiddleClasses.size}件）` : `選択した中間クラスを上位化（${heldMiddleClasses.size}件）`
        : window.appMode === 'instance' ? 'トップを追加' : '上位クラスを追加',
      addTopClass,
      'tree-root-add-row'
    ),
    afterChildren: () => scheduleTargetConnectorLayout(),
    afterRender: () => {
      syncTreeSelectionAppearance();
      scheduleTargetConnectorLayout();
    }
  });
}

// 選択済みの階層項目をまとめてドラッグし、別の上位・中間クラスへ移動する。
const editTree = document.getElementById('edit-tree');
const editTreeSelectionRoot = document.documentElement;
const selectedTreeClassIds = () => [
  ...heldTopClasses.keys(), ...heldMiddleClasses.keys(), ...heldInstances.keys()
];
const syncTreeMoveButtonVisibility = () => {
  const hasSelection = heldInstances.size > 0 || heldMiddleClasses.size > 0 || heldTopClasses.size > 0;
  editTree.querySelectorAll('.move-held-button[data-destination-class-id]').forEach((button) => {
    const destinationId = button.dataset.destinationClassId;
    button.hidden = !hasSelection || activeTreeDragIds.includes(destinationId)
      || heldTopClasses.has(destinationId) || heldMiddleClasses.has(destinationId);
  });
};
const showTreeDragSummary = (clientX = -10000, clientY = -10000) => {
  if (!treeDragSummary) {
    treeDragSummary = document.createElement('div');
    treeDragSummary.className = 'tree-drag-summary';
    treeDragSummary.setAttribute('role', 'status');
    treeDragSummary.setAttribute('aria-live', 'polite');
    document.body.append(treeDragSummary);
  }
  treeDragSummary.replaceChildren();
  const label = document.createElement('span');
  label.textContent = treeDragSummaryLabel;
  treeDragSummary.append(label);
  if (treeDragSummaryCount > 1) {
    const count = document.createElement('span');
    count.className = 'tree-drag-summary-count';
    count.textContent = String(treeDragSummaryCount);
    treeDragSummary.append(count);
  }
  treeDragSummary.hidden = false;
  treeDragSummary.style.left = `${clientX + 14}px`;
  treeDragSummary.style.top = `${clientY + 18}px`;
  treeDragSummary.style.transform = 'none';
};
const hideTreeDragSummary = () => {
  if (treeDragSummary) treeDragSummary.hidden = true;
};
const clearTreeDragSourceAppearance = () => {
  editTree.querySelectorAll('[data-drag-class-id].is-dragging').forEach((element) => element.classList.remove('is-dragging'));
  treeDragRootIds = [];
};
const clearTreeDragHoverOpen = () => {
  window.clearTimeout(treeDragHoverOpenTimer);
  treeDragHoverOpenTimer = 0;
  treeDragHoverOpenTarget = null;
};
const scheduleTreeDragHoverOpen = (destination) => {
  const details = destination?.parentElement;
  if (!details?.matches('.tree-top-class, .tree-middle-class') || details.open
    || activeTreeDragIds.includes(destination.dataset.dragClassId)) {
    clearTreeDragHoverOpen();
    return;
  }
  if (treeDragHoverOpenTarget === details) return;
  clearTreeDragHoverOpen();
  treeDragHoverOpenTarget = details;
  treeDragHoverOpenTimer = window.setTimeout(() => {
    treeDragHoverOpenTimer = 0;
    if (treeDragHoverOpenTarget !== details || !details.isConnected || activeTreeDragIds.includes(details.dataset.classId)) return;
    details.open = true;
    treeDragHoverOpenTarget = null;
  }, 650);
};
const isAiChatOpen = () => document.body.classList.contains('is-ai-chat-open');
const beginTreeDrag = (id) => {
  if (isAiChatOpen() || window.classEditorAI?.isSelectionLocked === true) return false;
  const item = classById.get(id);
  const kind = item ? classKind(item) : null;
  if (!item || isUnclassified(item)) return false;
  activeTreeAutoScroll = { direction: 0, startedAt: 0 };
  const selection = kind === 'top' ? heldTopClasses : kind === 'middle' ? heldMiddleClasses : kind === 'class' ? heldInstances : null;
  if (!selection) return false;
  if (!selection.has(id)) {
    temporaryTreeDragSelection = {
      before: snapshotEditState(),
      historyLength: editUndoStack.length,
      hadUnsavedChanges: hasUnsavedChanges
    };
    heldInstances.clear();
    heldMiddleClasses.clear();
    heldTopClasses.clear();
    applyTreeSubtreeSelection([id], true);
    syncTargetButtonAvailability();
    renderInstances();
  } else {
    temporaryTreeDragSelection = null;
  }
  activeTreeDragIds = selectedTreeClassIds();
  const selectedTopIds = [...heldTopClasses.keys()].filter((selectedId) => !isUnclassified(classById.get(selectedId)));
  const belowSelectedTop = new Set(selectedTopIds.flatMap((selectedId) => [...descendantIds(selectedId)]));
  const selectedMiddleIds = [...heldMiddleClasses.keys()].filter((selectedId) => !belowSelectedTop.has(selectedId));
  const belowSelectedMiddle = new Set(selectedMiddleIds.flatMap((selectedId) => [...descendantIds(selectedId)]));
  const selectedTargetIds = [...heldInstances.keys()].filter((selectedId) =>
    !belowSelectedTop.has(selectedId) && !belowSelectedMiddle.has(selectedId));
  const dragRoots = [...selectedTopIds, ...selectedMiddleIds, ...selectedTargetIds];
  clearTreeDragSourceAppearance();
  treeDragRootIds = dragRoots;
  treeDragSummaryCount = dragRoots.length;
  treeDragSummaryLabel = dragRoots.length === 1
    ? String(classById.get(dragRoots[0])?.label || item.label)
    : '複数クラス';
  treeDragRootIds.forEach((rootId) => {
    editTree.querySelectorAll('[data-drag-class-id]').forEach((element) => {
      if (element.dataset.dragClassId === rootId) element.classList.add('is-dragging');
    });
  });
  syncTreeMoveButtonVisibility();
  showTreeDragSummary();
  return activeTreeDragIds.length > 0;
};
const finishTreeDrag = () => {
  clearTreeDragHoverOpen();
  hideTreeDragSummary();
  clearTreeDragSourceAppearance();
  activeTreeAutoScroll = { direction: 0, startedAt: 0 };
  if (!temporaryTreeDragSelection) return;
  if (editUndoStack.length > temporaryTreeDragSelection.historyLength) {
    editUndoStack.at(-1).before = temporaryTreeDragSelection.before;
  } else {
    restoreEditState(temporaryTreeDragSelection.before);
    hasUnsavedChanges = temporaryTreeDragSelection.hadUnsavedChanges;
    syncTreeSelectionAppearance();
    syncTargetButtonAvailability();
    renderInstances();
    render();
  }
  temporaryTreeDragSelection = null;
};
const setTreeDropTarget = (destination) => {
  editTree.querySelectorAll('.is-drop-target').forEach((element) => element.classList.remove('is-drop-target'));
  touchTreeDrag.destination = destination || null;
  destination?.classList.add('is-drop-target');
  scheduleTreeDragHoverOpen(destination);
};
const isTreeSelectionWhitespace = (target, clientX, clientY) => {
  if (target.closest('summary, button, input, select, textarea, a, [data-drag-class-id], .tree-summary-controls')) return false;
  if (editTree.contains(target)) return true;
  const treeBounds = editTree.getBoundingClientRect();
  const firstSummary = editTree.querySelector('.tree-top-class > summary');
  const selectionGutterRight = firstSummary?.getBoundingClientRect().left ?? treeBounds.left;
  return clientX >= 0 && clientX <= selectionGutterRight
    && clientY >= treeBounds.top && clientY <= treeBounds.bottom;
};
const isPinnedTreeClassSummary = (element) => {
  if (!element.matches('.tree-top-class > summary, .tree-middle-class > summary')) return false;
  const styles = getComputedStyle(element);
  if (styles.position !== 'sticky') return false;
  const stickyTop = Number.parseFloat(styles.top);
  return Number.isFinite(stickyTop) && element.getBoundingClientRect().top <= stickyTop + 1;
};
const getTreeSelectionHits = (left, top, right, bottom) => {
  const rect = { left, top, right, bottom };
  return [...editTree.querySelectorAll('.tree-top-class > summary[data-selection-id], .tree-middle-class > summary[data-selection-id], .tree-leaf-class')]
    .filter((element) => {
      if (isUnclassified(classById.get(element.dataset.selectionId))) return false;
      if (isPinnedTreeClassSummary(element)) return false;
      const bounds = element.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0
        && bounds.right >= rect.left && bounds.left <= rect.right
        && bounds.bottom >= rect.top && bounds.top <= rect.bottom;
    })
    .map((element) => element.dataset.selectionId);
};
const getTreeSelectionPlan = (rect) => {
  const hitIds = getTreeSelectionHits(rect.left, rect.top, rect.right, rect.bottom);
  const hitSet = new Set(hitIds);
  const parentByChild = new Map(data.classData.relations.map(({ child, parent }) => [child, parent]));
  const selectionRoots = hitIds.filter((id) => {
    const visited = new Set();
    let parentId = parentByChild.get(id);
    while (parentId && !visited.has(parentId)) {
      if (hitSet.has(parentId)) return false;
      visited.add(parentId);
      parentId = parentByChild.get(parentId);
    }
    return true;
  });
  const affectedItems = [...new Set(selectionRoots.flatMap((id) => [id, ...descendantIds(id)]))]
    .map((id) => classById.get(id))
    .filter((item) => item && !isUnclassified(item));
  const allSelected = affectedItems.length > 0 && affectedItems.every((item) => {
    const kind = classKind(item);
    const selected = kind === 'class' ? heldInstances : kind === 'middle' ? heldMiddleClasses : heldTopClasses;
    return selected.has(item.id);
  });
  return { selectionRoots, affectedItems, allSelected };
};
const clearTreeSelectionPreview = () => {
  editTree?.querySelectorAll('.is-range-select-preview, .is-range-deselect-preview').forEach((element) => {
    element.classList.remove('is-range-select-preview', 'is-range-deselect-preview');
  });
};
const showTreeSelectionPreview = (rect) => {
  clearTreeSelectionPreview();
  const { affectedItems, allSelected } = getTreeSelectionPlan(rect);
  if (!affectedItems.length) return;
  const previewClass = allSelected ? 'is-range-deselect-preview' : 'is-range-select-preview';
  const elementById = new Map([...editTree.querySelectorAll(
    '.tree-top-class > summary[data-selection-id], .tree-middle-class > summary[data-selection-id], .tree-leaf-class[data-selection-id]'
  )].map((element) => [element.dataset.selectionId, element]));
  affectedItems.forEach((item) => elementById.get(item.id)?.classList.add(previewClass));
};
const updateTreeSelectionMarquee = (selection, clientX, clientY) => {
  const startX = (selection.startPageX ?? selection.startX) - window.scrollX;
  const startY = (selection.startPageY ?? selection.startY) - window.scrollY;
  const left = Math.min(startX, clientX);
  const top = Math.min(startY, clientY);
  const right = Math.max(startX, clientX);
  const bottom = Math.max(startY, clientY);
  selection.moved = right - left >= 4 || bottom - top >= 4;
  if (!selection.moved) {
    clearTreeSelectionPreview();
    return;
  }
  if (!treeSelectionMarquee) {
    treeSelectionMarquee = document.createElement('div');
    treeSelectionMarquee.className = 'tree-selection-marquee';
    treeSelectionMarquee.setAttribute('aria-hidden', 'true');
    document.body.append(treeSelectionMarquee);
  }
  treeSelectionMarquee.hidden = false;
  treeSelectionMarquee.style.left = `${left}px`;
  treeSelectionMarquee.style.top = `${top}px`;
  treeSelectionMarquee.style.width = `${right - left}px`;
  treeSelectionMarquee.style.height = `${bottom - top}px`;
  showTreeSelectionPreview({ left, top, right, bottom });
};
const finishTreeSelectionMarquee = (selection, clientX, clientY) => {
  window.clearTimeout(selection.timer);
  if (selection.autoScrollFrame) window.cancelAnimationFrame(selection.autoScrollFrame);
  selection.autoScrollFrame = 0;
  if (!selection.active) {
    clearTreeSelectionPreview();
    if (treeSelectionMarquee) treeSelectionMarquee.hidden = true;
    return;
  }
  updateTreeSelectionMarquee(selection, clientX, clientY);
  if (!selection.moved) {
    clearTreeSelectionPreview();
    if (treeSelectionMarquee) treeSelectionMarquee.hidden = true;
    return;
  }
  const bounds = treeSelectionMarquee.getBoundingClientRect();
  const { selectionRoots, affectedItems, allSelected } = getTreeSelectionPlan(bounds);
  const selectionBefore = snapshotEditState();
  const shouldSelect = !allSelected;
  affectedItems.forEach((item) => {
    const kind = classKind(item);
    const selected = kind === 'class' ? heldInstances : kind === 'middle' ? heldMiddleClasses : heldTopClasses;
    if (shouldSelect) selected.set(item.id, item);
    else selected.delete(item.id);
  });
  if (selectionRoots.length) {
    const lastItem = classById.get(selectionRoots.at(-1));
    heldKindView = classKind(lastItem) === 'class' ? 'target' : classKind(lastItem) === 'middle' ? 'middle' : 'top';
    selectionRangeAnchorId = selectionRoots.at(-1);
  }
  syncTreeSelectionAppearance();
  syncTargetButtonAvailability();
  renderInstances();
  recordEditHistory(selectionBefore, '', allSelected ? '範囲選択解除' : '範囲選択');
  clearTreeSelectionPreview();
  if (treeSelectionMarquee) treeSelectionMarquee.hidden = true;
};
editTreeSelectionRoot?.addEventListener('pointerdown', (event) => {
  if (event.pointerType !== 'mouse' || event.button !== 0
    || !isTreeSelectionWhitespace(event.target, event.clientX, event.clientY)) return;
  const selection = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    startPageX: event.clientX + window.scrollX,
    startPageY: event.clientY + window.scrollY,
    currentX: event.clientX,
    currentY: event.clientY,
    moved: false,
    active: true,
    timer: 0,
    autoScrollState: { direction: 0, startedAt: 0 }
  };
  touchRangeSelection = selection;
  event.preventDefault();
  editTreeSelectionRoot.setPointerCapture(event.pointerId);
});
editTreeSelectionRoot?.addEventListener('pointermove', (event) => {
  if (!touchRangeSelection?.active || touchRangeSelection.pointerId !== event.pointerId) return;
  event.preventDefault();
  touchRangeSelection.currentX = event.clientX;
  touchRangeSelection.currentY = event.clientY;
  updateTreeSelectionMarquee(touchRangeSelection, event.clientX, event.clientY);
  continueTreeSelectionAutoScroll(touchRangeSelection);
});
editTreeSelectionRoot?.addEventListener('pointerup', (event) => {
  if (!touchRangeSelection?.active || touchRangeSelection.pointerId !== event.pointerId) return;
  event.preventDefault();
  finishTreeSelectionMarquee(touchRangeSelection, event.clientX, event.clientY);
  touchRangeSelection = null;
});
editTreeSelectionRoot?.addEventListener('pointercancel', (event) => {
  if (!touchRangeSelection || touchRangeSelection.pointerId !== event.pointerId) return;
  finishTreeSelectionMarquee({ ...touchRangeSelection, active: false }, event.clientX, event.clientY);
  touchRangeSelection = null;
});
editTreeSelectionRoot?.addEventListener('touchstart', (event) => {
  if (event.touches.length !== 1 || !isTreeSelectionWhitespace(event.target,
    event.touches[0].clientX, event.touches[0].clientY)) return;
  const touch = event.touches[0];
  const selection = {
    pointerId: null,
    startX: touch.clientX,
    startY: touch.clientY,
    startPageX: touch.clientX + window.scrollX,
    startPageY: touch.clientY + window.scrollY,
    currentX: touch.clientX,
    currentY: touch.clientY,
    moved: false,
    active: false,
    timer: 0,
    autoScrollState: { direction: 0, startedAt: 0 }
  };
  selection.timer = window.setTimeout(() => {
    if (touchRangeSelection === selection) selection.active = true;
  }, 500);
  touchRangeSelection = selection;
}, { passive: true });
editTreeSelectionRoot?.addEventListener('touchmove', (event) => {
  if (!touchRangeSelection) return;
  const touch = event.touches[0];
  if (!touchRangeSelection.active) {
    if (Math.hypot(touch.clientX - touchRangeSelection.startX, touch.clientY - touchRangeSelection.startY) > 10) {
      window.clearTimeout(touchRangeSelection.timer);
      touchRangeSelection = null;
    }
    return;
  }
  event.preventDefault();
  touchRangeSelection.currentX = touch.clientX;
  touchRangeSelection.currentY = touch.clientY;
  updateTreeSelectionMarquee(touchRangeSelection, touch.clientX, touch.clientY);
  continueTreeSelectionAutoScroll(touchRangeSelection);
}, { passive: false });
editTreeSelectionRoot?.addEventListener('touchend', (event) => {
  if (!touchRangeSelection) return;
  const touch = event.changedTouches[0];
  if (touchRangeSelection.active) event.preventDefault();
  finishTreeSelectionMarquee(touchRangeSelection, touch.clientX, touch.clientY);
  touchRangeSelection = null;
}, { passive: false });
editTreeSelectionRoot?.addEventListener('touchcancel', () => {
  if (!touchRangeSelection) return;
  window.clearTimeout(touchRangeSelection.timer);
  touchRangeSelection = null;
  if (treeSelectionMarquee) treeSelectionMarquee.hidden = true;
});
const scrollTreeDuringDrag = (clientY, autoScrollState = activeTreeAutoScroll) => {
  const edgeSize = 72;
  let direction = 0;
  let proximity = 0;
  if (clientY < edgeSize) {
    direction = -1;
    proximity = Math.min(1, (edgeSize - clientY) / edgeSize);
  } else if (clientY > window.innerHeight - edgeSize) {
    direction = 1;
    proximity = Math.min(1, (clientY - (window.innerHeight - edgeSize)) / edgeSize);
  }
  if (!direction || !proximity) {
    autoScrollState.direction = 0;
    autoScrollState.startedAt = 0;
    return 0;
  }
  const now = performance.now();
  if (autoScrollState.direction !== direction) {
    autoScrollState.direction = direction;
    autoScrollState.startedAt = now;
  }
  const elapsed = Math.max(0, now - autoScrollState.startedAt);
  const speed = Math.min(28, 2 + elapsed * 0.025);
  const delta = direction * Math.max(1, Math.ceil(speed * proximity));
  if (delta) window.scrollBy({ top: delta, behavior: 'auto' });
  return delta;
};
const continueTreeSelectionAutoScroll = (selection) => {
  if (selection.autoScrollFrame) return;
  const scroll = () => {
    selection.autoScrollFrame = 0;
    if (!selection.active || touchRangeSelection !== selection) return;
    if (!scrollTreeDuringDrag(selection.currentY, selection.autoScrollState)) return;
    updateTreeSelectionMarquee(selection, selection.currentX, selection.currentY);
    selection.autoScrollFrame = window.requestAnimationFrame(scroll);
  };
  selection.autoScrollFrame = window.requestAnimationFrame(scroll);
};
const applyTreeDrop = (destination) => {
  const destinationItem = classById.get(destination?.dataset.dragClassId);
  if (!destinationItem) return;
  if (classKind(destinationItem) === 'middle') {
    moveHeldToMiddle(destinationItem.id);
  } else if (classKind(destinationItem) === 'top' && isUnclassified(destinationItem)) {
    if (heldMiddleClasses.size || heldTopClasses.size) {
      logEditAction('未分類には対象クラスだけを移動できます。', 'warn');
      return;
    }
    moveHeldToTop(destinationItem.id);
  } else if (classKind(destinationItem) === 'top') {
    if (heldTopClasses.size) moveHeldToMiddle(destinationItem.id);
    else moveHeldClassesToTop(destinationItem.id);
  }
};
editTree?.addEventListener('dragstart', (event) => {
  const source = event.target.closest('[data-drag-class-id]');
  const id = source?.dataset.dragClassId;
  if (!id || !beginTreeDrag(id)) {
    event.preventDefault();
    return;
  }
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', id);
  showTreeDragSummary(event.clientX, event.clientY);
  if (event.dataTransfer.setDragImage) {
    const transparentDragImage = document.createElement('canvas');
    transparentDragImage.width = 1;
    transparentDragImage.height = 1;
    transparentDragImage.style.cssText = 'position:fixed;left:-10000px;top:-10000px';
    document.body.append(transparentDragImage);
    event.dataTransfer.setDragImage(transparentDragImage, 0, 0);
    window.setTimeout(() => transparentDragImage.remove(), 0);
  }
  source.classList.add('is-dragging');
});
editTree?.addEventListener('dragend', (event) => {
  event.target.closest('[data-drag-class-id]')?.classList.remove('is-dragging');
  setTreeDropTarget(null);
  finishTreeDrag();
  activeTreeDragIds = [];
});
editTree?.addEventListener('dragover', (event) => {
  if (isAiChatOpen()) return;
  if (!activeTreeDragIds.length) return;
  event.preventDefault();
  const destination = event.target.closest('summary[data-drag-class-id]');
  event.dataTransfer.dropEffect = 'move';
  setTreeDropTarget(destination);
});
document.addEventListener('dragover', (event) => {
  if (isAiChatOpen()) return;
  if (!activeTreeDragIds.length) return;
  showTreeDragSummary(event.clientX, event.clientY);
  scrollTreeDuringDrag(event.clientY);
  if (!editTree.contains(event.target)) setTreeDropTarget(null);
});
editTree?.addEventListener('dragleave', (event) => {
  const destination = event.target.closest('summary[data-drag-class-id]');
  if (destination && !destination.contains(event.relatedTarget)) setTreeDropTarget(null);
});
editTree?.addEventListener('drop', (event) => {
  if (isAiChatOpen()) {
    if (activeTreeDragIds.length) {
      event.preventDefault();
      setTreeDropTarget(null);
      finishTreeDrag();
      activeTreeDragIds = [];
    }
    return;
  }
  const destination = event.target.closest('summary[data-drag-class-id]');
  if (!destination || !activeTreeDragIds.length) return;
  event.preventDefault();
  event.stopPropagation();
  applyTreeDrop(destination);
  finishTreeDrag();
});
editTree?.addEventListener('touchstart', (event) => {
  if (isAiChatOpen()) return;
  if (event.touches.length !== 1) return;
  const source = event.target.closest('[data-drag-class-id]');
  const control = event.target.closest('input, button');
  if (control && control !== source) return;
  const id = source?.dataset.dragClassId;
  const touch = event.touches[0];
  if (!id) return;
  if (!classById.has(id)) return;
  touchTreeDrag.source = source;
  touchTreeDrag.startX = touch.clientX;
  touchTreeDrag.startY = touch.clientY;
  touchTreeDrag.active = false;
  touchTreeDrag.timer = window.setTimeout(() => {
    if (!touchTreeDrag.source?.isConnected || !beginTreeDrag(id)) return;
    touchTreeDrag.ids = [...activeTreeDragIds];
    touchTreeDrag.active = true;
    showTreeDragSummary(touch.clientX, touch.clientY);
    touchTreeDrag.source.classList.add('is-dragging');
    document.body.classList.add('is-tree-touch-dragging');
  }, 500);
}, { passive: true });
editTree?.addEventListener('touchmove', (event) => {
  if (!touchTreeDrag.source) return;
  const touch = event.touches[0];
  if (!touchTreeDrag.active) {
    if (Math.hypot(touch.clientX - touchTreeDrag.startX, touch.clientY - touchTreeDrag.startY) > 10) {
      window.clearTimeout(touchTreeDrag.timer);
      touchTreeDrag.source = null;
    }
    return;
  }
  event.preventDefault();
  scrollTreeDuringDrag(touch.clientY);
  showTreeDragSummary(touch.clientX, touch.clientY);
  const element = document.elementFromPoint(touch.clientX, touch.clientY);
  setTreeDropTarget(element?.closest('summary[data-drag-class-id]') || null);
}, { passive: false });
editTree?.addEventListener('touchend', (event) => {
  window.clearTimeout(touchTreeDrag.timer);
  if (touchTreeDrag.active) {
    event.preventDefault();
    if (!isAiChatOpen() && touchTreeDrag.destination && touchTreeDrag.ids.length) applyTreeDrop(touchTreeDrag.destination);
    finishTreeDrag();
    touchTreeDrag.source?.classList.remove('is-dragging');
    document.body.classList.remove('is-tree-touch-dragging');
    setTreeDropTarget(null);
  }
  touchTreeDrag = { timer: 0, source: null, startX: 0, startY: 0, active: false, destination: null, ids: [] };
}, { passive: false });
editTree?.addEventListener('touchcancel', () => {
  window.clearTimeout(touchTreeDrag.timer);
  touchTreeDrag.source?.classList.remove('is-dragging');
  document.body.classList.remove('is-tree-touch-dragging');
  setTreeDropTarget(null);
  finishTreeDrag();
  touchTreeDrag = { timer: 0, source: null, startX: 0, startY: 0, active: false, destination: null, ids: [] };
});
editTree?.addEventListener('contextmenu', (event) => {
  if (touchTreeDrag.active) event.preventDefault();
});

window.addEventListener('class-editor-test-preferences-change', (event) => {
  if (event.detail && 'treeColorIntensity' in event.detail) renderTree();
});
function scheduleTreeRender() {
  if (treeRenderFrame) return;
  treeRenderFrame = requestAnimationFrame(() => {
    treeRenderFrame = 0;
    renderTree();
  });
}
