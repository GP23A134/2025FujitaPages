export function createPreviewReviewGroups(operations, isReorganization, grouped, parentGroupThreshold = 5) {
  const items = Array.isArray(operations) ? operations : [];
  if (isReorganization) {
    return [{ key: 'common', kind: 'common', indexes: items.map((_, index) => index), title: 'すべての変更' }];
  }
  if ((grouped || []).some((group) => group.destinationId && group.indexes.length >= parentGroupThreshold)) {
    return grouped;
  }
  return [{ key: 'common', kind: 'common', indexes: items.map((_, index) => index), title: 'すべての変更' }];
}
