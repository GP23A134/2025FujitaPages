const STRUCTURE_CATEGORY_KEY_PATTERN = /^[A-Za-z0-9_-]{1,40}$/u;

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
