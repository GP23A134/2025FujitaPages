const MOVE_TYPE_BY_CLASS = Object.freeze({
  class: 'move_target_class', middle: 'move_middle_class', top: 'move_top_class'
});
const RENAME_TYPE_BY_CLASS = Object.freeze({
  class: 'rename_target_class', middle: 'rename_middle_class', top: 'rename_top_class'
});
const DELETE_TYPE_BY_CLASS = Object.freeze({ middle: 'delete_middle_class', top: 'delete_top_class' });

function existingReference(id) {
  if (id.startsWith('@')) return { kind: 'temporary_class', classId: null, tempId: id.slice(1) };
  return { kind: 'existing_class', classId: id, tempId: null };
}

export function expandCompactProposalOperations(response, snapshot, allowedOperations = []) {
  if (!response || typeof response !== 'object' || !Array.isArray(response.proposals)) return response;
  const classTypeById = new Map((snapshot?.context?.classes || []).map((item) => [item.id, item.type]));
  const editableOpaqueIds = (snapshot?.context?.classes || [])
    .filter((item) => item.access === 'editable').map((item) => item.id);
  const isAllowed = (type) => allowedOperations.includes(type);
  const expand = (tuple) => {
    if (!Array.isArray(tuple) || tuple.length < 2 || tuple.length > 5
      || tuple.some((value) => typeof value !== 'string')) {
      throw new Error('短縮形式の提案操作が不正です。');
    }
    const [code, first, second, third, fourth] = tuple;
    const targetType = classTypeById.get(first);
    if (code === 'm' && tuple.length === 3) {
      const type = MOVE_TYPE_BY_CLASS[targetType];
      if (!type || !isAllowed(type)) throw new Error('短縮形式の移動操作が許可範囲外です。');
      return { type, target: existingReference(first), newParent: existingReference(second), tempId: null, label: null };
    }
    if (code === 'p' && tuple.length === 2 && targetType === 'middle' && isAllowed('promote_middle_class')) {
      return { type: 'promote_middle_class', target: existingReference(first), newParent: null, tempId: null, label: null };
    }
    if (code === 'd' && tuple.length === 2) {
      const type = DELETE_TYPE_BY_CLASS[targetType];
      if (!type || !isAllowed(type)) throw new Error('短縮形式の削除操作が許可範囲外です。');
      return { type, target: existingReference(first), newParent: null, tempId: null, label: null };
    }
    if (code === 'a' && tuple.length === 5) {
      const [, classType, tempId, label, parentId] = tuple;
      const type = classType === 'top' ? 'add_top_class' : classType === 'middle' ? 'add_middle_class' : '';
      if (!type || !isAllowed(type) || !tempId || tempId.startsWith('@') || !label
        || (classType === 'top' ? parentId !== '-' : !parentId || parentId === '-')) {
        throw new Error('短縮形式の追加操作が不正または許可範囲外です。');
      }
      return {
        type, target: null,
        newParent: parentId === '-' ? null : existingReference(parentId),
        tempId, label
      };
    }
    if (code === 'r' && tuple.length === 3) {
      const type = RENAME_TYPE_BY_CLASS[targetType];
      if (!type || !isAllowed(type)) throw new Error('短縮形式の名称変更が許可範囲外です。');
      return { type, target: existingReference(first), newParent: null, tempId: null, label: second };
    }
    throw new Error('短縮形式の提案操作コードまたは引数が不正です。');
  };
  const proposals = response.proposals.map((proposal) => ({
    ...proposal,
    operations: Array.isArray(proposal?.operations) ? proposal.operations.map(expand) : proposal?.operations
  }));
  const moves = new Map();
  proposals.forEach((proposal) => (proposal.operations || []).forEach((operation) => {
    if (operation.type.startsWith('move_') && operation.target?.kind === 'existing_class') {
      moves.set(operation.target.classId, {
        targetId: operation.target.classId, disposition: 'move', reason: ''
      });
    }
  }));
  const reviews = [...moves.values()];
  const compactReviews = response.targetReviews;
  if (!compactReviews || typeof compactReviews !== 'object' || Array.isArray(compactReviews)
    || !Array.isArray(compactReviews.unchangedIds) || !Array.isArray(compactReviews.holds)) {
    throw new Error('短縮形式の対象判定が不正です。');
  }
  compactReviews.unchangedIds.forEach((targetId) => {
    if (typeof targetId !== 'string') throw new Error('現状維持対象のIDが不正です。');
    reviews.push({ targetId, disposition: 'unchanged', reason: '' });
  });
  compactReviews.holds.forEach((item) => {
    if (!Array.isArray(item) || item.length !== 2 || item.some((value) => typeof value !== 'string')
      || !item[0].trim() || !item[1].trim()) throw new Error('保留対象または理由が不正です。');
    reviews.push({ targetId: item[0], disposition: 'hold', reason: item[1] });
  });
  const reviewedIds = new Set(reviews.map((review) => review.targetId));
  editableOpaqueIds.forEach((targetId) => {
    if (reviewedIds.has(targetId)) return;
    reviews.push({
      targetId,
      disposition: 'hold',
      reason: 'AIの判定が返されなかったため、安全のため保留しました。'
    });
  });
  return {
    ...response,
    proposals,
    targetReviews: reviews
  };
}
