const UNCLASSIFIED_LABEL = '未分類';

const localIdFor = (item, localIdByOpaqueId) =>
  localIdByOpaqueId?.get(item?.id) || String(item?.id || '').split('/').pop();
const idSegment = (id) => String(id || '').split(/[/?#]/u).filter(Boolean).at(-1) || '';

export function isUnclassifiedInstanceTop(item, localId = '') {
  return item?.type === 'top'
    && (idSegment(item.id) === 't_0' || idSegment(localId) === 't_0'
      || item.isUnclassified === true || String(item.label || '').trim() === UNCLASSIFIED_LABEL);
}

export function isInstanceReorganizationPlan(mode, targetTypes) {
  return mode === 'instance' && Array.isArray(targetTypes) && targetTypes.includes('class');
}

export function buildInstanceUpperClassParents({
  editableClasses = [],
  referenceClasses = [],
  localIdByOpaqueId
} = {}) {
  const unique = new Map();
  [...editableClasses, ...referenceClasses].forEach((item) => {
    const localId = localIdFor(item, localIdByOpaqueId);
    if (!item?.id || item.type !== 'top' || isUnclassifiedInstanceTop(item, localId)) return;
    if (!unique.has(item.id)) unique.set(item.id, {
      id: item.id,
      label: String(item.label || '').slice(0, 160),
      type: 'top',
      ...(item.access ? { access: item.access } : {})
    });
  });
  return [...unique.values()];
}

export function isInstanceTerminalParent({ parentType, parentId, parentLabel, parentKind } = {}) {
  if (parentKind) return parentKind === 'new_top';
  if (parentType !== 'top') return false;
  return idSegment(parentId) !== 't_0' && String(parentLabel || '').trim() !== UNCLASSIFIED_LABEL;
}
