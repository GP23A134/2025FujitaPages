import { composeProposalOperations, conflictChoicesComplete } from '../../domain/proposal-engine.js';
import { createPreviewReviewGroups } from './review-grouping.js?v=20261209-single-reorganization-review-v1';

const MAX_PROPOSAL_BATCH_OPERATIONS = 100;

export function resolveTemporaryClassReferences(additionOperations, candidateClasses, dependentOperations,
  knownMappings = null, allKnownTemporaryIds = []) {
  const knownTemporaryIds = new Set((additionOperations || [])
    .filter((operation) => operation.type === 'addClass').map((operation) => operation.temporaryId));
  (allKnownTemporaryIds || []).forEach((id) => knownTemporaryIds.add(id));
  const temporaryToReal = new Map(knownMappings instanceof Map
    ? knownMappings
    : Object.entries(knownMappings || {}));
  for (const operation of additionOperations || []) {
    if (operation.type !== 'addClass' || !operation.temporaryId) continue;
    const realId = temporaryToReal.get(operation.temporaryId);
    if (realId && !(candidateClasses || []).some((item) => item.id === realId)) {
      temporaryToReal.delete(operation.temporaryId);
    }
  }
  const operations = (dependentOperations || []).map((operation) => {
    const next = { ...operation };
    for (const key of ['classId', 'parentId', 'destinationId', 'from', 'to']) {
      if (temporaryToReal.has(next[key])) next[key] = temporaryToReal.get(next[key]);
    }
    return next;
  });
  const unresolved = operations.some((operation) => ['classId', 'parentId', 'destinationId', 'from', 'to']
    .some((key) => knownTemporaryIds.has(operation[key])));
  return { operations, temporaryToReal, unresolved };
}

function remapKnownTemporaryReferences(operations, knownMappings, knownTemporaryIds) {
  const mappings = knownMappings instanceof Map ? knownMappings : new Map(Object.entries(knownMappings || {}));
  let unresolved = false;
  const remapped = (operations || []).map((operation) => {
    const next = { ...operation };
    for (const key of ['classId', 'parentId', 'destinationId']) {
      if (mappings.has(next[key])) next[key] = mappings.get(next[key]);
      else if (knownTemporaryIds?.has(next[key])) unresolved = true;
    }
    return next;
  });
  return { operations: remapped, unresolved };
}

function partitionIndependentOperations(operations, relations = []) {
  if (!Array.isArray(operations) || operations.length <= 1) return [operations || []];
  const parent = operations.map((_, index) => index);
  const find = (index) => parent[index] === index ? index : (parent[index] = find(parent[index]));
  const union = (left, right) => { const a = find(left); const b = find(right); if (a !== b) parent[b] = a; };
  const childrenByParent = new Map();
  relations.forEach(({ child, parent: parentId }) => {
    if (!childrenByParent.has(parentId)) childrenByParent.set(parentId, []);
    childrenByParent.get(parentId).push(child);
  });
  const subtreeIds = (rootId) => {
    const ids = new Set(rootId ? [rootId] : []);
    const queue = [...ids];
    while (queue.length) {
      for (const childId of childrenByParent.get(queue.shift()) || []) {
        if (ids.has(childId)) continue;
        ids.add(childId);
        queue.push(childId);
      }
    }
    return ids;
  };
  const accesses = operations.map((operation) => {
    const writes = new Set();
    const reads = new Set();
    if (operation.type === 'addClass') {
      if (operation.temporaryId) writes.add(operation.temporaryId);
      if (operation.parentId) reads.add(operation.parentId);
    } else if (operation.type === 'moveClass') {
      subtreeIds(operation.classId).forEach((id) => writes.add(id));
      if (operation.destinationId) reads.add(operation.destinationId);
    } else if (operation.type === 'moveChildren') {
      subtreeIds(operation.from).forEach((id) => writes.add(id));
      if (operation.to) reads.add(operation.to);
    } else if (operation.type === 'deleteClass') {
      subtreeIds(operation.classId).forEach((id) => writes.add(id));
    } else if (operation.type === 'promoteClass') {
      subtreeIds(operation.classId).forEach((id) => writes.add(id));
    } else if (operation.type === 'renameClass') {
      if (operation.classId) writes.add(operation.classId);
    }
    return { writes, reads };
  });
  for (let left = 0; left < operations.length; left += 1) {
    for (let right = left + 1; right < operations.length; right += 1) {
      const a = accesses[left]; const b = accesses[right];
      const writesOverlap = [...a.writes].some((id) => b.writes.has(id));
      const readWriteOverlap = [...a.writes].some((id) => b.reads.has(id))
        || [...b.writes].some((id) => a.reads.has(id));
      if (writesOverlap || readWriteOverlap) union(left, right);
    }
  }
  const components = new Map();
  operations.forEach((operation, index) => {
    const key = find(index);
    if (!components.has(key)) components.set(key, []);
    components.get(key).push({ index, operation });
  });
  return [...components.values()]
    .sort((a, b) => a[0].index - b[0].index)
    .map((items) => items.sort((a, b) => a.index - b.index));
}

// 提案のプレビュー、操作の選択、対象クラスへの移動・適用を担当します。
// 呼び出し元が検証した提案を表示し、適用操作は利用者の明示操作後にだけ実行します。
export const createProposalPreview = ({
  editor,
  previewDialog,
  closePreview,
  getCurrentConversation,
  getClassLabelsById,
  getClassTypesById,
  getTemporaryLabelsById,
  operationLabel,
  labelFor,
  renderPreviewTypeLegend,
  reportPreviewError,
  stateFingerprint,
  currentDataHash,
  verifyLoadedDataVersion,
  renderConversation,
  setStatus
}) => {
  let previewPlan = null;
  let previewRequestId = 0;
  let previewPageIndex = 0;
  let previewGroups = [];
  const parentGroupThreshold = 5;
  const changeListPageSize = 20;
  const changeListPages = new Map();
  const changeListRenderers = new Map();
  let refreshReviewGroup = null;
  let activeReviewGroupIndex = 0;
  let activeConflictGroupIndex = 0;
  let activeConflictChoiceIndex = 0;
  const proposalOperationsFor = (item) => {
    if (!item) return [];
    if (item.previewOperations) return item.previewOperations;
    if (item.choiceBundleMemberIds?.length) {
      const conversationItems = getCurrentConversation()?.items || [];
      const members = item.choiceBundleMemberIds.map((id) => conversationItems.find((candidate) =>
        candidate.type === 'proposal' && candidate.proposal?.id === id)).filter(Boolean);
      const seen = new Set();
      return [...(item.proposal?.operations || []), ...members.flatMap((member) => member.proposal?.operations || [])]
        .filter((operation) => {
          const key = JSON.stringify(operation);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
    }
    return item.previewOperations || item.proposal?.operations || [];
  };
  const isHierarchyReorganizationProposal = (item) => String(item?.proposal?.id || '').startsWith('hierarchy_reorganization_');
  const hasProposalOperations = (item) => Boolean(item?.proposal?.operations?.length
    || item?.proposal?.conflictGroups?.some((group) => group.choices?.some((choice) => choice.operations?.length)));
  const operationCategory = (operation) => {
    if (operation?.type === 'addClass') return { label: '追加', className: 'is-add' };
    if (operation?.type === 'renameClass') return { label: '改名', className: 'is-rename' };
    if (operation?.type === 'moveClass') return { label: '移動', className: 'is-move' };
    if (operation?.type === 'moveChildren') return { label: '移動', className: 'is-move' };
    if (operation?.type === 'promoteClass') return { label: '上位化', className: 'is-move' };
    if (operation?.type === 'deleteClass') return { label: '削除', className: 'is-delete' };
    return { label: 'その他', className: 'is-other' };
  };
  const countHierarchyTargets = (state) => {
    const classesById = new Map(state.classes.map((item) => [item.id, item]));
    const children = new Map();
    state.relations.forEach(({ child, parent }) => {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(child);
    });
    const totals = new Map(); const direct = new Map(); const visiting = new Set();
    const countFor = (id) => {
      if (totals.has(id)) return totals.get(id);
      if (visiting.has(id)) return 0;
      visiting.add(id);
      let total = 0; let directCount = 0;
      (children.get(id) || []).forEach((childId) => {
        if (classesById.get(childId)?.type === 'class') { total += 1; directCount += 1; }
        else if (classesById.get(childId)) total += countFor(childId);
      });
      visiting.delete(id);
      totals.set(id, total); direct.set(id, directCount);
      return total;
    };
    state.classes.filter((item) => item.type === 'top' || item.type === 'middle').forEach((item) => countFor(item.id));
    return { totals, direct };
  };
  const keepPreviewTreeExpanded = (host) => {
    if (host.dataset.previewTreeStatic === 'true') return;
    host.dataset.previewTreeStatic = 'true';
    const isControl = (target) => target.closest('input, button, a, select, textarea, [role="checkbox"]');
    host.addEventListener('click', (event) => {
      const summary = event.target.closest('summary');
      if (!summary || isControl(event.target)) return;
      event.preventDefault();
    }, true);
    host.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const summary = event.target.closest('summary');
      if (!summary || isControl(event.target)) return;
      event.preventDefault();
    }, true);
  };
  const getPreviewVerticalRanks = (state, visibleIds) => {
    const classesById = new Map(state.classes.filter((item) => visibleIds.has(item.id)).map((item) => [item.id, item]));
    const children = new Map();
    const parentIds = new Set();
    state.relations.forEach(({ child, parent }) => {
      if (!classesById.has(child) || !classesById.has(parent)) return;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(child);
      parentIds.add(child);
    });
    const targetIdsFor = (id) => (children.get(id) || []).filter((childId) => classesById.get(childId)?.type === 'class');
    const hierarchyChildrenFor = (id) => (children.get(id) || []).filter((childId) => classesById.get(childId)
      && classesById.get(childId).type !== 'class');
    const countCache = new Map();
    const countFor = (id, path = new Set()) => {
      if (countCache.has(id)) return countCache.get(id);
      if (path.has(id)) return 0;
      const nextPath = new Set(path).add(id);
      const count = targetIdsFor(id).length + hierarchyChildrenFor(id)
        .reduce((sum, childId) => sum + countFor(childId, nextPath), 0);
      countCache.set(id, count);
      return count;
    };
    const compareHierarchy = (leftId, rightId) => countFor(rightId) - countFor(leftId)
      || String(classesById.get(leftId)?.label || '').localeCompare(String(classesById.get(rightId)?.label || ''), 'ja');
    const compareTargets = (leftId, rightId) => (state.counts?.[rightId] || 0) - (state.counts?.[leftId] || 0)
      || String(classesById.get(leftId)?.label || '').localeCompare(String(classesById.get(rightId)?.label || ''), 'ja');
    const ranks = new Map();
    let rank = 0;
    const visit = (id, path = new Set()) => {
      if (path.has(id) || !classesById.has(id)) return;
      const startRank = rank++;
      const nextPath = new Set(path).add(id);
      hierarchyChildrenFor(id).sort(compareHierarchy).forEach((childId) => visit(childId, nextPath));
      targetIdsFor(id).sort(compareTargets).forEach((targetId) => ranks.set(targetId, rank++));
      ranks.set(id, (startRank + rank - 1) / 2);
    };
    state.classes.filter((item) => item.type === 'top' && !parentIds.has(item.id) && classesById.has(item.id))
      .forEach((item) => visit(item.id));
    return ranks;
  };
  const appendTree = (host, state, affectedIds = new Set(), options = {}) => {
    keepPreviewTreeExpanded(host);
    const classesById = new Map(state.classes.map((item) => [item.id, item]));
    const children = new Map(); const parentIds = new Set();
    state.relations.forEach(({ child, parent }) => {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(child);
      parentIds.add(child);
    });
    const buildNode = (id, path = new Set()) => {
      const item = classesById.get(id);
      if (!item || path.has(id)) return null;
      const nextPath = new Set(path).add(id);
      const node = { id, label: item.label, type: item.type, previewDeleted: Boolean(item.previewDeleted), children: [], targets: [] };
      (children.get(id) || []).forEach((childId) => {
        const child = classesById.get(childId);
        if (!child) return;
        if (child.type === 'class') node.targets.push(child);
        else {
          const childNode = buildNode(childId, nextPath);
          if (childNode) node.children.push(childNode);
        }
      });
      return node;
    };
    const roots = state.classes.filter((item) => item.type === 'top' && !parentIds.has(item.id))
      .map((item) => item.id);
    const orderedRoots = roots.map((id) => buildNode(id)).filter(Boolean).sort((left, right) => {
      const leftRank = options.counterpartRanks?.get(left.id);
      const rightRank = options.counterpartRanks?.get(right.id);
      if (leftRank !== undefined && rightRank !== undefined && leftRank !== rightRank) return leftRank - rightRank;
      if (leftRank !== undefined || rightRank !== undefined) return leftRank !== undefined ? -1 : 1;
      return 0;
    });
    host.classList.add('tree');
    const targetCountFor = (item) => state.counts?.[item.id] || 0;
    const countFor = (node) => node.targets.length + node.children.reduce((sum, child) => sum + countFor(child), 0);
    const indexesFor = (id) => Array.from(options.operationIndexesByClass?.get(id) || []);
    const selectableIndexesFor = (id) => Array.from(options.selectableOperationIndexesByClass?.get(id) || []);
    const compareByCounterpart = (fallback) => (left, right) => {
      const leftRank = options.counterpartRanks?.get(left.id);
      const rightRank = options.counterpartRanks?.get(right.id);
      if (leftRank !== undefined && rightRank !== undefined && leftRank !== rightRank) return leftRank - rightRank;
      if (leftRank !== undefined || rightRank !== undefined) return leftRank !== undefined ? -1 : 1;
      return fallback(left, right);
    };
    const compareChildren = compareByCounterpart((left, right) => countFor(right) - countFor(left)
      || String(left.label || '').localeCompare(String(right.label || ''), 'ja'));
    const compareTargets = compareByCounterpart((left, right) => targetCountFor(right) - targetCountFor(left)
      || String(left.label || '').localeCompare(String(right.label || ''), 'ja'));
    const appendTypeBadges = (host, indexes) => {
      const categories = [...new Map(indexes.map((index) => operationCategory(options.operations?.[index]))
        .filter(Boolean).map((category) => [category.label, category])).values()];
      categories.forEach((category) => {
        host.classList.add(`is-ai-preview-type-${category.className.slice(3)}`);
        const badge = document.createElement('span');
        badge.className = `ai-preview-type-badge ${category.className}`;
        badge.textContent = category.label;
        host.append(badge);
      });
    };
    const makeToggle = (id, label, explicitIndexes = null) => {
      const indexes = (explicitIndexes || selectableIndexesFor(id)).filter((index) => index < (options.commonOperationCount ?? Infinity));
      if (!options.selectable || !indexes.length) return null;
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'ai-preview-change-toggle';
      checkbox.checked = [...indexes].every((index) => !options.excludedOperationIndexes.has(index));
      checkbox.setAttribute('aria-label', `${label}の変更を適用する`);
      checkbox.addEventListener('click', (event) => event.stopPropagation());
      checkbox.addEventListener('change', () => options.onToggle?.(indexes, checkbox.checked));
      return checkbox;
    };
    window.renderHierarchyTree(host, orderedRoots, {
      countFor,
      targetCountFor,
      compareChildren,
      compareTargets,
      isOpen: () => true,
      displayId: () => '',
      decorateSummary: (summary, _content, node) => {
        if (options.countLabelFor) {
          const badge = summary.querySelector('.count-badge');
          const updateBadge = () => { badge.textContent = options.countLabelFor(node); };
          updateBadge();
          summary.parentElement?.addEventListener('toggle', updateBadge);
        }
        const indexes = indexesFor(node.id);
        if (indexes.length) {
          summary.classList.add(indexes.some((index) => options.excludedOperationIndexes.has(index))
            ? 'is-ai-preview-excluded' : 'is-ai-preview-changed');
        }
        const addedIndexes = options.addedOperationIndexesByClass?.get(node.id);
        const checkbox = node.type === 'middle'
          ? (addedIndexes?.length ? makeToggle(node.id, node.label, addedIndexes) : null)
          : makeToggle(node.id, node.label);
        if (checkbox) {
          const controls = document.createElement('span');
          controls.className = 'ai-preview-summary-controls';
          controls.append(checkbox);
          summary.parentElement?.insertBefore(controls, summary.nextSibling);
        }
        appendTypeBadges(summary, indexesFor(node.id));
        if (node.previewDeleted) {
          summary.classList.add('is-ai-preview-deleted');
          const note = document.createElement('span');
          note.className = 'ai-preview-deleted-label';
          const deleteIndex = options.deletionOperationByClass?.get(node.id);
          note.textContent = deleteIndex !== undefined && options.excludedOperationIndexes.has(deleteIndex) ? '削除しない' : '削除予定';
          summary.append(note);
        }
      },
      renderTarget: (item, _parent, depth) => {
        const li = document.createElement('li');
        li.style.setProperty('--tree-level-color', window.treeDepthColor(depth));
        const row = document.createElement('div');
        row.className = 'tree-leaf-class ai-preview-class';
        row.dataset.classId = item.id;
        const indexes = indexesFor(item.id);
        if (affectedIds.has(item.id) && indexes.length) {
          const included = indexes.every((index) => !options.excludedOperationIndexes.has(index));
          if (included) row.classList.add('is-selected', 'is-ai-preview-changed');
          else row.classList.add('is-ai-preview-excluded');
        }
        const selectableIndexes = selectableIndexesFor(item.id);
        if (options.selectable && selectableIndexes.length) {
          const included = selectableIndexes.every((index) => !options.excludedOperationIndexes.has(index));
          row.setAttribute('role', 'checkbox');
          row.setAttribute('aria-checked', String(included));
          row.setAttribute('aria-label', `${item.label}の変更を適用する`);
          row.tabIndex = 0;
          const toggle = () => options.onToggle?.(selectableIndexes, !included);
          row.addEventListener('click', toggle);
          row.addEventListener('keydown', (event) => {
            if (event.key !== ' ' && event.key !== 'Enter') return;
            event.preventDefault();
            toggle();
          });
        }
        const id = document.createElement('span');
        id.className = 'tree-leaf-id';
        const idSegment = String(item.id).split('/').pop();
        const idMatch = idSegment.match(/^([cmt])_0*(\d+)$/);
        id.textContent = idMatch ? `${idMatch[1]}_${Number(idMatch[2])}` : idSegment;
        const label = document.createElement('span');
        label.className = 'tree-leaf-label';
        label.textContent = item.label;
        row.append(id, label);
        appendTypeBadges(row, indexes);
        li.append(row);
        return li;
      },
      afterRender: (container) => window.updateTreeTargetRowStarts(container)
    });
  };
  const previewArrowColors = {
    'is-add': '#16a34a',
    'is-rename': '#2563eb',
    'is-move': '#7c3aed',
    'is-delete': '#dc2626'
  };
  const indexPreviewNodeRows = (host) => {
    const rows = new Map();
    host.querySelectorAll('details[data-class-id]').forEach((item) => {
      rows.set(item.dataset.classId, item.querySelector(':scope > summary'));
    });
    host.querySelectorAll('.ai-preview-class[data-class-id]').forEach((item) => {
      if (!rows.has(item.dataset.classId)) rows.set(item.dataset.classId, item);
    });
    return rows;
  };
  const previewNodeRow = (host, id) => {
    if (!id) return null;
    const detail = host.querySelector(`details[data-class-id="${CSS.escape(id)}"]`);
    if (detail) return detail.querySelector(':scope > summary');
    return host.querySelector(`.ai-preview-class[data-class-id="${CSS.escape(id)}"]`);
  };
  const previewNodeId = (node) => node?.dataset.classId
    || node?.closest('details[data-class-id]')?.dataset.classId || '';
  const renderPreviewArrows = (arrows = []) => {
    const svg = document.getElementById('ai-preview-direction');
    const columns = document.querySelector('.ai-preview-columns');
    const addOrigin = document.getElementById('ai-preview-add-origin');
    const deleteTarget = document.getElementById('ai-preview-delete-target');
    if (!svg || !columns) return;
    const hasAdditions = arrows.some((arrow) => arrow.kind === 'is-add' && !arrow.from);
    const hasDeletions = arrows.some((arrow) => arrow.kind === 'is-delete' && !arrow.to);
    if (addOrigin) addOrigin.hidden = svg.hidden || !hasAdditions;
    if (deleteTarget) deleteTarget.hidden = svg.hidden || !hasDeletions;
    if (svg.hidden) return;
    const routingArrows = arrows.map((arrow) => ({ arrow }));
    const routeLaneKeys = new Set(routingArrows.map(({ arrow }, index) => arrow.kind === 'is-move'
      ? `move:${previewPlan?.afterParents?.get(arrow.to) ?? arrow.to}`
      : `${arrow.kind}:${index}`));
    const routeLaneCount = routeLaneKeys.size;
    const trackGap = 5;
    const bounds = svg.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const laneWidth = Math.max(120, routeLaneCount * trackGap + 24);
    const routingHeight = Math.max(100, routingArrows.length * 3 + 32);
    if (columns.dataset.previewLaneWidth !== String(laneWidth)
      || columns.dataset.previewRoutingHeight !== String(routingHeight)) {
      columns.dataset.previewLaneWidth = String(laneWidth);
      columns.dataset.previewRoutingHeight = String(routingHeight);
      columns.style.setProperty('--ai-preview-arrow-lane-width', `${laneWidth}px`);
      columns.style.minHeight = `${routingHeight}px`;
      requestAnimationFrame(() => renderPreviewArrows(arrows));
      return;
    }
    const width = bounds.width;
    const height = bounds.height;
    const namespace = 'http://www.w3.org/2000/svg';
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.replaceChildren();
    const defs = document.createElementNS(namespace, 'defs');
    Object.entries(previewArrowColors).forEach(([kind, color]) => {
      const marker = document.createElementNS(namespace, 'marker');
      marker.id = `ai-preview-arrowhead-${kind}`;
      marker.setAttribute('viewBox', '0 0 10 10');
      marker.setAttribute('refX', '8');
      marker.setAttribute('refY', '5');
      marker.setAttribute('markerWidth', '6');
      marker.setAttribute('markerHeight', '6');
      marker.setAttribute('orient', 'auto');
      const head = document.createElementNS(namespace, 'path');
      head.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
      head.setAttribute('fill', color);
      marker.append(head);
      defs.append(marker);
    });
    svg.append(defs);
    const before = document.getElementById('ai-preview-before');
    const after = document.getElementById('ai-preview-after');
    const beforeRows = indexPreviewNodeRows(before);
    const afterRows = indexPreviewNodeRows(after);
    const rowBoundsCache = new WeakMap();
    const boundsForRow = (row) => {
      if (!row) return null;
      let rowBounds = rowBoundsCache.get(row);
      if (!rowBounds) {
        rowBounds = row.getBoundingClientRect();
        rowBoundsCache.set(row, rowBounds);
      }
      return rowBounds;
    };
    const beforeBounds = before.getBoundingClientRect();
    const afterBounds = after.getBoundingClientRect();
    if (addOrigin) {
      const columnsBounds = columns.getBoundingClientRect();
      addOrigin.style.top = `${beforeBounds.top - columnsBounds.top}px`;
    }
    const addOriginBounds = hasAdditions ? addOrigin?.getBoundingClientRect() : null;
    const deleteTargetBounds = hasDeletions ? deleteTarget?.getBoundingClientRect() : null;
    const gutterLeft = beforeBounds.right - bounds.left;
    const gutterRight = afterBounds.left - bounds.left;
    const routes = routingArrows.map(({ arrow }) => {
      const color = previewArrowColors[arrow.kind];
      if (!color) return null;
      const source = arrow.kind === 'is-add' && !arrow.from
        ? addOriginBounds : boundsForRow(beforeRows.get(arrow.from));
      const target = arrow.kind === 'is-delete' && !arrow.to
        ? deleteTargetBounds : boundsForRow(afterRows.get(arrow.to));
      if (!source && !target) return null;
      return { arrow, color, source, target };
    }).filter(Boolean).sort((left, right) => {
      const leftSourceY = left.source ? left.source.top + left.source.height / 2 : left.target?.top ?? 0;
      const leftTargetY = left.target ? left.target.top + left.target.height / 2 : left.source?.top ?? 0;
      const rightSourceY = right.source ? right.source.top + right.source.height / 2 : right.target?.top ?? 0;
      const rightTargetY = right.target ? right.target.top + right.target.height / 2 : right.source?.top ?? 0;
      return leftSourceY + leftTargetY - rightSourceY - rightTargetY || leftSourceY - rightSourceY;
    });
    const moveLaneGroups = new Map();
    const laneGroups = [];
    routes.forEach((route, index) => {
      if (route.arrow.kind !== 'is-move') {
        laneGroups.push({ routes: [route], firstIndex: index, sourceY: null });
        return;
      }
      const parentId = previewPlan?.afterParents?.get(route.arrow.to) ?? null;
      const key = parentId;
      let group = moveLaneGroups.get(key);
      if (!group) {
        group = {
          routes: [],
          firstIndex: index,
          sourceY: route.source ? route.source.top + route.source.height / 2 : Number.POSITIVE_INFINITY,
        };
        moveLaneGroups.set(key, group);
        laneGroups.push(group);
      }
      group.routes.push(route);
      group.firstIndex = Math.min(group.firstIndex, index);
      if (route.source) group.sourceY = Math.min(group.sourceY, route.source.top + route.source.height / 2);
    });
    laneGroups.sort((left, right) => {
      if (left.sourceY !== null && right.sourceY !== null) return left.sourceY - right.sourceY;
      if (left.sourceY !== null) return -1;
      if (right.sourceY !== null) return 1;
      return left.firstIndex - right.firstIndex;
    });
    let nextLaneIndex = 0;
    laneGroups.forEach((group) => {
      const laneIndex = nextLaneIndex++;
      group.routes.forEach((route) => { route.laneIndex = laneIndex; });
    });
    const trackBankInset = Math.max(0, (gutterRight - gutterLeft - laneGroups.length * trackGap) / 2);
    const assignPorts = (side) => {
      const groups = new Map();
      routes.forEach((route, index) => {
        const rect = route[side];
        if (!rect) return;
        const center = rect.top + rect.height / 2;
        const key = Math.round(center);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ route, index, rect });
      });
      groups.forEach((entries) => {
        let range = Number.POSITIVE_INFINITY;
        entries.forEach(({ rect }) => { range = Math.min(range, Math.max(0, rect.height - 4)); });
        const step = entries.length > 1 ? Math.min(4, range / (entries.length - 1)) : 0;
        entries.forEach(({ route, index }, position) => {
          route[side === 'source' ? 'startY' : 'endY'] = route[side].top + route[side].height / 2 - bounds.top
            + (position - (entries.length - 1) / 2) * step;
        });
      });
    };
    assignPorts('source');
    assignPorts('target');
    const routePaths = document.createDocumentFragment();
    const appendRoutePath = ({ commands, arrow, color, marker = true }) => {
      const path = document.createElementNS(namespace, 'path');
      path.setAttribute('d', commands.join(' '));
      path.setAttribute('transform', `translate(${arrow.kind === 'is-move' ? -1.5 : -1} 0)`);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', color);
      path.setAttribute('stroke-width', '1.5');
      path.setAttribute('stroke-linejoin', 'round');
      if (marker) path.setAttribute('marker-end', `url(#ai-preview-arrowhead-${arrow.kind})`);
      path.dataset.operationIndex = String(arrow.operationIndex);
      if (arrow.excluded) path.setAttribute('stroke-dasharray', '4 3');
      if (arrow.excluded) path.setAttribute('opacity', '0.45');
      routePaths.append(path);
    };
    routes.forEach(({ arrow, color, source, target, laneIndex }, index) => {
      const laneX = gutterLeft + trackBankInset + (laneGroups.length - laneIndex - 0.5) * trackGap;
      const channelY = height * (index + 1) / (routes.length + 1);
      const isAddition = arrow.kind === 'is-add' && !arrow.from;
      const sourceOffset = ['is-rename', 'is-move'].includes(arrow.kind) ? 2.5 : 0;
      const startX = source ? (isAddition ? source.left + source.width / 2 : source.right) - bounds.left + sourceOffset : laneX;
      const targetArrowOffset = ['is-add', 'is-rename'].includes(arrow.kind) ? 13 : 14;
      const endX = target ? target.left - bounds.left - targetArrowOffset : laneX;
      const startY = isAddition && source
        ? source.bottom - bounds.top
        : routes[index].startY ?? (target ? target.top + target.height / 2 - bounds.top : channelY);
      const endY = routes[index].endY ?? (source ? source.top + source.height / 2 - bounds.top : channelY);
      if (arrow.kind === 'is-move' && source && target) {
        appendRoutePath({ commands: [`M ${startX} ${startY} H ${laneX} V ${endY} H ${endX}`], arrow, color });
        return;
      }
      const commands = [];
      if (isAddition && source && target) {
        commands.push(`M ${startX} ${startY} V ${endY} H ${endX}`);
      } else {
        if (source) commands.push(`M ${startX} ${startY} H ${laneX}`);
        else commands.push(`M ${laneX} ${channelY}`);
        if (target) commands.push(`V ${endY} H ${endX}`);
        else commands.push(`V ${channelY}`);
      }
      appendRoutePath({ commands, arrow, color });
    });
    svg.append(routePaths);
  };
  const clearPreviewHover = () => {
    document.querySelectorAll([
      '#ai-preview-before .is-ai-preview-hover-related',
      '#ai-preview-after .is-ai-preview-hover-related',
      '#ai-preview-before .is-ai-preview-hover-parent',
      '#ai-preview-after .is-ai-preview-hover-parent',
      '#ai-preview-before .is-ai-preview-wire-related',
      '#ai-preview-after .is-ai-preview-wire-related',
      '.ai-preview-change-item.is-ai-preview-change-hovered'
    ].join(', '))
      .forEach((node) => {
        node.classList.remove('is-ai-preview-hover-related', 'is-ai-preview-hover-parent',
          'is-ai-preview-wire-related', 'is-ai-preview-change-hovered');
      });
    document.querySelectorAll('#ai-preview-direction .is-ai-preview-arrow-hovered')
      .forEach((path) => path.classList.remove('is-ai-preview-arrow-hovered'));
    document.getElementById('ai-preview-add-origin')?.classList.remove('is-ai-preview-hover-related');
    document.getElementById('ai-preview-delete-target')?.classList.remove('is-ai-preview-hover-related');
  };
  const highlightParentConnection = (host, classId, parentByChild) => {
    const node = previewNodeRow(host, classId);
    if (!node) return;
    const row = node.closest('li');
    row?.classList.add('is-ai-preview-wire-related');
    const parentId = parentByChild.get(classId);
    if (!parentId) return;
    previewNodeRow(host, parentId)?.closest('details')
      ?.querySelector(':scope > .tree-level-rows')?.classList.add('is-ai-preview-wire-related');
  };
  const highlightMoveParent = (host, childId, parentByChild) => {
    const parentId = parentByChild.get(childId);
    if (parentId) previewNodeRow(host, parentId)?.classList.add('is-ai-preview-hover-parent');
  };
  const highlightMoveArrows = (arrows) => {
    const beforeHost = document.getElementById('ai-preview-before');
    const afterHost = document.getElementById('ai-preview-after');
    arrows.filter((arrow) => arrow.kind === 'is-move').forEach((arrow) => {
      highlightParentConnection(beforeHost, arrow.from, previewPlan.beforeParents);
      highlightParentConnection(afterHost, arrow.to, previewPlan.afterParents);
      highlightMoveParent(beforeHost, arrow.from, previewPlan.beforeParents);
      highlightMoveParent(afterHost, arrow.to, previewPlan.afterParents);
    });
  };
  const highlightMoveOperation = (operationIndex, row = null) => {
    clearPreviewHover();
    const matchingArrows = (previewPlan?.arrows || []).filter((arrow) => arrow.operationIndex === operationIndex
      && arrow.kind === 'is-move');
    if (!matchingArrows.length) return;
    row?.classList.add('is-ai-preview-change-hovered');
    const beforeHost = document.getElementById('ai-preview-before');
    const afterHost = document.getElementById('ai-preview-after');
    const arrowSvg = document.getElementById('ai-preview-direction');
    matchingArrows.forEach((arrow) => {
      previewNodeRow(beforeHost, arrow.from)?.classList.add('is-ai-preview-hover-related');
      previewNodeRow(afterHost, arrow.to)?.classList.add('is-ai-preview-hover-related');
      highlightParentConnection(beforeHost, arrow.from, previewPlan.beforeParents);
      highlightParentConnection(afterHost, arrow.to, previewPlan.afterParents);
      arrowSvg.querySelectorAll(`[data-operation-index="${arrow.operationIndex}"]`)
        .forEach((path) => path.classList.add('is-ai-preview-arrow-hovered'));
    });
    highlightMoveArrows(matchingArrows);
  };
  const highlightPreviewTarget = (target) => {
    clearPreviewHover();
    if (!target) return;
    const targetId = previewNodeId(target);
    const matchingArrows = (previewPlan?.arrows || []).filter((arrow) => arrow.to === targetId);
    if (!matchingArrows.length) return;
    target.classList.add('is-ai-preview-hover-related');
    const sourceHost = document.getElementById('ai-preview-before');
    const arrowSvg = document.getElementById('ai-preview-direction');
    matchingArrows.forEach((arrow) => {
      const source = previewNodeRow(sourceHost, arrow.from);
      source?.classList.add('is-ai-preview-hover-related');
      highlightParentConnection(sourceHost, arrow.from, previewPlan.beforeParents);
      highlightParentConnection(document.getElementById('ai-preview-after'), arrow.to, previewPlan.afterParents);
      if (!arrow.from && arrow.kind === 'is-add') document.getElementById('ai-preview-add-origin')?.classList.add('is-ai-preview-hover-related');
      if (arrow.kind === 'is-delete' && !arrow.to) document.getElementById('ai-preview-delete-target')?.classList.add('is-ai-preview-hover-related');
      arrowSvg.querySelectorAll(`[data-operation-index="${arrow.operationIndex}"]`)
        .forEach((path) => path.classList.add('is-ai-preview-arrow-hovered'));
    });
    highlightMoveArrows(matchingArrows);
  };
  const highlightPreviewSource = (sourceTarget) => {
    clearPreviewHover();
    if (!sourceTarget) return;
    const sourceId = previewNodeId(sourceTarget);
    const matchingArrows = (previewPlan?.arrows || []).filter((arrow) => arrow.from === sourceId);
    if (!matchingArrows.length) return;
    sourceTarget.classList.add('is-ai-preview-hover-related');
    const beforeHost = document.getElementById('ai-preview-before');
    const afterHost = document.getElementById('ai-preview-after');
    const arrowSvg = document.getElementById('ai-preview-direction');
    matchingArrows.forEach((arrow) => {
      previewNodeRow(afterHost, arrow.to)?.classList.add('is-ai-preview-hover-related');
      highlightParentConnection(beforeHost, sourceId, previewPlan.beforeParents);
      highlightParentConnection(afterHost, arrow.to, previewPlan.afterParents);
      if (arrow.kind === 'is-delete' && !arrow.to) document.getElementById('ai-preview-delete-target')?.classList.add('is-ai-preview-hover-related');
      arrowSvg.querySelectorAll(`[data-operation-index="${arrow.operationIndex}"]`)
        .forEach((path) => path.classList.add('is-ai-preview-arrow-hovered'));
    });
    highlightMoveArrows(matchingArrows);
  };
  const highlightPreviewAdditions = () => {
    clearPreviewHover();
    const addOrigin = document.getElementById('ai-preview-add-origin');
    const afterHost = document.getElementById('ai-preview-after');
    const arrowSvg = document.getElementById('ai-preview-direction');
    const additions = (previewPlan?.arrows || []).filter((arrow) => arrow.kind === 'is-add' && !arrow.from);
    if (!addOrigin || !additions.length) return;
    addOrigin.classList.add('is-ai-preview-hover-related');
    additions.forEach((arrow) => {
      previewNodeRow(afterHost, arrow.to)?.classList.add('is-ai-preview-hover-related');
      highlightParentConnection(afterHost, arrow.to, previewPlan.afterParents);
      arrowSvg.querySelectorAll(`[data-operation-index="${arrow.operationIndex}"]`)
        .forEach((path) => path.classList.add('is-ai-preview-arrow-hovered'));
    });
  };
  const highlightPreviewDeletions = () => {
    clearPreviewHover();
    const deleteTarget = document.getElementById('ai-preview-delete-target');
    const beforeHost = document.getElementById('ai-preview-before');
    const arrowSvg = document.getElementById('ai-preview-direction');
    const deletions = (previewPlan?.arrows || []).filter((arrow) => arrow.kind === 'is-delete' && !arrow.to);
    if (!deleteTarget || !deletions.length) return;
    deleteTarget.classList.add('is-ai-preview-hover-related');
    deletions.forEach((arrow) => {
      previewNodeRow(beforeHost, arrow.from)?.classList.add('is-ai-preview-hover-related');
      highlightParentConnection(beforeHost, arrow.from, previewPlan.beforeParents);
      arrowSvg.querySelectorAll(`[data-operation-index="${arrow.operationIndex}"]`)
        .forEach((path) => path.classList.add('is-ai-preview-arrow-hovered'));
    });
  };
  const addOrigin = document.getElementById('ai-preview-add-origin');
  addOrigin?.addEventListener('pointerenter', highlightPreviewAdditions);
  addOrigin?.addEventListener('pointerleave', clearPreviewHover);
  const deleteTarget = document.getElementById('ai-preview-delete-target');
  deleteTarget?.addEventListener('pointerenter', highlightPreviewDeletions);
  deleteTarget?.addEventListener('pointerleave', clearPreviewHover);
  const beforeTree = document.getElementById('ai-preview-before');
  beforeTree.addEventListener('pointerover', (event) => {
    const target = event.target.closest('.ai-preview-class[data-class-id], .tree-top-class > summary, .tree-middle-class > summary');
    if (!target || !beforeTree.contains(target)) return;
    if (event.relatedTarget instanceof Node && target.contains(event.relatedTarget)) return;
    highlightPreviewSource(target);
  });
  beforeTree.addEventListener('pointerout', (event) => {
    const target = event.target.closest('.ai-preview-class[data-class-id], .tree-top-class > summary, .tree-middle-class > summary');
    if (!target || !beforeTree.contains(target)) return;
    if (event.relatedTarget instanceof Node && target.contains(event.relatedTarget)) return;
    clearPreviewHover();
  });
  const afterTree = document.getElementById('ai-preview-after');
  afterTree.addEventListener('pointerover', (event) => {
    const target = event.target.closest('.ai-preview-class[data-class-id], .tree-top-class > summary, .tree-middle-class > summary');
    if (!target || !afterTree.contains(target)) return;
    if (event.relatedTarget instanceof Node && target.contains(event.relatedTarget)) return;
    highlightPreviewTarget(target);
  });
  afterTree.addEventListener('pointerout', (event) => {
    const target = event.target.closest('.ai-preview-class[data-class-id], .tree-top-class > summary, .tree-middle-class > summary');
    if (!target || !afterTree.contains(target)) return;
    if (event.relatedTarget instanceof Node && target.contains(event.relatedTarget)) return;
    clearPreviewHover();
  });
  const bindChangeListHover = (list) => {
    const rowFor = (event) => event.target.closest('.ai-preview-change-item[data-operation-index]');
    list.addEventListener('pointerover', (event) => {
      const row = rowFor(event);
      if (!row || !list.contains(row) || (event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) return;
      const operation = proposalOperationsFor(previewPlan?.proposalItem)[Number(row.dataset.operationIndex)];
      if (operation?.type === 'moveClass' || operation?.type === 'moveChildren') {
        highlightMoveOperation(Number(row.dataset.operationIndex), row);
      } else clearPreviewHover();
    });
    list.addEventListener('pointerout', (event) => {
      const row = rowFor(event);
      if (!row || !list.contains(row) || (event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) return;
      clearPreviewHover();
    });
    list.addEventListener('focusin', (event) => {
      const row = rowFor(event);
      if (!row || !list.contains(row)) return;
      const operation = proposalOperationsFor(previewPlan?.proposalItem)[Number(row.dataset.operationIndex)];
      if (operation?.type === 'moveClass' || operation?.type === 'moveChildren') {
        highlightMoveOperation(Number(row.dataset.operationIndex), row);
      } else clearPreviewHover();
    });
    list.addEventListener('focusout', (event) => {
      const row = rowFor(event);
      if (!row || !list.contains(row) || (event.relatedTarget instanceof Node && row.contains(event.relatedTarget))) return;
      clearPreviewHover();
    });
  };
  bindChangeListHover(document.getElementById('ai-preview-change-list'));
  bindChangeListHover(document.getElementById('ai-preview-final-change-list'));
  const updatePreviewSelection = (proposalItem, update) => {
    const previous = new Set(proposalItem.excludedOperationIndexes);
    update();
    const operations = proposalOperationsFor(proposalItem);
    const additionIndexByTemporaryId = new Map(operations
      .map((operation, index) => operation.type === 'addClass' && operation.temporaryId
        ? [operation.temporaryId, index] : null)
      .filter(Boolean));
    const prerequisites = operations.map((operation) => {
      const temporaryReferences = operation.type === 'addClass' ? [operation.parentId]
        : operation.type === 'moveClass' ? [operation.destinationId]
          : operation.type === 'moveChildren' ? [operation.to] : [];
      return new Set(temporaryReferences.map((id) => additionIndexByTemporaryId.get(id)
        ).filter((index) => Number.isInteger(index)));
    });
    const dependents = prerequisites.map(() => new Set());
    prerequisites.forEach((requiredIndexes, operationIndex) => requiredIndexes.forEach((requiredIndex) => {
      dependents[requiredIndex].add(operationIndex);
    }));
    const nextExcluded = new Set(proposalItem.excludedOperationIndexes);
    const changedIndexes = operations.map((_, index) => index)
      .filter((index) => previous.has(index) !== nextExcluded.has(index));
    const visit = (start, edges, action) => {
      const pending = [start];
      const visited = new Set();
      while (pending.length) {
        const index = pending.pop();
        if (visited.has(index)) continue;
        visited.add(index);
        action(index);
        pending.push(...edges[index]);
      }
    };
    changedIndexes.forEach((index) => {
      if (nextExcluded.has(index)) {
        visit(index, dependents, (dependentIndex) => nextExcluded.add(dependentIndex));
      } else {
        visit(index, prerequisites, (requiredIndex) => nextExcluded.delete(requiredIndex));
      }
    });
    proposalItem.excludedOperationIndexes = nextExcluded;
    void showPreview(proposalItem, false, true).catch((error) => {
      proposalItem.excludedOperationIndexes = previous;
      reportPreviewError(error);
      void showPreview(proposalItem, false, true).catch(reportPreviewError);
    });
  };
  const hierarchyPathFor = (state, id) => {
    const classesById = new Map(state.classes.map((item) => [item.id, item]));
    const parentByChild = new Map(state.relations.map(({ child, parent }) => [child, parent]));
    const labelCounts = new Map();
    state.classes.forEach((item) => labelCounts.set(item.label, (labelCounts.get(item.label) || 0) + 1));
    const segments = [];
    const seen = new Set();
    let current = id;
    while (current && classesById.has(current) && !seen.has(current)) {
      seen.add(current);
      const item = classesById.get(current);
      const shortId = current.split('/').pop();
      segments.unshift(labelCounts.get(item.label) > 1 ? `${item.label} [${shortId}]` : item.label);
      current = parentByChild.get(current);
    }
    return segments.join(' › ');
  };
  const renderPreviewChangeList = (proposalItem, indexes, listId, detailFor = () => '', allowDestinationEdit = false) => {
    const list = document.getElementById(listId);
    changeListRenderers.set(listId, () => renderPreviewChangeList(proposalItem, indexes, listId, detailFor, allowDestinationEdit));
    const pageCount = Math.max(1, Math.ceil(indexes.length / changeListPageSize));
    const page = Math.max(0, Math.min(changeListPages.get(listId) || 0, pageCount - 1));
    changeListPages.set(listId, page);
    const pageIndexes = indexes.slice(page * changeListPageSize, (page + 1) * changeListPageSize);
    const rows = pageIndexes.map((index) => {
      const operation = proposalOperationsFor(proposalItem)[index];
      const excluded = proposalItem.excludedOperationIndexes.has(index);
      const completed = (proposalItem.executionJob?.completedOperationIndexes || []).includes(index);
      const row = document.createElement('li');
      row.className = `ai-preview-change-item${excluded ? ' is-excluded' : ''}`;
      row.dataset.operationIndex = String(index);
      const rowControl = document.createElement('label');
      rowControl.className = 'ai-preview-change-label';
      if (operation.type === 'moveClass' || operation.type === 'moveChildren') {
        row.tabIndex = 0;
        row.setAttribute('aria-label', operationLabel(operation));
      }
      const toggle = document.createElement('input');
      toggle.type = 'checkbox'; toggle.checked = !excluded;
      toggle.disabled = proposalItem.status === 'applied' || completed
        || index >= (proposalItem.proposal.operations || []).length;
      toggle.setAttribute('aria-label', `${operationLabel(operation)}を適用する`);
      toggle.addEventListener('change', () => updatePreviewSelection(proposalItem, () => {
        if (toggle.checked) proposalItem.excludedOperationIndexes.delete(index);
        else proposalItem.excludedOperationIndexes.add(index);
      }));
      const text = document.createElement('span'); text.className = 'ai-preview-change-text'; text.textContent = operationLabel(operation);
      const detailText = detailFor(operation);
      if (detailText) {
        const detail = document.createElement('span');
        detail.className = 'ai-preview-change-detail';
        detail.textContent = detailText;
        text.append(detail);
      }
      const type = document.createElement('span'); type.className = `ai-preview-type-badge ${operationCategory(operation).className}`;
      const category = operationCategory(operation);
      type.textContent = category.label;
      if (['is-add', 'is-delete'].includes(category.className)) {
        type.classList.add('is-circular-action');
        type.textContent = category.className === 'is-add' ? '+' : '−';
        type.setAttribute('aria-label', category.label);
        type.title = category.label;
      }
      const status = document.createElement('span'); status.className = 'ai-preview-change-status'; status.textContent = excluded ? '除外' : '適用';
      rowControl.append(type);
      if (allowDestinationEdit && operation.type === 'moveClass') {
        const state = editor.getState();
        const allowedDestinationTypes = new Set(['top', 'middle']);
        const availableIds = new Set(proposalItem.availableIds || []);
        const parentByChild = new Map(state.relations.map(({ child, parent }) => [child, parent]));
        const proposedParentByTemporaryId = new Map(proposalOperationsFor(proposalItem)
          .filter((candidate) => candidate.type === 'addClass' && candidate.temporaryId)
          .map((candidate) => [candidate.temporaryId, candidate.parentId || null]));
        const createsCycle = (destinationId) => {
          const visited = new Set();
          let currentId = destinationId;
          while (currentId && !visited.has(currentId)) {
            if (currentId === operation.classId) return true;
            visited.add(currentId);
            currentId = parentByChild.get(currentId) || proposedParentByTemporaryId.get(currentId) || null;
          }
          return false;
        };
        const destinations = [
          ...state.classes.filter((item) => availableIds.has(item.id) && allowedDestinationTypes.has(item.type)
            && !createsCycle(item.id)),
          ...proposalOperationsFor(proposalItem)
            .filter((candidate) => candidate.type === 'addClass' && candidate.temporaryId
              && allowedDestinationTypes.has(candidate.classType) && !createsCycle(candidate.temporaryId))
            .map((candidate) => ({ id: candidate.temporaryId, label: candidate.label || '新しい分類', type: candidate.classType }))
        ];
        const destination = document.createElement('select');
        destination.className = 'ai-preview-destination-select';
        destination.setAttribute('aria-label', `${operationLabel(operation)}の移動先`);
        destinations.forEach((item) => {
          const option = document.createElement('option');
          option.value = item.id;
          option.textContent = `${item.label}（${item.type === 'top' ? '上位' : '中間'}）`;
          option.selected = item.id === operation.destinationId;
          destination.append(option);
        });
        if (!destinations.some((item) => item.id === operation.destinationId)) {
          const option = document.createElement('option');
          option.value = operation.destinationId || '';
          option.textContent = `現在の提案先：${operation.destinationId || '不明'}`;
          option.selected = true;
          destination.prepend(option);
        }
        destination.disabled = proposalItem.status === 'applied';
        destination.addEventListener('change', () => {
          const previousDestinationId = operation.destinationId;
          operation.destinationId = destination.value;
          void showPreview(proposalItem).catch((error) => {
            operation.destinationId = previousDestinationId;
            reportPreviewError(error);
            if (previewDialog.open) void showPreview(proposalItem).catch(reportPreviewError);
          });
        });
        rowControl.append(destination);
      }
      rowControl.append(toggle, text, status);
      row.append(rowControl);
      return row;
    });
    list.replaceChildren(...rows);
    let pagination = list.nextElementSibling;
    if (!pagination?.classList.contains('ai-preview-list-pagination')) {
      pagination = document.createElement('nav');
      pagination.className = 'ai-preview-list-pagination';
      pagination.setAttribute('aria-label', '変更一覧のページ');
      list.insertAdjacentElement('afterend', pagination);
    }
    pagination.replaceChildren();
    if (indexes.length > changeListPageSize) {
      const previous = document.createElement('button');
      previous.type = 'button';
      previous.textContent = '前の20件';
      previous.disabled = page === 0;
      previous.addEventListener('click', () => {
        changeListPages.set(listId, page - 1);
        changeListRenderers.get(listId)?.();
      });
      const position = document.createElement('span');
      const start = page * changeListPageSize + 1;
      const end = Math.min(indexes.length, start + changeListPageSize - 1);
      position.textContent = `${start}〜${end}件 / 全${indexes.length}件`;
      position.setAttribute('aria-live', 'polite');
      const next = document.createElement('button');
      next.type = 'button';
      next.textContent = '次の20件';
      next.disabled = page >= pageCount - 1;
      next.addEventListener('click', () => {
        changeListPages.set(listId, page + 1);
        changeListRenderers.get(listId)?.();
      });
      pagination.append(previous, position, next);
    }
  };
  const buildPreviewGroups = (proposalItem) => {
    const operations = proposalOperationsFor(proposalItem);
    const isReorganization = isHierarchyReorganizationProposal(proposalItem);
    const state = editor.getState();
    const labels = new Map(state.classes.map((item) => [item.id, item.label]));
    const additionsByTemporaryId = new Map();
    operations.forEach((operation) => {
      if (operation.type === 'addClass' && operation.temporaryId) {
        labels.set(operation.temporaryId, operation.label || '新しい分類');
        additionsByTemporaryId.set(operation.temporaryId, operation);
      }
    });
    const temporaryRootById = new Map();
    const temporaryRoot = (id, visiting = new Set()) => {
      if (!id || !additionsByTemporaryId.has(id) || visiting.has(id)) return null;
      if (temporaryRootById.has(id)) return temporaryRootById.get(id);
      const nextVisiting = new Set(visiting).add(id);
      const parentId = additionsByTemporaryId.get(id)?.parentId;
      const rootId = additionsByTemporaryId.has(parentId) ? temporaryRoot(parentId, nextVisiting) || id : id;
      temporaryRootById.set(id, rootId);
      return rootId;
    };
    const groups = new Map();
    operations.forEach((operation, index) => {
      let destinationId = null;
      if (operation.type === 'moveClass' || operation.type === 'promoteClass') destinationId = operation.destinationId;
      else if (operation.type === 'moveChildren') destinationId = operation.to;
      else if (operation.type === 'addClass') destinationId = operation.parentId;
      const referencedTemporaryId = operation.type === 'addClass' ? operation.temporaryId
        : operation.type === 'moveClass' ? operation.destinationId
          : operation.type === 'moveChildren' ? operation.to : null;
      const temporaryRootId = temporaryRoot(referencedTemporaryId);
      const groupDestinationId = temporaryRootId || destinationId;
      const destinationLabel = groupDestinationId && labels.get(groupDestinationId);
      const key = temporaryRootId ? `temporary-root:${temporaryRootId}`
        : destinationId ? `destination:${destinationId}` : 'structure';
      const title = groupDestinationId
        ? `親クラス：${destinationLabel || groupDestinationId.split('/').pop()}${temporaryRootId ? '（新設階層）' : ''}`
        : '親クラスを持たない構造変更';
      if (!groups.has(key)) groups.set(key, {
        key, kind: groupDestinationId ? 'destination' : 'structure', destinationId: groupDestinationId, indexes: [], title
      });
      groups.get(key).indexes.push(index);
    });
    activeReviewGroupIndex = Math.min(activeReviewGroupIndex, Math.max(0, groups.size - 1));
    const grouped = [...groups.values()];
    return createPreviewReviewGroups(operations, isReorganization, grouped, parentGroupThreshold);
  };
  const renderPreviewGroupOverview = (proposalItem) => {
    const host = document.getElementById('ai-preview-group-overview');
    if (!host) return;
    host.hidden = previewGroups.length <= 1;
    const hint = document.querySelector('.ai-preview-group-hint');
    if (hint) {
      hint.hidden = previewGroups.length <= 1;
      hint.textContent = `同じ親クラスへの変更が${parentGroupThreshold}件以上ある場合、一覧を親クラスごとにまとめます。左右の階層図は提案全体を表示します。`;
    }
    if (host.hidden) { host.replaceChildren(); return; }
    host.replaceChildren(...previewGroups.map((group) => {
      const row = document.createElement('li');
      const title = document.createElement('button');
      title.type = 'button';
      title.className = 'ai-preview-review-group-button';
      title.dataset.reviewGroupIndex = String(previewGroups.indexOf(group));
      title.setAttribute('aria-pressed', String(previewGroups.indexOf(group) === activeReviewGroupIndex));
      title.textContent = group.title;
      const state = document.createElement('span');
      const included = group.indexes.filter((index) => !proposalItem.excludedOperationIndexes.has(index)).length;
      state.textContent = included ? `適用 ${included}/${group.indexes.length}件` : `除外 ${group.indexes.length}件`;
      row.append(title, state);
      return row;
    }));
  };
  document.getElementById('ai-preview-group-overview')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-review-group-index]');
    if (!button || !previewPlan) return;
    activeReviewGroupIndex = Number(button.dataset.reviewGroupIndex);
    if (!isHierarchyReorganizationProposal(previewPlan.proposalItem) && refreshReviewGroup) {
      refreshReviewGroup();
      return;
    }
    void showPreview(previewPlan.proposalItem, false, true).catch(reportPreviewError);
  });
  const updateConflictControls = (proposalItem) => {
    const groups = proposalItem.proposal.conflictGroups || [];
    const selector = document.getElementById('ai-preview-conflict-selector');
    selector.hidden = groups.length === 0 || proposalItem.status === 'applied';
    if (!groups.length || proposalItem.status === 'applied') return;
    const group = groups[activeConflictGroupIndex];
    const choices = group?.choices || [];
    const selectedChoices = proposalItem.selectedConflictChoices || {};
    const selected = selectedChoices[group?.id] === activeConflictChoiceIndex;
    const previousGroup = document.getElementById('ai-preview-conflict-previous-group');
    const nextGroup = document.getElementById('ai-preview-conflict-next-group');
    const previousChoice = document.getElementById('ai-preview-conflict-previous-choice');
    const nextChoice = document.getElementById('ai-preview-conflict-next-choice');
    const selectChoice = document.getElementById('ai-preview-conflict-select-choice');
    document.getElementById('ai-preview-conflict-group-position').textContent = `${activeConflictGroupIndex + 1} / ${groups.length}`;
    document.getElementById('ai-preview-conflict-choice-position').textContent = `${activeConflictChoiceIndex + 1} / ${choices.length}`;
    document.getElementById('ai-preview-conflict-choice-summary').textContent = [
      choices[activeConflictChoiceIndex]?.label,
      choices[activeConflictChoiceIndex]?.summary,
      choices[activeConflictChoiceIndex]?.reason
    ].filter(Boolean).join('：');
    const allSelected = conflictChoicesComplete(proposalItem.proposal, selectedChoices);
    const viewedChoiceSelected = selectedChoices[group?.id] === activeConflictChoiceIndex;
    document.getElementById('ai-preview-conflict-selection-status').textContent = !viewedChoiceSelected
      ? '表示中の候補は未選択です。採用する場合は「この候補を選択」を押してください。'
      : allSelected ? 'すべての競合箇所で候補が選択されています。'
        : '各競合箇所で候補を選択してください。未選択箇所は先頭候補を仮表示しています。';
    previousGroup.disabled = activeConflictGroupIndex <= 0;
    nextGroup.disabled = activeConflictGroupIndex >= groups.length - 1;
    previousChoice.disabled = activeConflictChoiceIndex <= 0;
    nextChoice.disabled = activeConflictChoiceIndex >= choices.length - 1;
    selectChoice.disabled = selected;
    selectChoice.textContent = selected ? '選択済み' : 'この候補を選択';
    selectChoice.classList.toggle('is-selected', selected);
    document.getElementById('ai-apply-proposal').disabled = !allSelected || !viewedChoiceSelected
      || Boolean(proposalItem.choiceBundleRootId)
      || proposalOperationsFor(proposalItem).every((_, index) => proposalItem.excludedOperationIndexes?.has(index));
  };
  const updatePreviewPageChrome = (proposalItem) => {
    const totalPages = 1;
    const overview = document.getElementById('ai-preview-overview-page');
    const changes = document.getElementById('ai-preview-change-page');
    const final = document.getElementById('ai-preview-final-page');
    const previous = document.getElementById('ai-preview-page-previous');
    const next = document.getElementById('ai-preview-page-next');
    const apply = document.getElementById('ai-apply-proposal');
    const dismiss = document.getElementById('ai-dismiss-proposal');
    const groupIndex = 0;
    overview.hidden = false;
    changes.hidden = false;
    final.hidden = true;
    previous.hidden = true;
    next.hidden = true;
    apply.hidden = proposalItem.status === 'applied';
    dismiss.hidden = ['applied', 'dismissed', 'alternative-rejected', 'superseded', 'invalid'].includes(proposalItem.status);
    document.getElementById('ai-preview-page-position').textContent = '';
    if (!changes.hidden) {
      const total = proposalOperationsFor(proposalItem).length;
      const excluded = proposalItem.excludedOperationIndexes || new Set();
      const commonOperationCount = proposalItem.previewCommonOperationCount ?? proposalOperationsFor(proposalItem).length;
      const applicable = proposalOperationsFor(proposalItem).reduce((count, _, index) => count + Number(index >= commonOperationCount || !excluded.has(index)), 0);
      const group = previewGroups[activeReviewGroupIndex];
      const groupIncluded = group?.indexes.filter((index) => !excluded.has(index)).length ?? applicable;
      const groupTotal = group?.indexes.length ?? total;
      document.getElementById('ai-preview-group-label').textContent = `${group?.title || '変更一覧'}（適用 ${groupIncluded}/${groupTotal}件・全体 ${applicable}/${total}件）`;
    }
    renderPreviewGroupOverview(proposalItem);
  };
  const previewableProposals = () => {
    const items = getCurrentConversation().items;
    const agentItems = items.filter((item) => item.type === 'proposal' && typeof item.agentApply === 'function');
    if (agentItems.length) return agentItems.filter((item) => !item.choiceBundleRootId
      && ['pending', 'previewed', 'stale'].includes(item.status));
    return items.filter((item) => item.type === 'proposal'
      && !item.choiceBundleRootId
      && hasProposalOperations(item)
      && item.status !== 'waiting_structure'
      && !['awaiting-answers', 'superseded', 'alternative-rejected', 'invalid', 'applied', 'dismissed'].includes(item.status));
  };
  const previewNavigationProposals = (proposalItem = null) => previewableProposals()
    .filter((item) => !proposalItem?.responseGroupId || item.responseGroupId === proposalItem.responseGroupId);
  const renderProposalChoices = (proposalItem) => {
    const section = document.getElementById('ai-preview-proposal-choices');
    const list = document.getElementById('ai-preview-proposal-choices-list');
    if (!section || !list) return;
    const alternativeGroupId = proposalItem?.agentAlternativeGroupId;
    const items = alternativeGroupId
      ? previewNavigationProposals(proposalItem).filter((item) => item.agentAlternativeGroupId === alternativeGroupId)
      : [];
    section.hidden = items.length < 2;
    if (section.hidden) {
      list.replaceChildren();
      return;
    }
    const isDestinationChoice = items.some((item) => item.agentAlternativeGroupId)
      && items.every((item) => item.proposal.operations?.length
        && item.proposal.operations.every((operation) => operation.type === 'move_target_class'));
    document.getElementById('ai-preview-proposal-choices-title').textContent = isDestinationChoice
      ? '移動先候補を比較' : '競合する案を比較';
    section.querySelector('p').textContent = isDestinationChoice
      ? '候補を選ぶと下のプレビューが切り替わります。選択だけでは変更されず、適用時に選んだ移動先だけが反映されます。'
      : '競合する案を選ぶと下のプレビューが切り替わります。選択しただけでは変更されません。';
    document.getElementById('ai-preview-proposal-choices-count').textContent = `${items.length}案`;
    list.replaceChildren(...items.map((item, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ai-preview-proposal-choice';
      button.dataset.previewProposalChoice = item.proposal.id;
      button.setAttribute('aria-pressed', String(item.agentAlternativeGroupId
        ? item.agentAlternativeSelected?.() === true : item === proposalItem));
      const title = document.createElement('strong');
      title.textContent = item.proposal.title || `変更案 ${index + 1}`;
      const summary = document.createElement('span');
      summary.textContent = item.proposal.summary || '概要はありません。';
      button.append(title, summary);
      return button;
    }));
  };
  document.getElementById('ai-preview-proposal-choices-list')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-preview-proposal-choice]');
    if (!button) return;
    const current = previewPlan?.proposalItem;
    const next = previewNavigationProposals(current).find((item) => item.proposal.id === button.dataset.previewProposalChoice);
    if (!next) return;
    next.agentSelectAlternative?.();
    if (next === current) {
      renderProposalChoices(current);
      const apply = document.getElementById('ai-apply-proposal');
      if (apply) apply.disabled = !current.agentAlternativeSelected?.()
        || !conflictChoicesComplete(current.proposal, current.selectedConflictChoices)
        || !previewPlan?.operations.length
        || ['applied', 'dismissed', 'alternative-rejected', 'superseded', 'invalid'].includes(current.status);
      return;
    }
    void transitionPreview(() => showPreview(next)).catch(reportPreviewError);
  });
  const nextUnjudgedProposal = (currentProposal) => {
    const allInOrder = getCurrentConversation().items.filter((item) => item.type === 'proposal'
      && hasProposalOperations(item)
      && (!currentProposal.responseGroupId || item.responseGroupId === currentProposal.responseGroupId));
    const currentIndex = allInOrder.indexOf(currentProposal);
    const candidates = currentIndex >= 0
      ? [...allInOrder.slice(currentIndex + 1), ...allInOrder.slice(0, currentIndex)]
      : previewNavigationProposals(currentProposal);
    return candidates.find((item) => item !== currentProposal
      && ['pending', 'previewed', 'stale'].includes(item.status)) || null;
  };
  const navigateConflictGroup = (direction) => {
    const item = previewPlan?.proposalItem;
    const groups = item?.proposal.conflictGroups || [];
    if (!groups.length) return;
    activeConflictGroupIndex = Math.max(0, Math.min(groups.length - 1, activeConflictGroupIndex + direction));
    const group = groups[activeConflictGroupIndex];
    activeConflictChoiceIndex = item.selectedConflictChoices?.[group.id] ?? 0;
    void showPreview(item, false, true).catch(reportPreviewError);
  };
  const navigateConflictChoice = (direction) => {
    const item = previewPlan?.proposalItem;
    const group = item?.proposal.conflictGroups?.[activeConflictGroupIndex];
    if (!group) return;
    activeConflictChoiceIndex = Math.max(0, Math.min(group.choices.length - 1, activeConflictChoiceIndex + direction));
    void showPreview(item, false, true).catch(reportPreviewError);
  };
  const selectConflictChoice = () => {
    const item = previewPlan?.proposalItem;
    const group = item?.proposal.conflictGroups?.[activeConflictGroupIndex];
    if (!group) return;
    item.selectedConflictChoices ||= {};
    item.selectedConflictChoices[group.id] = activeConflictChoiceIndex;
    const nextUnselected = item.proposal.conflictGroups.findIndex((candidate) => !Number.isInteger(item.selectedConflictChoices[candidate.id]));
    activeConflictGroupIndex = nextUnselected >= 0 ? nextUnselected : activeConflictGroupIndex;
    activeConflictChoiceIndex = item.selectedConflictChoices[item.proposal.conflictGroups[activeConflictGroupIndex].id] ?? 0;
    renderConversation();
    void showPreview(item, false, true).catch(reportPreviewError);
  };
  const hasUnsubmittedQuestions = (responseGroupId) => getCurrentConversation().items.some((item) =>
    item.type === 'questions' && !item.submitted && item.responseGroupId === responseGroupId);
  const updatePreviewNavigation = (proposalItem) => {
    const items = previewNavigationProposals(proposalItem);
    const index = items.indexOf(proposalItem);
    const navigation = document.getElementById('ai-preview-navigation');
    const previous = document.getElementById('ai-preview-previous');
    const next = document.getElementById('ai-preview-next');
    navigation.hidden = items.length < 2;
    previous.disabled = index <= 0;
    next.disabled = index < 0 || index >= items.length - 1;
    document.getElementById('ai-preview-position').textContent = index < 0 ? '' : `${index + 1} / ${items.length}`;
  };
  const updatePreviewProposalHeading = (proposalItem, operations = proposalOperationsFor(proposalItem)) => {
    const operationsCount = operations.length;
    const statusLabels = {
      pending: '未判断', previewed: '未判断', stale: '再確認待ち', applied: '適用済み', dismissed: '見送り',
      'awaiting-answers': '回答待ち', superseded: '回答済み', 'alternative-rejected': '別の代替案を適用済み', invalid: '無効'
    };
    const status = statusLabels[proposalItem.status] || '保留中';
    const questionCount = proposalItem.proposal.questions?.length || 0;
    const questionStatus = proposalItem.status === 'awaiting-answers' && questionCount
      ? `・確認事項${questionCount}件` : '';
    document.getElementById('ai-preview-proposal-heading').textContent = `変更案（${operationsCount}件・${status}${questionStatus}）`;
  };
  const resolveStructureDependentProposal = async (proposalItem) => {
    if (!proposalItem.structureDependencyId) return false;
    const conversationItems = getCurrentConversation().items.filter((item) => item.type === 'proposal');
    const additions = conversationItems.flatMap((item) => item.proposal.operations || [])
      .filter((operation) => operation.type === 'addClass');
    const additionsByTemporaryId = new Map(additions.filter((operation) => operation.temporaryId)
      .map((operation) => [operation.temporaryId, operation]));
    const knownMappings = new Map();
    conversationItems.forEach((item) => Object.entries(item.resolvedTemporaryIds || {})
      .forEach(([temporaryId, realId]) => knownMappings.set(temporaryId, realId)));
    const state = editor.getState();
    const classesById = new Map(state.classes.map((item) => [item.id, item]));
    const parentByChild = new Map(state.relations.map(({ child, parent }) => [child, parent]));
    const resolveExistingTemporaryId = (temporaryId, visiting = new Set()) => {
      if (knownMappings.has(temporaryId)) return knownMappings.get(temporaryId);
      const addition = additionsByTemporaryId.get(temporaryId);
      if (!addition || visiting.has(temporaryId)) return null;
      const nextVisiting = new Set(visiting).add(temporaryId);
      const parentId = additionsByTemporaryId.has(addition.parentId)
        ? resolveExistingTemporaryId(addition.parentId, nextVisiting) : addition.parentId;
      if (!parentId) return null;
      const normalizedLabel = String(addition.label || '').normalize('NFKC').trim().toLocaleLowerCase();
      const matches = state.classes.filter((item) => item.type === addition.classType
        && String(item.label || '').normalize('NFKC').trim().toLocaleLowerCase() === normalizedLabel
        && parentByChild.get(item.id) === parentId);
      if (matches.length !== 1) return null;
      knownMappings.set(temporaryId, matches[0].id);
      return matches[0].id;
    };
    const operations = proposalOperationsFor(proposalItem);
    const temporaryReferences = operations.flatMap((operation) =>
      ['classId', 'parentId', 'destinationId', 'from', 'to'].map((key) => operation[key]))
      .filter((id) => additionsByTemporaryId.has(id));
    const requiredTemporaryIds = new Set();
    const collectTemporaryAncestors = (temporaryId) => {
      if (requiredTemporaryIds.has(temporaryId)) return;
      requiredTemporaryIds.add(temporaryId);
      const parentId = additionsByTemporaryId.get(temporaryId)?.parentId;
      if (additionsByTemporaryId.has(parentId)) collectTemporaryAncestors(parentId);
    };
    temporaryReferences.forEach(collectTemporaryAncestors);
    requiredTemporaryIds.forEach((id) => resolveExistingTemporaryId(id));
    const resolved = resolveTemporaryClassReferences(additions, state.classes, operations,
      knownMappings, additions.map((operation) => operation.temporaryId).filter(Boolean));
    const existingIds = new Set(state.classes.map((item) => item.id));
    const movesResolve = resolved.operations.every((operation) => {
      if (operation.type === 'moveClass') return existingIds.has(operation.classId) && existingIds.has(operation.destinationId);
      if (operation.type === 'moveChildren') return existingIds.has(operation.from) && existingIds.has(operation.to);
      return true;
    });
    if (resolved.unresolved || !movesResolve) {
      throw new Error('現在のクラス構造に移動先または親クラスがありません。構造案を先に適用してください。');
    }
    proposalItem.proposal.operations = resolved.operations;
    proposalItem.operations = resolved.operations;
    proposalItem.resolvedTemporaryIds = {
      ...(proposalItem.resolvedTemporaryIds || {}), ...Object.fromEntries(resolved.temporaryToReal)
    };
    proposalItem.availableIds = [...new Set([...(proposalItem.availableIds || []), ...resolved.temporaryToReal.values()])];
    proposalItem.structureDependencyId = null;
    if (!(proposalItem.structureGateIds?.length || proposalItem.structureGateGroups?.length)) {
      proposalItem.status = 'pending';
    }
    proposalItem.baseFingerprint = stateFingerprint();
    proposalItem.baseDataHash = await currentDataHash();
    return true;
  };
  const showPreview = async (proposalItem, applyRequested = false, fastUpdate = false) => {
    if (proposalItem.structureDependencyId) await resolveStructureDependentProposal(proposalItem);
    else if (proposalItem.status === 'waiting_structure') {
      proposalItem.status = 'stale';
      proposalItem.baseFingerprint = stateFingerprint();
      proposalItem.baseDataHash = await currentDataHash();
    }
    const requestId = ++previewRequestId;
    const isCurrentRequest = () => requestId === previewRequestId;
    const previewColumns = document.querySelector('.ai-preview-columns');
    previewColumns?.classList.add('is-loading');
    if (hasUnsubmittedQuestions(proposalItem.responseGroupId)) {
      if (previewDialog.open) closePreview();
      return false;
    }
    const applyButton = document.getElementById('ai-apply-proposal');
    if (!fastUpdate) {
      applyButton.disabled = true;
      previewPlan = null;
    }
    const conflictGroups = proposalItem.proposal.conflictGroups || [];
    proposalItem.selectedConflictChoices ||= {};
    if (!fastUpdate && conflictGroups.length) {
      const firstUnselected = conflictGroups.findIndex((group) => !Number.isInteger(proposalItem.selectedConflictChoices[group.id]));
      activeConflictGroupIndex = firstUnselected >= 0 ? firstUnselected : 0;
      activeConflictChoiceIndex = proposalItem.selectedConflictChoices[conflictGroups[activeConflictGroupIndex].id] ?? 0;
    }
    const activeConflictGroup = conflictGroups[activeConflictGroupIndex];
    const proposalForPreview = proposalItem.choiceBundleMemberIds?.length
      ? { ...proposalItem.proposal, operations: proposalOperationsFor({ ...proposalItem, previewOperations: null }) }
      : proposalItem.proposal;
    proposalItem.previewCommonOperationCount = proposalForPreview.operations.length;
    const operations = composeProposalOperations(proposalForPreview, proposalItem.selectedConflictChoices,
      activeConflictGroup ? { groupId: activeConflictGroup.id, choiceIndex: activeConflictChoiceIndex } : null);
    const operationSignature = JSON.stringify(operations);
    proposalItem.previewOperations = operations;
    const isApplied = proposalItem.status === 'applied' && Boolean(proposalItem.appliedPreviewSnapshot);
    let previewBaseHash = fastUpdate ? previewPlan?.expectedBaseHash : '';
    if (!operations.length) throw new Error('変更操作が残っていません。この提案は適用する内容がありません。');
    proposalItem.excludedOperationIndexes ||= new Set();
    if (!fastUpdate) {
      previewPageIndex = 0;
      changeListPages.set('ai-preview-change-list', 0);
      changeListPages.set('ai-preview-final-change-list', 0);
      activeReviewGroupIndex = 0;
      previewGroups = buildPreviewGroups(proposalItem);
      updatePreviewNavigation(proposalItem);
      renderProposalChoices(proposalItem);
      updatePreviewProposalHeading(proposalItem, operations);
      renderPreviewTypeLegend(operations);
      document.getElementById('ai-preview-summary').textContent = proposalItem.proposal.summary || proposalItem.proposal.title || '変更内容の説明はありません。';
      document.getElementById('ai-preview-reason').textContent = (proposalItem.proposal.reason || '理由の記載はありません。')
        .replace(/([。．.!！?？])(?:[\s　]*[。．.!！?？])+/gu, '$1');
      document.getElementById('ai-preview-uncertainties').textContent = proposalItem.proposal.uncertainties?.length
        ? proposalItem.proposal.uncertainties.join('\n') : '特になし';
      document.getElementById('ai-preview-change-list-details').open = false;
      document.getElementById('ai-preview-change-list').replaceChildren();
      document.getElementById('ai-preview-final-change-list').replaceChildren();
      const impact = document.getElementById('ai-preview-impact');
      impact.classList.add('is-loading');
      impact.textContent = 'プレビューを作成しています…';
      document.getElementById('ai-preview-before').replaceChildren();
      document.getElementById('ai-preview-after').replaceChildren();
      if (!previewDialog.open) previewDialog.showModal();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      let currentHash;
      try {
        [, currentHash] = await Promise.all([
          verifyLoadedDataVersion(),
          isApplied ? Promise.resolve('') : currentDataHash()
        ]);
      } catch (error) {
        if (!isCurrentRequest()) return false;
        throw error;
      }
      if (!isCurrentRequest()) return false;
      if (!isApplied) previewBaseHash = currentHash;
      if (!isApplied && proposalItem.status !== 'stale' && proposalItem.baseDataHash !== currentHash) {
        throw new Error('提案作成後にデータが変更されています。最新状態で依頼し直してください。');
      }
    }
    const expectedFingerprint = fastUpdate ? previewPlan?.expectedFingerprint : stateFingerprint();
    if (!isApplied && (!expectedFingerprint || stateFingerprint() !== expectedFingerprint)) {
      throw new Error('プレビュー作成後にデータが変更されています。最新データで提案し直してください。');
    }
    const activeOperations = operations.filter((_, index) => !proposalItem.excludedOperationIndexes.has(index));
    const canReuseProposedCandidate = !isApplied && fastUpdate
      && previewPlan?.proposalItem === proposalItem
      && previewPlan.operationSignature === operationSignature
      && previewPlan.expectedFingerprint === expectedFingerprint;
    const hasCompletedBatches = (proposalItem.executionJob?.completedOperationIndexes || []).length > 0;
    const completedAdditionIds = new Set(operations.flatMap((operation, index) =>
      operation.type === 'addClass' && proposalItem.excludedOperationIndexes.has(index) ? [operation.temporaryId] : []));
    const activeCandidateOperations = hasCompletedBatches
      ? remapKnownTemporaryReferences(activeOperations, proposalItem.resolvedTemporaryIds,
        completedAdditionIds)
      : { operations: activeOperations, unresolved: false };
    if (activeCandidateOperations.unresolved) {
      throw new Error('再開に必要な新設クラスのIDを確認できません。作業を再計画してください。');
    }
    const proposedCandidate = isApplied ? proposalItem.appliedPreviewSnapshot.after
      : canReuseProposedCandidate ? previewPlan.proposedCandidate
        : editor.applyOperations(hasCompletedBatches ? activeCandidateOperations.operations : operations, expectedFingerprint,
          proposalItem.editableIds, proposalItem.availableIds, proposalItem.operationPolicy);
    const candidate = isApplied || activeOperations.length === operations.length ? proposedCandidate
      : editor.applyOperations(activeCandidateOperations.operations, expectedFingerprint,
        proposalItem.editableIds, proposalItem.availableIds, proposalItem.operationPolicy);
    const expectedBaseHash = isApplied ? '' : previewBaseHash;
    if (proposalItem.status === 'stale') {
      proposalItem.baseDataHash = expectedBaseHash;
      proposalItem.status = 'previewed';
    } else if (proposalItem.status === 'pending') {
      proposalItem.status = 'previewed';
    }
    updatePreviewProposalHeading(proposalItem, operations);
    updateConflictControls(proposalItem);
    const beforeState = isApplied ? proposalItem.appliedPreviewSnapshot.before : editor.getState();
    const beforeIds = new Set(beforeState.classes.map((item) => item.id));
    const beforeClassById = new Map(beforeState.classes.map((item) => [item.id, item]));
    const proposedClassById = new Map(proposedCandidate.classes.map((item) => [item.id, item]));
    const beforeRelationByChild = new Map(beforeState.relations.map((relation) => [relation.child, relation]));
    const beforeParents = new Map(beforeState.relations.map(({ child, parent }) => [child, parent]));
    const afterParents = new Map(proposedCandidate.relations.map(({ child, parent }) => [child, parent]));
    const proposedIds = new Set(proposedCandidate.classes.map((item) => item.id));
    const relationIds = new Set([...beforeParents.keys(), ...afterParents.keys()]);
    const beforeChildrenByParent = new Map();
    beforeParents.forEach((parentId, childId) => {
      if (!beforeChildrenByParent.has(parentId)) beforeChildrenByParent.set(parentId, []);
      beforeChildrenByParent.get(parentId).push(childId);
    });
    const additionByReference = new Map();
    const addedClassCache = new Map();
    const addedClassBySignature = new Map();
    operations.forEach((operation) => {
      if (operation.type !== 'addClass' || !operation.temporaryId) return;
      additionByReference.set(operation.temporaryId, operation);
      additionByReference.set(`${proposalItem.proposal.id}/${operation.temporaryId}`, operation);
    });
    proposedCandidate.classes.forEach((item) => {
      if (beforeIds.has(item.id)) return;
      const signature = JSON.stringify([item.type, item.label]);
      if (!addedClassBySignature.has(signature)) addedClassBySignature.set(signature, item);
    });
    const operationIds = new Set();
    const affectedIds = new Set();
    const operationIndexesByClass = new Map();
    const selectableOperationIndexesByClass = new Map();
    const deletionOperationByClass = new Map();
    const activeReviewIndexes = isHierarchyReorganizationProposal(proposalItem)
      ? new Set(previewGroups[activeReviewGroupIndex]?.indexes || [])
      : new Set(operations.map((_, index) => index));
    const addOperationClass = (id, index) => {
      if (!id) return;
      if (!operationIndexesByClass.has(id)) operationIndexesByClass.set(id, new Set());
      operationIndexesByClass.get(id).add(index);
      if (index < (proposalItem.previewCommonOperationCount ?? proposalItem.proposal.operations.length)) {
        if (!selectableOperationIndexesByClass.has(id)) selectableOperationIndexesByClass.set(id, new Set());
        selectableOperationIndexesByClass.get(id).add(index);
      }
      if (activeReviewIndexes.has(index)) {
        operationIds.add(id);
        affectedIds.add(id);
      }
    };
    const addedClassForReference = (reference) => {
      if (addedClassCache.has(reference)) return addedClassCache.get(reference);
      const addition = additionByReference.get(reference);
      if (!addition) { addedClassCache.set(reference, null); return null; }
      const convertedId = proposedCandidate.idRemaps?.get(reference)
        || proposedCandidate.idRemaps?.get(addition.temporaryId);
      const added = convertedId
        ? proposedClassById.get(convertedId) || null
        : addedClassBySignature.get(JSON.stringify([addition.classType, String(addition.label || '').trim()])) || null;
      addedClassCache.set(reference, added);
      return added;
    };
    const addedOperationIndexesByClass = new Map();
    operations.forEach((operation, operationIndex) => {
      if (operation.type !== 'addClass') return;
      const added = addedClassForReference(operation.temporaryId);
      if (!added) return;
      const relatedIndexes = new Set([operationIndex]);
      const references = new Set([operation.temporaryId, `${proposalItem.proposal.id}/${operation.temporaryId}`, added.id]);
      let changed = true;
      while (changed) {
        changed = false;
        operations.forEach((candidateOperation, candidateIndex) => {
          if (relatedIndexes.has(candidateIndex)) return;
          const refs = ['temporaryId', 'parentId', 'classId', 'destinationId', 'from', 'to']
            .map((key) => candidateOperation[key]).filter(Boolean);
          if (!refs.some((reference) => references.has(reference))) return;
          relatedIndexes.add(candidateIndex);
          if (candidateOperation.type === 'addClass' && candidateOperation.temporaryId
            && !references.has(candidateOperation.temporaryId)) {
            references.add(candidateOperation.temporaryId);
            references.add(`${proposalItem.proposal.id}/${candidateOperation.temporaryId}`);
          }
          changed = true;
        });
      }
      addedOperationIndexesByClass.set(added.id, [...relatedIndexes]);
    });
    const resolveProposedId = (reference) => proposedIds.has(reference) || beforeIds.has(reference)
      ? proposedCandidate.idRemaps?.get(reference) || reference
      : addedClassForReference(reference)?.id || proposedCandidate.idRemaps?.get(reference) || reference;
    operations.forEach((operation, index) => {
      if (operation.type === 'addClass') {
        addOperationClass(addedClassForReference(operation.temporaryId)?.id, index);
        return;
      }
      if (operation.type === 'moveChildren') {
        const from = resolveProposedId(operation.from); const to = resolveProposedId(operation.to);
        for (const id of beforeChildrenByParent.get(from) || []) {
          if (beforeParents.get(id) === from && afterParents.get(id) === to) addOperationClass(id, index);
        }
        addOperationClass(from, index);
        return;
      }
      const id = resolveProposedId(operation.classId);
      addOperationClass(id, index);
      if (id !== operation.classId && beforeIds.has(operation.classId)) addOperationClass(operation.classId, index);
      if (operation.type === 'deleteClass') deletionOperationByClass.set(id, index);
    });
    const previewArrows = [];
    operations.forEach((operation, index) => {
      const kind = operationCategory(operation).className;
      const excluded = proposalItem.excludedOperationIndexes.has(index);
      if (operation.type === 'addClass') {
        const added = addedClassForReference(operation.temporaryId);
        if (added) previewArrows.push({ kind, from: '', to: added.id, excluded, operationIndex: index });
      } else if (operation.type === 'deleteClass') {
        previewArrows.push({ kind, from: operation.classId, to: '', excluded, operationIndex: index });
      } else if (operation.type === 'renameClass') {
        const id = resolveProposedId(operation.classId);
        previewArrows.push({ kind, from: operation.classId, to: id, excluded, operationIndex: index });
      } else if (operation.type === 'moveClass' || operation.type === 'promoteClass') {
        const targetClass = resolveProposedId(operation.classId);
        previewArrows.push({ kind, from: operation.classId, to: targetClass, excluded, operationIndex: index });
      } else if (operation.type === 'moveChildren') {
        const source = resolveProposedId(operation.from);
        for (const id of beforeChildrenByParent.get(source) || []) {
          if (beforeParents.get(id) === source && afterParents.get(id) === resolveProposedId(operation.to)) {
            const targetClass = resolveProposedId(id);
            previewArrows.push({ kind, from: id, to: targetClass, excluded, operationIndex: index });
          }
        }
      }
    });
    for (const id of relationIds) {
      const indexes = operationIndexesByClass.get(id) || [];
      if (beforeParents.get(id) !== afterParents.get(id) && [...indexes].some((index) => activeReviewIndexes.has(index))) {
        operationIds.add(id);
        affectedIds.add(id);
      }
    }
    for (const item of proposedCandidate.classes) {
      const original = beforeClassById.get(item.id);
      const indexes = operationIndexesByClass.get(item.id) || [];
      if ((!original || original.label !== item.label) && [...indexes].some((index) => activeReviewIndexes.has(index))) {
        operationIds.add(item.id);
        affectedIds.add(item.id);
      }
    }
    const deletedIds = new Set(beforeState.classes.filter((item) => !proposedIds.has(item.id)
      && deletionOperationByClass.has(item.id)).map((item) => item.id));
    deletedIds.forEach((id) => {
      const indexes = operationIndexesByClass.get(id) || [];
      if ([...indexes].some((index) => activeReviewIndexes.has(index))) { operationIds.add(id); affectedIds.add(id); }
    });
    const proposedDisplayState = {
      classes: [...candidate.classes],
      relations: [...candidate.relations],
      counts: beforeState.counts
    };
    const displayedIds = new Set(proposedDisplayState.classes.map((item) => item.id));
    const displayedRelationChildren = new Set(proposedDisplayState.relations.map(({ child }) => child));
    const excludedAdditions = proposedCandidate.classes.filter((item) => !beforeIds.has(item.id) && !displayedIds.has(item.id));
    excludedAdditions.forEach((item) => {
      proposedDisplayState.classes.push({ ...item, previewExcluded: true });
      displayedIds.add(item.id);
    });
    const excludedAdditionIds = new Set(excludedAdditions.map((item) => item.id));
    proposedCandidate.relations.forEach((relation) => {
      if (excludedAdditionIds.has(relation.child) && displayedIds.has(relation.parent)
        && !displayedRelationChildren.has(relation.child)) {
        proposedDisplayState.relations.push({ ...relation });
        displayedRelationChildren.add(relation.child);
      }
    });
    deletedIds.forEach((id) => {
      const removed = beforeClassById.get(id);
      if (removed && !displayedIds.has(id)) {
        proposedDisplayState.classes.push({ ...removed, previewDeleted: true });
        displayedIds.add(id);
      }
      const oldParent = beforeParents.get(id);
      if (oldParent && displayedIds.has(oldParent) && !displayedRelationChildren.has(id)) {
        const oldRelation = beforeRelationByChild.get(id);
        if (oldRelation) {
          proposedDisplayState.relations.push(oldRelation);
          displayedRelationChildren.add(id);
        }
      }
    });
    const displayParents = new Map(proposedDisplayState.relations.map(({ child, parent }) => [child, parent]));
    const displayIds = new Set(proposedDisplayState.classes.map((item) => item.id));
    const addAncestors = (ids, parentByChild, validIds) => {
      for (const id of [...ids]) {
        let parent = parentByChild.get(id);
        while (parent && validIds.has(parent) && !ids.has(parent)) {
          ids.add(parent);
          parent = parentByChild.get(parent);
        }
      }
    };
    const before = document.getElementById('ai-preview-before'); const after = document.getElementById('ai-preview-after');
    const previewState = (state, previewIds = operationIds) => ({
      classes: state.classes.filter((item) => previewIds.has(item.id)),
      relations: state.relations.filter(({ child, parent }) => previewIds.has(child) && previewIds.has(parent)),
      counts: beforeState.counts
    });
    const beforeHierarchyCounts = fastUpdate && previewPlan?.proposalItem === proposalItem
      ? previewPlan.beforeHierarchyCounts : countHierarchyTargets(beforeState);
    const afterHierarchyCounts = countHierarchyTargets(candidate);
    const hierarchyCountLabel = (counts) => (node) => {
      const total = counts.totals.get(node.id) || 0;
      const direct = counts.direct.get(node.id) || 0;
      return `合計 ${total}件・直下 ${direct}件`;
    };
    const operationDetail = (operation) => {
      if (operation.type === 'moveClass' || operation.type === 'promoteClass') {
        const beforePath = hierarchyPathFor(beforeState, operation.classId);
        const afterId = resolveProposedId(operation.classId);
        const afterPath = hierarchyPathFor(candidate, afterId);
        return `変更前: ${beforePath}\n変更後: ${afterPath}`;
      }
      if (operation.type === 'moveChildren') {
        const from = resolveProposedId(operation.from);
        const to = resolveProposedId(operation.to);
        return `移動元: ${hierarchyPathFor(beforeState, from)}\n移動先: ${hierarchyPathFor(candidate, to)}`;
      }
      return '';
    };
    refreshReviewGroup = () => {
      const group = previewGroups[activeReviewGroupIndex];
      const excluded = proposalItem.excludedOperationIndexes || new Set();
      const total = operations.length;
      const applicable = operations.reduce((count, _, index) => count + Number(index >= proposalItem.previewCommonOperationCount || !excluded.has(index)), 0);
      const groupIncluded = group?.indexes.filter((index) => !excluded.has(index)).length ?? applicable;
      const groupTotal = group?.indexes.length ?? total;
      document.getElementById('ai-preview-group-label').textContent = `${group?.title || '変更一覧'}（適用 ${groupIncluded}/${groupTotal}件・全体 ${applicable}/${total}件）`;
      renderPreviewGroupOverview(proposalItem);
      renderPreviewChangeList(proposalItem, group?.indexes || [], 'ai-preview-change-list', operationDetail,
        isHierarchyReorganizationProposal(proposalItem));
    };
    updatePreviewPageChrome(proposalItem);
    const currentGroupIndex = activeReviewGroupIndex;
    const currentGroup = previewGroups[currentGroupIndex];
    before.replaceChildren();
    after.replaceChildren();
    if (currentGroup) {
      // 変更対象と各状態で必要な祖先だけを表示し、反対側の親階層は混ぜない。
      const beforeAffectedIds = new Set(operationIds);
      const afterAffectedIds = new Set(operationIds);
      addAncestors(beforeAffectedIds, beforeParents, beforeIds);
      addAncestors(afterAffectedIds, displayParents, displayIds);
      const beforePreviewState = previewState(beforeState, beforeAffectedIds);
      const afterPreviewState = previewState(proposedDisplayState, afterAffectedIds);
      const beforeCounterpartRanks = getPreviewVerticalRanks(afterPreviewState, afterAffectedIds);
      const afterCounterpartRanks = getPreviewVerticalRanks(beforePreviewState, beforeAffectedIds);
      appendTree(before, beforePreviewState, beforeAffectedIds, {
        countLabelFor: hierarchyCountLabel(beforeHierarchyCounts), selectableOperationIndexesByClass,
        commonOperationCount: proposalItem.previewCommonOperationCount,
        operationIndexesByClass, addedOperationIndexesByClass, operations, deletionOperationByClass,
        counterpartRanks: beforeCounterpartRanks,
        excludedOperationIndexes: proposalItem.excludedOperationIndexes
      });
      appendTree(after, afterPreviewState, afterAffectedIds, {
        selectable: !isApplied,
        countLabelFor: hierarchyCountLabel(afterHierarchyCounts),
        selectableOperationIndexesByClass,
        commonOperationCount: proposalItem.previewCommonOperationCount,
        operationIndexesByClass, addedOperationIndexesByClass, operations,
        counterpartRanks: afterCounterpartRanks,
        deletionOperationByClass,
        excludedOperationIndexes: proposalItem.excludedOperationIndexes,
        onToggle: (indexes, include) => {
          updatePreviewSelection(proposalItem, () => {
            indexes.forEach((index) => include
              ? proposalItem.excludedOperationIndexes.delete(index)
              : proposalItem.excludedOperationIndexes.add(index));
          });
        }
      });
      refreshReviewGroup();
    } else {
      renderPreviewChangeList(proposalItem, [], 'ai-preview-change-list');
    }
    renderPreviewChangeList(proposalItem, operations.map((_, index) => index), 'ai-preview-final-change-list', operationDetail);
    const impact = document.getElementById('ai-preview-impact');
    impact.classList.remove('is-loading');
    impact.textContent = '';
    document.getElementById('ai-preview-group-include').hidden = isApplied;
    document.getElementById('ai-preview-group-exclude').hidden = isApplied;
    previewPlan = { proposalItem, operations: operations.map((operation) => ({ ...operation })),
      operationSignature, proposedCandidate, beforeHierarchyCounts, arrows: previewArrows,
      beforeParents: new Map(beforeParents), afterParents: new Map(displayParents), candidate,
      expectedFingerprint, expectedBaseHash, readOnly: isApplied,
      activeConflictGroupIndex, activeConflictChoiceIndex };
    previewColumns?.classList.remove('is-loading');
    requestAnimationFrame(() => renderPreviewArrows(previewArrows));
    const allConflictsSelected = conflictChoicesComplete(proposalItem.proposal, proposalItem.selectedConflictChoices);
    const currentConflictGroup = conflictGroups[activeConflictGroupIndex];
    const currentChoiceSelected = !currentConflictGroup
      || proposalItem.selectedConflictChoices[currentConflictGroup.id] === activeConflictChoiceIndex;
    applyButton.disabled = isApplied || activeOperations.length === 0 || !allConflictsSelected || !currentChoiceSelected
      || (typeof proposalItem.agentApply === 'function' && proposalItem.agentAlternativeSelected?.() === false);
    if (applyRequested && activeOperations.length) applyButton.focus();
  };
  const navigatePreview = (direction) => {
    if (!previewPlan) return;
    const items = previewNavigationProposals(previewPlan.proposalItem);
    const index = items.indexOf(previewPlan.proposalItem);
    const next = items[index + direction];
    if (!next) return;
    next.agentSelectAlternative?.();
    void transitionPreview(() => showPreview(next)).then(() => {
      if (typeof next.agentApply !== 'function') renderConversation();
    }).catch(reportPreviewError);
  };
  const transitionPreview = async (renderNext) => {
    const arrowSvg = document.getElementById('ai-preview-direction');
    const arrowToggle = document.getElementById('ai-preview-arrow-toggle');
    const shouldRestoreArrows = arrowToggle.getAttribute('aria-checked') === 'true' && !arrowSvg.hidden;
    if (shouldRestoreArrows) arrowSvg.style.visibility = 'hidden';
    try {
      await renderNext();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    } finally {
      if (shouldRestoreArrows) {
        arrowSvg.style.visibility = '';
        if (arrowToggle.getAttribute('aria-checked') === 'true' && !arrowSvg.hidden) {
          renderPreviewArrows(previewPlan?.arrows || []);
        }
      }
    }
  };
  const navigatePreviewPage = (direction) => {
    if (!previewPlan) return;
    const totalPages = previewGroups.length + 2;
    const nextIndex = Math.max(0, Math.min(totalPages - 1, previewPageIndex + direction));
    if (nextIndex === previewPageIndex) return;
    previewPageIndex = nextIndex;
    void transitionPreview(() => showPreview(previewPlan.proposalItem, false, true)).then(() => {
      document.querySelector('#ai-preview-dialog .ai-preview-scroll-region').scrollTop = 0;
    }).catch(reportPreviewError);
  };
  const applyCurrentProposal = async () => {
    const plan = previewPlan;
    if (!plan || plan.readOnly || ['applied', 'dismissed', 'alternative-rejected', 'superseded', 'invalid'].includes(plan.proposalItem.status)) return null;
    if (hasUnsubmittedQuestions(plan.proposalItem.responseGroupId)) {
      closePreview();
      return null;
    }
    const currentProposal = plan.proposalItem;
    if (currentProposal.choiceBundleRootId) {
      throw new Error('この分割案は単独適用できません。選択肢の先頭カードから一括適用してください。');
    }
    const conflictGroups = currentProposal.proposal.conflictGroups || [];
    if (!conflictChoicesComplete(currentProposal.proposal, currentProposal.selectedConflictChoices)) {
      throw new Error('すべての競合箇所で候補を選択してください。');
    }
    const activeGroup = conflictGroups[plan.activeConflictGroupIndex];
    if (activeGroup && currentProposal.selectedConflictChoices[activeGroup.id] !== plan.activeConflictChoiceIndex) {
      throw new Error('表示中の競合候補を選択してから適用してください。');
    }
    await verifyLoadedDataVersion();
    const currentHash = await currentDataHash();
    if (currentHash !== plan.expectedBaseHash) {
      currentProposal.status = 'stale';
      try {
        const refreshed = await showPreview(currentProposal);
        if (refreshed) setStatus?.('編集データが変わったため、最新の状態でプレビューを更新しました。内容を確認してから再度適用してください。');
      } catch (error) {
        reportPreviewError(error);
      }
      return null;
    }
    const candidateOperations = plan.operations.filter((_, index) => !currentProposal.excludedOperationIndexes.has(index));
    let candidate;
    try {
      candidate = editor.applyOperations(candidateOperations, plan.expectedFingerprint, currentProposal.editableIds,
        currentProposal.availableIds, currentProposal.operationPolicy);
    } catch (error) {
      currentProposal.executionJob = {
        ...(currentProposal.executionJob || {}), status: 'failed',
        failureReason: String(error?.message || '変更案の事前検証に失敗しました。').slice(0, 1200),
        expectedFingerprint: plan.expectedFingerprint
      };
      await currentProposal.onBatchCheckpoint?.(currentProposal.executionJob);
      throw error;
    }
    if (typeof currentProposal.agentApply === 'function') {
      const operationIndexes = plan.operations
        .map((_, index) => index)
        .filter((index) => !currentProposal.excludedOperationIndexes.has(index));
      await currentProposal.agentApply(operationIndexes);
      currentProposal.status = 'applied';
      const nextProposal = nextUnjudgedProposal(currentProposal);
      if (nextProposal) {
        const nextBaseDataHash = await currentDataHash();
        previewNavigationProposals().filter((item) => typeof item.agentApply === 'function'
          && ['pending', 'previewed', 'stale'].includes(item.status))
          .forEach((item) => { item.baseDataHash = nextBaseDataHash; });
      }
      return { currentProposal, nextProposal, external: true };
    }
    const conversationItems = getCurrentConversation().items;
    const proposalStatusesBefore = conversationItems.filter((item) => item.type === 'proposal')
      .map((item) => ({ item, status: item.status }));
    const beforeSnapshot = editor.getState();
    const activeIndexes = plan.operations.map((_, index) => index)
      .filter((index) => !currentProposal.excludedOperationIndexes.has(index));
    const activeEntries = candidateOperations.map((operation, index) => ({ operation, originalIndex: activeIndexes[index] }));
    const chunks = partitionIndependentOperations(candidateOperations, editor.getState().relations)
      .flatMap((entries) => {
        const ordered = entries.map((entry) => ({ operation: entry.operation, originalIndex: activeIndexes[entry.index] }));
        const bounded = [];
        for (let offset = 0; offset < ordered.length; offset += MAX_PROPOSAL_BATCH_OPERATIONS) {
          bounded.push(ordered.slice(offset, offset + MAX_PROPOSAL_BATCH_OPERATIONS));
        }
        return bounded;
      });
    currentProposal.executionJob = {
      ...(currentProposal.executionJob || {}),
      status: 'applying',
      operationIndexes: activeIndexes,
      completedOperationIndexes: currentProposal.executionJob?.completedOperationIndexes || [],
      totalOperations: activeIndexes.length,
      expectedFingerprint: plan.expectedFingerprint
    };
    await currentProposal.onBatchCheckpoint?.({
      status: 'applying',
      operationIndexes: activeIndexes,
      completedOperationIndexes: [],
      totalOperations: activeIndexes.length,
      expectedFingerprint: plan.expectedFingerprint
    });
    let editHistory;
    const hasResumableBatch = (currentProposal.executionJob?.completedOperationIndexes || []).length > 0;
    if ((candidateOperations.length > 100 && chunks.length > 1) || hasResumableBatch) {
      const existingJob = currentProposal.executionJob || {};
      const completed = new Set(existingJob.completedOperationIndexes || []);
      const batchCount = chunks.length;
      currentProposal.executionJob = {
        status: 'running',
        batchCount,
        totalOperations: activeEntries.length + completed.size,
        operationIndexes: existingJob.operationIndexes || [...new Set([...activeIndexes, ...completed])],
        completedOperationIndexes: [...completed],
        nextBatchIndex: existingJob.nextBatchIndex || 0,
        expectedFingerprint: plan.expectedFingerprint
      };
      await currentProposal.onBatchCheckpoint?.(currentProposal.executionJob);
      if (stateFingerprint() !== plan.expectedFingerprint) throw new Error('分割適用を開始する前に編集データが変わりました。');
      const batchBase = editor.getState();
      let expectedJobFingerprint = plan.expectedFingerprint;
      try {
        for (let batchIndex = 0; batchIndex < chunks.length; batchIndex += 1) {
          const batch = chunks[batchIndex].filter((entry) => !completed.has(entry.originalIndex));
          if (!batch.length) continue;
          if (stateFingerprint() !== expectedJobFingerprint) throw new Error('分割適用中に編集データが変わったため停止しました。');
          currentProposal.executionJob = {
            ...currentProposal.executionJob,
            status: 'running',
            nextBatchIndex: batchIndex,
            expectedFingerprint: expectedJobFingerprint
          };
          await currentProposal.onBatchCheckpoint?.(currentProposal.executionJob);
          if (stateFingerprint() !== expectedJobFingerprint) throw new Error('次の分割を適用する前に編集データが変わりました。');
          const knownTemporaryIds = new Map(Object.entries(currentProposal.resolvedTemporaryIds || {}));
          const completedAdditionIds = new Set(plan.operations.flatMap((operation, index) =>
            operation.type === 'addClass' && completed.has(index) ? [operation.temporaryId] : []));
          const batchOperations = remapKnownTemporaryReferences(batch.map(({ operation }) => operation),
            knownTemporaryIds, completedAdditionIds);
          if (batchOperations.unresolved) throw new Error('分割再開に必要な新設クラスのIDが見つかりません。');
          const chunkCandidate = editor.applyOperations(batchOperations.operations, expectedJobFingerprint,
            currentProposal.editableIds, currentProposal.availableIds, currentProposal.operationPolicy);
          editHistory = editor.commitCandidate(chunkCandidate, {
            aiProposalId: currentProposal.proposal.id,
            aiProposalItem: currentProposal,
            aiProposalBatchIndex: batchIndex,
            aiProposalBatchCount: batchCount,
            proposalStatusesBefore
          });
          chunkCandidate.idRemaps?.forEach((realId, temporaryId) => {
            currentProposal.resolvedTemporaryIds ||= {};
            currentProposal.resolvedTemporaryIds[temporaryId] = realId;
          });
          if (chunkCandidate.idRemaps?.size) {
            currentProposal.availableIds = [...new Set([...(currentProposal.availableIds || []), ...chunkCandidate.idRemaps.values()])];
          }
          batch.forEach((entry) => {
            completed.add(entry.originalIndex);
            currentProposal.excludedOperationIndexes.add(entry.originalIndex);
          });
          currentProposal.executionJob = {
            ...currentProposal.executionJob,
            completedOperationIndexes: [...completed].sort((a, b) => a - b),
            nextBatchIndex: batchIndex + 1,
            expectedFingerprint: stateFingerprint()
          };
          expectedJobFingerprint = currentProposal.executionJob.expectedFingerprint;
          setStatus?.(`変更を分割適用しています… ${completed.size}/${currentProposal.executionJob.totalOperations}件`);
          await currentProposal.onBatchCheckpoint?.(currentProposal.executionJob);
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      } catch (error) {
        currentProposal.executionJob = {
          ...currentProposal.executionJob,
          status: 'interrupted',
          failureReason: String(error?.message || '分割適用に失敗しました。').slice(0, 1200),
          completedOperationIndexes: [...completed].sort((a, b) => a - b),
          expectedFingerprint: stateFingerprint()
        };
        currentProposal.status = 'pending';
        currentProposal.baseDataHash = await currentDataHash();
        const completionNote = `${completed.size}件を適用済みです。残りの操作だけを再確認してください。`;
        if (!currentProposal.proposal.uncertainties.includes(completionNote)) currentProposal.proposal.uncertainties.push(completionNote);
        await currentProposal.onBatchCheckpoint?.(currentProposal.executionJob);
        try { await showPreview(currentProposal); } catch { /* Keep the interruption report as the primary error. */ }
        throw new Error(`分割適用を中断しました。${completed.size}件を適用済みです。プレビューを再開して残りを続けられます。${error?.message ? ` ${error.message}` : ''}`);
      }
      const afterSnapshot = editor.getState();
      currentProposal.appliedPreviewSnapshot = {
        before: { classes: batchBase.classes.map((item) => ({ ...item })), relations: batchBase.relations.map((item) => ({ ...item })), counts: batchBase.counts },
        after: { classes: afterSnapshot.classes.map((item) => ({ ...item })), relations: afterSnapshot.relations.map((item) => ({ ...item })), idRemaps: new Map() }
      };
      currentProposal.executionJob = { ...currentProposal.executionJob, status: 'completed', expectedFingerprint: stateFingerprint() };
      await currentProposal.onBatchCheckpoint?.(currentProposal.executionJob);
    } else {
      currentProposal.appliedPreviewSnapshot = {
        before: { classes: beforeSnapshot.classes.map((item) => ({ ...item })), relations: beforeSnapshot.relations.map((item) => ({ ...item })), counts: beforeSnapshot.counts },
        after: { classes: candidate.classes.map((item) => ({ ...item })), relations: candidate.relations.map((item) => ({ ...item })), idRemaps: new Map(candidate.idRemaps || []) }
      };
      editHistory = editor.commitCandidate(candidate, {
        aiProposalId: currentProposal.proposal.id,
        aiProposalItem: currentProposal,
        proposalStatusesBefore
      });
      candidate.idRemaps?.forEach((realId, temporaryId) => {
        currentProposal.resolvedTemporaryIds ||= {};
        currentProposal.resolvedTemporaryIds[temporaryId] = realId;
      });
      if (candidate.idRemaps?.size) {
        currentProposal.availableIds = [...new Set([...(currentProposal.availableIds || []), ...candidate.idRemaps.values()])];
      }
    }
    const completedOperationIndexes = new Set(currentProposal.executionJob?.completedOperationIndexes || []);
    activeIndexes.forEach((index) => completedOperationIndexes.add(index));
    const allOperationsApplied = plan.operations.length > 0
      && plan.operations.every((_, index) => completedOperationIndexes.has(index));
    currentProposal.executionJob = {
      ...(currentProposal.executionJob || {}),
      status: allOperationsApplied ? 'completed' : 'partial',
      operationIndexes: plan.operations.map((_, index) => index),
      completedOperationIndexes: [...completedOperationIndexes].sort((left, right) => left - right),
      totalOperations: plan.operations.length,
      expectedFingerprint: stateFingerprint(),
      failureReason: ''
    };
    if (!allOperationsApplied) {
      currentProposal.status = 'pending';
      currentProposal.executionJob.completedOperationIndexes.forEach((index) => currentProposal.excludedOperationIndexes.add(index));
      currentProposal.baseFingerprint = stateFingerprint();
      currentProposal.baseDataHash = await currentDataHash();
      const note = '一部の操作だけを適用しました。未適用の操作は確認待ちとして残しています。';
      currentProposal.proposal.uncertainties ||= [];
      if (!currentProposal.proposal.uncertainties.includes(note)) currentProposal.proposal.uncertainties.push(note);
    } else {
      currentProposal.status = 'applied';
      const conversationItems = getCurrentConversation().items;
      for (const memberId of currentProposal.choiceBundleMemberIds || []) {
        const member = conversationItems.find((item) => item.type === 'proposal' && item.proposal?.id === memberId);
        if (!member) continue;
        member.status = 'applied';
        member.structureDependencyId = null;
        member.structureGateIds = [];
        member.structureGateGroups = [];
        member.resolvedTemporaryIds = {
          ...(member.resolvedTemporaryIds || {}), ...(currentProposal.resolvedTemporaryIds || {})
        };
        member.availableIds = [...new Set([...(member.availableIds || []), ...Object.values(currentProposal.resolvedTemporaryIds || {})])];
        member.executionJob = {
          ...(member.executionJob || {}), status: 'completed',
          operationIndexes: (member.proposal.operations || []).map((_, index) => index),
          completedOperationIndexes: (member.proposal.operations || []).map((_, index) => index),
          totalOperations: (member.proposal.operations || []).length,
          expectedFingerprint: stateFingerprint(), failureReason: ''
        };
      }
    }
    const proposalGroup = getCurrentConversation().items.find((item) => item.type === 'proposal'
      && (currentProposal.responseGroupId
        ? item.responseGroupId === currentProposal.responseGroupId
        : item === currentProposal));
    if (proposalGroup) proposalGroup.proposalListOpen = true;
    const bundleMemberIds = new Set(currentProposal.choiceBundleMemberIds || []);
    conversationItems.filter((item) => item.type === 'proposal' && item !== currentProposal && !bundleMemberIds.has(item.proposal.id)
      && !['applied', 'dismissed'].includes(item.status))
      .forEach((item) => {
        if (!allOperationsApplied && item.alternativeGroupId === currentProposal.alternativeGroupId) {
          item.status = 'stale';
          return;
        }
        const alternativeAlreadyChosen = item.alternativeGroupId && conversationItems.some((other) =>
          other.type === 'proposal' && other.alternativeGroupId === item.alternativeGroupId && other.status === 'applied');
        item.status = allOperationsApplied && item.alternativeGroupId && (item.alternativeGroupId === currentProposal.alternativeGroupId || alternativeAlreadyChosen)
          ? 'alternative-rejected' : 'stale';
      });
    const unlocksStructureDependents = conversationItems.some((item) => item.type === 'proposal'
      && (item.structureDependencyId === currentProposal.proposal.id
        || item.structureGateIds?.includes(currentProposal.proposal.id)
        || item.structureGateGroups?.some((ids) => ids.includes(currentProposal.proposal.id))));
    if (plan.operations.some((operation) => operation.type === 'addClass') || unlocksStructureDependents) {
      const proposalAdditions = plan.operations.filter((operation) => operation.type === 'addClass');
      const allProposalAdditions = conversationItems.filter((item) => item.type === 'proposal')
        .flatMap((item) => item.proposal.operations || []).filter((operation) => operation.type === 'addClass');
      const allProposalTemporaryIds = allProposalAdditions.map((operation) => operation.temporaryId).filter(Boolean);
      const knownTemporaryIds = new Map(Object.entries(currentProposal.resolvedTemporaryIds || {}));
      (candidate.idRemaps || new Map()).forEach((realId, temporaryId) => knownTemporaryIds.set(temporaryId, realId));
      const temporaryToReal = new Map(knownTemporaryIds);
      let currentFingerprint = stateFingerprint();
      let appliedHash = '';
      try { appliedHash = await currentDataHash(); } catch { /* Keep dependent proposals stale until the next preview can revalidate data. */ }
      for (const dependent of conversationItems.filter((item) => item.type === 'proposal'
        && item.choiceBundleRootId !== currentProposal.proposal.id
        && (item.structureDependencyId || item.structureGateIds?.length || item.structureGateGroups?.length))) {
        const dependency = conversationItems.find((item) => item.type === 'proposal'
          && item.proposal.id === dependent.structureDependencyId);
        const required = dependent.structureGateIds || [];
        const groups = dependent.structureGateGroups || [];
        const allItems = conversationItems.filter((item) => item.type === 'proposal');
        const statusFor = (proposalId) => allItems.find((item) => item.proposal.id === proposalId)?.status || 'missing';
        const terminalStatuses = ['dismissed', 'alternative-rejected', 'invalid', 'missing'];
        const directDependencyFailed = dependent.structureDependencyId
          && terminalStatuses.includes(statusFor(dependent.structureDependencyId));
        const hasFailedRequired = directDependencyFailed
          || required.some((id) => terminalStatuses.includes(statusFor(id)));
        const failedGroup = groups.some((ids) => !ids.some((id) => statusFor(id) === 'applied')
          && ids.every((id) => terminalStatuses.includes(statusFor(id))));
        const directDependencyApplied = !dependent.structureDependencyId || dependency?.status === 'applied';
        const dependenciesReady = directDependencyApplied
          && required.every((id) => statusFor(id) === 'applied')
          && groups.every((ids) => ids.some((id) => statusFor(id) === 'applied'));
        const dependencyMappings = new Map(Object.entries(dependent.resolvedTemporaryIds || {}));
        Object.entries(dependency?.resolvedTemporaryIds || {}).forEach(([temporaryId, realId]) =>
          dependencyMappings.set(temporaryId, realId));
        conversationItems.filter((item) => item.type === 'proposal' && item.status === 'applied')
          .forEach((item) => Object.entries(item.resolvedTemporaryIds || {}).forEach(([temporaryId, realId]) =>
            dependencyMappings.set(temporaryId, realId)));
        temporaryToReal.forEach((realId, temporaryId) => dependencyMappings.set(temporaryId, realId));
        const dependentOperations = proposalOperationsFor(dependent);
        const localTemporaryIds = new Set(dependentOperations
          .filter((operation) => operation.type === 'addClass' && operation.temporaryId)
          .map((operation) => operation.temporaryId));
        const externalTemporaryIds = allProposalTemporaryIds.filter((id) => !localTemporaryIds.has(id));
        const externalAdditions = allProposalAdditions.filter((operation) => !localTemporaryIds.has(operation.temporaryId));
        const remappedResult = resolveTemporaryClassReferences(externalAdditions, candidate.classes,
          dependentOperations, dependencyMappings, externalTemporaryIds);
        // Preserve each prerequisite's resolved node IDs even if another gate
        // in this dependency graph is still waiting.
        dependent.resolvedTemporaryIds = {
          ...(dependent.resolvedTemporaryIds || {}), ...Object.fromEntries(remappedResult.temporaryToReal)
        };
        const currentClassIds = new Set(candidate.classes.map((item) => item.id));
        // The proposed graph includes classes added by this same proposal.
        const projectedClassIds = new Set([...currentClassIds, ...localTemporaryIds]);
        const destinationsExist = remappedResult.operations.every((operation) => {
          const destinationId = operation.type === 'moveClass' ? operation.destinationId
            : operation.type === 'moveChildren' ? operation.to : null;
          return !destinationId || projectedClassIds.has(destinationId);
        });
        const moveSourcesExist = remappedResult.operations.every((operation) => {
          const sourceId = operation.type === 'moveClass' ? operation.classId
            : operation.type === 'moveChildren' ? operation.from : null;
          return !sourceId || projectedClassIds.has(sourceId);
        });
        let proposalApplicable = false;
        let proposalValidationError = null;
        if (dependenciesReady && !remappedResult.unresolved && destinationsExist && moveSourcesExist) {
          try {
            const resolvedAvailableIds = [...new Set([
              ...(dependent.availableIds || []), ...temporaryToReal.values()
            ])];
            editor.applyOperations(remappedResult.operations, currentFingerprint,
              dependent.editableIds, resolvedAvailableIds, dependent.operationPolicy);
            proposalApplicable = true;
          } catch (error) {
            proposalValidationError = String(error?.message || '変更操作の事前検証に失敗しました。').slice(0, 1200);
          }
        }
        const referencesResolved = dependenciesReady && !remappedResult.unresolved
          && destinationsExist && moveSourcesExist && proposalApplicable;
        if (referencesResolved) {
          const remapStoredOperations = (operations = []) => operations.map((operation) => {
            const next = { ...operation };
            for (const key of ['classId', 'parentId', 'destinationId', 'from', 'to']) {
              if (remappedResult.temporaryToReal.has(next[key])) {
                next[key] = remappedResult.temporaryToReal.get(next[key]);
              }
            }
            return next;
          });
          dependent.proposal.operations = remapStoredOperations(dependent.proposal.operations);
          dependent.operations = remapStoredOperations(dependent.operations || dependent.proposal.operations);
          for (const memberId of dependent.choiceBundleMemberIds || []) {
            const member = conversationItems.find((item) => item.type === 'proposal' && item.proposal?.id === memberId);
            if (!member) continue;
            member.proposal.operations = remapStoredOperations(member.proposal.operations);
            member.operations = remapStoredOperations(member.operations || member.proposal.operations);
          }
          dependent.resolvedTemporaryIds = {
            ...(dependent.resolvedTemporaryIds || {}), ...Object.fromEntries(remappedResult.temporaryToReal)
          };
          dependent.editableIds = [...new Set([...(dependent.editableIds || []), ...temporaryToReal.values()])];
          dependent.availableIds = [...new Set([...(dependent.availableIds || []), ...temporaryToReal.values()])];
          dependent.baseFingerprint = currentFingerprint;
          dependent.baseDataHash = appliedHash;
          dependent.structureDependencyId = null;
          dependent.dependencyFailureReason = '';
        }
        if (hasFailedRequired || failedGroup) {
          const failedIds = [dependent.structureDependencyId, ...required, ...groups.flat()]
            .filter((id) => id && terminalStatuses.includes(statusFor(id)));
          const failedLabels = failedIds.map((id) => allItems.find((item) => item.proposal.id === id)?.proposal.title || id);
          dependent.dependencyFailureReason = failedGroup
            ? `代替となる依存案がすべて見送りまたは適用不可です：${failedLabels.join('、')}`
            : `依存先が見送りまたは適用不可のため、この案は適用できません：${failedLabels.join('、')}`;
          dependent.status = 'waiting_structure';
          continue;
        }
        if (dependenciesReady && !referencesResolved) {
          dependent.status = 'invalid';
          dependent.failureReason = proposalValidationError || (remappedResult.unresolved
            ? '依存先のクラスIDを解決できませんでした。'
            : '依存先の適用後に変更操作を検証できませんでした。');
          dependent.dependencyFailureReason = '';
          dependent.executionJob = {
            ...(dependent.executionJob || {}), status: 'failed',
            failureReason: dependent.failureReason, expectedFingerprint: currentFingerprint
          };
          await dependent.onBatchCheckpoint?.(dependent.executionJob);
          continue;
        }
        const ready = required.every((id) => statusFor(id) === 'applied')
          && groups.every((ids) => ids.some((id) => statusFor(id) === 'applied'))
          && !dependent.structureDependencyId
          && referencesResolved;
        if (ready) {
          dependent.structureGateIds = [];
          dependent.structureGateGroups = [];
          dependent.baseFingerprint = currentFingerprint;
          dependent.baseDataHash = appliedHash;
          dependent.status = appliedHash ? 'pending' : 'stale';
          if (dependent.stage === 'cleanup' && appliedHash
            && (dependent.proposal.operations || []).length
            && (dependent.proposal.operations || []).every((operation) => operation.type === 'deleteClass')) {
            const deletionOperations = dependent.proposal.operations;
            const deletionFingerprint = stateFingerprint();
            dependent.executionJob = {
              ...(dependent.executionJob || {}), status: 'applying',
              operationIndexes: deletionOperations.map((_, index) => index),
              completedOperationIndexes: [], totalOperations: deletionOperations.length,
              expectedFingerprint: deletionFingerprint, failureReason: ''
            };
            try {
              await dependent.onBatchCheckpoint?.(dependent.executionJob);
              const deletionCandidate = editor.applyOperations(deletionOperations, deletionFingerprint,
                dependent.editableIds, dependent.availableIds, dependent.operationPolicy);
              const deletionBefore = editor.getState();
              editor.commitCandidate(deletionCandidate, {
                aiProposalId: dependent.proposal.id,
                aiProposalItem: dependent,
                proposalStatusesBefore: conversationItems.filter((item) => item.type === 'proposal')
                  .map((item) => ({ item, status: item.status }))
              });
              dependent.status = 'applied';
              dependent.executionJob = {
                ...dependent.executionJob, status: 'completed',
                completedOperationIndexes: deletionOperations.map((_, index) => index),
                expectedFingerprint: stateFingerprint(), failureReason: ''
              };
              dependent.appliedPreviewSnapshot = {
                before: { classes: deletionBefore.classes.map((item) => ({ ...item })),
                  relations: deletionBefore.relations.map((item) => ({ ...item })), counts: deletionBefore.counts },
                after: { classes: deletionCandidate.classes.map((item) => ({ ...item })),
                  relations: deletionCandidate.relations.map((item) => ({ ...item })),
                  idRemaps: new Map(deletionCandidate.idRemaps || []) }
              };
              await dependent.onBatchCheckpoint?.(dependent.executionJob);
              currentFingerprint = stateFingerprint();
              try { appliedHash = await currentDataHash(); } catch { appliedHash = ''; }
            } catch (error) {
              dependent.status = 'pending';
              dependent.executionJob = {
                ...(dependent.executionJob || {}), status: 'failed',
                failureReason: String(error?.message || '旧中間クラスの自動削除に失敗しました。').slice(0, 1200),
                expectedFingerprint: stateFingerprint()
              };
              dependent.baseFingerprint = stateFingerprint();
              try { dependent.baseDataHash = await currentDataHash(); } catch { dependent.baseDataHash = ''; }
              await dependent.onBatchCheckpoint?.(dependent.executionJob);
              console.error('[AIチャット 旧中間クラスの自動削除失敗]', error);
            }
          }
        } else {
          dependent.status = 'waiting_structure';
          dependent.dependencyFailureReason = '';
        }
      }
    }
    await currentProposal.onBatchCheckpoint?.({
      status: 'completed',
      operationIndexes: plan.operations.map((_, index) => index),
      completedOperationIndexes: plan.operations.map((_, index) => index),
      totalOperations: plan.operations.length,
      expectedFingerprint: stateFingerprint()
    });
    if (editHistory) editHistory.proposalStatusesAfter = conversationItems.filter((item) => item.type === 'proposal')
      .map((item) => ({ item, status: item.status }));
    const nextProposal = nextUnjudgedProposal(currentProposal);
    return { currentProposal, nextProposal };
  };
  const dismissProposalItem = async (item) => {
    if (!item || ['applied', 'dismissed', 'alternative-rejected', 'superseded'].includes(item.status)) return null;
    item.status = 'dismissed';
    const conversationItems = getCurrentConversation().items;
    const terminalStatuses = new Set(['dismissed', 'alternative-rejected', 'invalid', 'missing']);
    const statusFor = (proposalId) => conversationItems.find((entry) => entry.type === 'proposal'
      && entry.proposal?.id === proposalId)?.status || 'missing';
    conversationItems.filter((entry) => entry.type === 'proposal' && entry !== item
      && (entry.structureDependencyId === item.proposal.id
        || entry.structureGateIds?.includes(item.proposal.id)
        || entry.structureGateGroups?.some((ids) => ids.includes(item.proposal.id))))
      .forEach((entry) => {
        const requiredFailed = entry.structureDependencyId === item.proposal.id
          || (entry.structureGateIds || []).some((id) => terminalStatuses.has(statusFor(id)));
        const failedGroup = (entry.structureGateGroups || []).some((ids) =>
          !ids.some((id) => statusFor(id) === 'applied') && ids.every((id) => terminalStatuses.has(statusFor(id))));
        if (requiredFailed || failedGroup) {
          const failedId = entry.structureDependencyId === item.proposal.id ? item.proposal.id
            : [...(entry.structureGateIds || []), ...(entry.structureGateGroups || []).flat()]
              .find((id) => terminalStatuses.has(statusFor(id)));
          const failed = conversationItems.find((candidate) => candidate.type === 'proposal'
            && candidate.proposal?.id === failedId);
          entry.dependencyFailureReason = failedGroup
            ? '代替となる依存案がすべて見送りまたは適用不可です。'
            : `依存先「${failed?.proposal?.title || failedId}」が見送りのため、この案は適用できません。`;
          entry.status = 'waiting_structure';
        }
      });
    const proposalGroup = conversationItems.find((entry) => entry.type === 'proposal'
      && (item.responseGroupId ? entry.responseGroupId === item.responseGroupId : entry === item));
    if (proposalGroup) proposalGroup.proposalListOpen = true;
    await item.onBatchCheckpoint?.({
      status: 'dismissed',
      operationIndexes: (item.proposal.operations || []).map((_, index) => index),
      completedOperationIndexes: [],
      totalOperations: (item.proposal.operations || []).length,
      expectedFingerprint: stateFingerprint()
    });
    return { currentProposal: item, nextProposal: nextUnjudgedProposal(item) };
  };

  return {
      showPreview,
      navigatePreview,
      navigatePreviewPage,
      navigateConflictGroup,
      navigateConflictChoice,
      selectConflictChoice,
      transitionPreview,
      updatePreviewSelection,
      renderPreviewArrows,
      previewableProposals,
      hasUnsubmittedQuestions,
      applyCurrentProposal,
      dismissProposal: dismissProposalItem,
      dismissCurrentProposal: () => dismissProposalItem(previewPlan?.proposalItem),
      clear() { previewRequestId += 1; previewPlan = null; previewPageIndex = 0; previewGroups = []; activeReviewGroupIndex = 0; refreshReviewGroup = null; },
      get plan() { return previewPlan; },
      get groups() { return previewGroups; },
      get currentGroup() { return previewGroups[activeReviewGroupIndex] || null; }
    };
};
