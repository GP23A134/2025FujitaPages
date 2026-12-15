const STRUCTURE_CATEGORY_KEY_PATTERN = /^[A-Za-z0-9_-]{1,40}$/u;

export function applyDirectStructureLabelOverrides(categories, selectedStructureNodes, previousStructure = []) {
  const labelsByKey = new Map((selectedStructureNodes || [])
    .filter((item) => item?.directLabelOverride === true && typeof item.key === 'string'
      && typeof item.label === 'string' && item.label.trim())
    .map((item) => [item.key, item.label.trim().slice(0, 160)]));
  if (!labelsByKey.size) return categories;
  const result = [...(categories || [])];
  for (const [selectionKey, label] of labelsByKey) {
    const key = selectionKey.startsWith('new:') ? selectionKey.slice(4) : '';
    if (!key || result.some((category) => category?.k === 'new_middle' && category.i === key)) continue;
    const previous = (previousStructure || []).find((item) => item?.kind === 'new_middle' && item.key === key);
    if (!previous) continue;
    const restored = {
      k: 'new_middle', c: null, i: key, n: label,
      p: previous.parentId || null, q: previous.parentKey || null, r: previous.criteria || ''
    };
    const previousIndex = previousStructure.indexOf(previous);
    const insertIndex = result.findIndex((category) => {
      const matchingPrevious = previousStructure.findIndex((item) => item?.kind === category?.k
        && (category?.k === 'new_middle' ? item.key === category.i : item.classId === category.c));
      return matchingPrevious > previousIndex;
    });
    if (insertIndex < 0) result.push(restored);
    else result.splice(insertIndex, 0, restored);
  }
  return result.map((category) => {
    if (category?.k !== 'new_middle' || typeof category.i !== 'string') return category;
    const label = labelsByKey.get(`new:${category.i}`);
    return label ? { ...category, n: label } : category;
  });
}

export function applyDirectStructurePlanLabelOverrides(structurePlan, selectedStructureNodes) {
  if (!structurePlan || !Array.isArray(structurePlan.categories)) return structurePlan;
  const labelsByKey = new Map((selectedStructureNodes || [])
    .filter((item) => item?.directLabelOverride === true && typeof item.key === 'string'
      && item.key.startsWith('new:') && typeof item.label === 'string' && item.label.trim())
    .map((item) => [item.key.slice(4), item.label.trim().slice(0, 160)]));
  if (!labelsByKey.size) return structurePlan;
  const categories = structurePlan.categories.map((category) => {
    const label = category?.kind === 'new_middle' ? labelsByKey.get(category.key) : null;
    return label ? { ...category, label } : category;
  });
  const labelByTemporaryId = new Map(categories
    .filter((category) => category?.kind === 'new_middle' && labelsByKey.has(category.key))
    .map((category) => [category.tempId, category.label]));
  const additions = (structurePlan.additions || []).map((addition) => labelByTemporaryId.has(addition.temporaryId)
    ? { ...addition, label: labelByTemporaryId.get(addition.temporaryId) } : addition);
  return { ...structurePlan, categories, additions };
}

export function reuseSelectedStructureCategories(categories, {
  eligibleDestinations = [], selectedExistingMiddleIds = new Set(),
  localIdByOpaqueId = new Map(), opaqueIdByLocalId = new Map(),
  rootParentOpaqueIdByGroupKey = new Map()
} = {}) {
  const resolvedNewKeys = new Map();
  return (categories || []).map((category) => {
    let item = category;
    if (item?.q && resolvedNewKeys.has(item.q)) {
      const resolvedParentId = resolvedNewKeys.get(item.q);
      if (resolvedParentId) {
        item = { ...item, p: opaqueIdByLocalId.get(resolvedParentId) || null, q: null };
      }
    }
    if (!['new_middle', 'existing_middle'].includes(item?.k)) return item;

    const normalizedLabel = String(item.n || '').normalize('NFKC').trim().toLocaleLowerCase();
    const matches = normalizedLabel
      ? eligibleDestinations.filter((destination) => {
        const localId = localIdByOpaqueId.get(destination.id);
        return selectedExistingMiddleIds.has(destination.id) && localId
          && String(destination.label || '').normalize('NFKC').trim().toLocaleLowerCase() === normalizedLabel;
      }) : [];
    if (matches.length > 1) {
      if (item.i) resolvedNewKeys.set(item.i, null);
      return {
        ...item,
        selectionAmbiguity: matches.map((candidate) => ({
          id: candidate.id, label: candidate.label, parentLabel: candidate.parentLabel || ''
        }))
      };
    }
    const existing = matches[0] || null;
    if (item.k === 'existing_middle') {
      const matchedExisting = existing && existing.id === item.c;
      return {
        ...item,
        selectionResolvedByApp: Boolean(matchedExisting),
        p: !item.q && rootParentOpaqueIdByGroupKey.has(item.p)
          ? rootParentOpaqueIdByGroupKey.get(item.p) : item.p
      };
    }
    const existingClassId = existing ? localIdByOpaqueId.get(existing.id) : null;
    if (existingClassId) {
      if (item.i) resolvedNewKeys.set(item.i, existingClassId);
      return {
        ...item,
        k: 'existing_middle', c: existing.id, i: null,
        selectionResolvedByApp: true,
        p: !item.q && rootParentOpaqueIdByGroupKey.has(item.p)
          ? rootParentOpaqueIdByGroupKey.get(item.p) : item.p
      };
    }
    if (item.i) resolvedNewKeys.set(item.i, null);
    // classId is meaningful only for existing_middle. Ignore stale model IDs on new nodes.
    return item.c === null ? item : { ...item, c: null };
  });
}

export function resetDraftNewStructureCategories(categories, previousStructure = [], revisionScope = 'full', selectedStructureNodes = []) {
  const current = Array.isArray(categories) ? [...categories] : [];
  const previousCategories = (previousStructure || []).filter((item) => ['existing_middle', 'new_middle'].includes(item?.kind));
  const previousExisting = previousCategories.filter((item) => item.kind === 'existing_middle');
  const selectedKeys = new Set((selectedStructureNodes || []).map((item) => item?.key).filter(Boolean));
  const categoryKey = (item) => item?.k === 'existing_middle' && item.c
    ? `existing:${item.c}`
    : item?.k === 'new_middle' && item.i ? `new:${item.i}` : '';
  const returnedKeys = new Set(current.map(categoryKey).filter(Boolean));
  const retained = !current.length
    ? revisionScope === 'partial'
      ? previousCategories.filter((item) => !selectedKeys.has(item.selectionKey))
      : previousExisting
    : revisionScope === 'partial'
      ? previousCategories.filter((item) => !selectedKeys.has(item.selectionKey)
        && !returnedKeys.has(item.selectionKey))
      : [];
  const restored = retained.map((item) => item.kind === 'existing_middle' ? ({
    k: 'existing_middle', c: item.classId, i: null, n: item.label,
    p: item.parentId, q: item.parentKey || null, r: item.criteria
  }) : ({
    k: 'new_middle', c: null, i: item.key, n: item.label,
    p: item.parentId, q: item.parentKey || null, r: item.criteria
  }));
  return {
    categories: [...restored, ...current],
    preservedExistingCount: restored.filter((item) => item.k === 'existing_middle').length,
    preservedNewCount: restored.filter((item) => item.k === 'new_middle').length
  };
}

export function getNewStructureCategoryIdentityError(item, temporaryClassesByKey) {
  if (item.classId !== null) return '既存分類先IDが指定されています';
  if (typeof item.key !== 'string' || !STRUCTURE_CATEGORY_KEY_PATTERN.test(item.key)) {
    return '分類先キーの形式が不正です';
  }
  if (typeof item.tempId !== 'string' || !item.tempId || item.tempId.startsWith('@')) {
    return '分類先の一時IDが不正です';
  }
  if (temporaryClassesByKey.has(item.key)) return '分類先キーが重複しています';
  return null;
}
