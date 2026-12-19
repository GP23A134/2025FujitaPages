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
    if (!key || result.some((category) => ['new_top', 'new_middle'].includes(category?.k) && category.i === key)) continue;
    const previous = (previousStructure || []).find((item) => ['new_top', 'new_middle'].includes(item?.kind) && item.key === key);
    if (!previous) continue;
    const restored = {
      k: previous.kind, c: null, i: key, n: label,
      p: previous.kind === 'new_top' ? previous.groupKey || null : previous.parentId || null,
      q: previous.parentKey || null, r: previous.criteria || ''
    };
    const previousIndex = previousStructure.indexOf(previous);
    const insertIndex = result.findIndex((category) => {
      const matchingPrevious = previousStructure.findIndex((item) => item?.kind === category?.k
        && (['new_top', 'new_middle'].includes(category?.k) ? item.key === category.i : item.classId === category.c));
      return matchingPrevious > previousIndex;
    });
    if (insertIndex < 0) result.push(restored);
    else result.splice(insertIndex, 0, restored);
  }
  return result.map((category) => {
    if (!['new_top', 'new_middle'].includes(category?.k) || typeof category.i !== 'string') return category;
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
    const label = ['new_top', 'new_middle'].includes(category?.kind) ? labelsByKey.get(category.key) : null;
    return label ? { ...category, label } : category;
  });
  const labelByTemporaryId = new Map(categories
    .filter((category) => ['new_top', 'new_middle'].includes(category?.kind) && labelsByKey.has(category.key))
    .map((category) => [category.tempId, category.label]));
  const additions = (structurePlan.additions || []).map((addition) => labelByTemporaryId.has(addition.temporaryId)
    ? { ...addition, label: labelByTemporaryId.get(addition.temporaryId) } : addition);
  return { ...structurePlan, categories, additions };
}

export function resetDraftNewStructureCategories(categories, previousStructure = [], revisionScope = 'full', selectedStructureNodes = []) {
  const current = Array.isArray(categories) ? [...categories] : [];
  const previousCategories = (previousStructure || []).filter((item) => ['existing_middle', 'new_middle', 'new_top'].includes(item?.kind));
  const previousExisting = previousCategories.filter((item) => item.kind === 'existing_middle');
  const selectedKeys = new Set((selectedStructureNodes || []).map((item) => item?.key).filter(Boolean));
  const categoryKey = (item) => item?.k === 'existing_middle' && item.c
    ? `existing:${item.c}`
    : ['new_top', 'new_middle'].includes(item?.k) && item.i ? `new:${item.i}` : '';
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
    k: item.kind, c: null, i: item.key, n: item.label,
    p: item.kind === 'new_top' ? item.groupKey || null : item.parentId, q: item.parentKey || null, r: item.criteria
  }));
  return {
    categories: [...restored, ...current],
    preservedExistingCount: restored.filter((item) => item.k === 'existing_middle').length,
    preservedNewCount: restored.filter((item) => ['new_top', 'new_middle'].includes(item.k)).length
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
