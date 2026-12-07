const tool = (name, description, properties) => ({
  type: 'function',
  name,
  description,
  strict: true,
  parameters: {
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false
  }
});
const SEARCH_RESULT_LIMIT = 20;

export const SCOPED_CLASS_TOOLS = Object.freeze([
  tool('read_hierarchy_index', '参照を許可されたクラス階層の全一覧を読む。', {}),
  tool('read_direct_children', '参照を許可された親クラスの直接の子クラスをすべて読む。parentIdは既知の不透明IDを使う。', {
    parentId: { type: 'string' }
  }),
  tool('search_classes_by_name', '今回の参照範囲内でクラス名を検索する。最大20件を返し、totalAvailableから残り件数を把握する。', {
    query: { type: 'string', minLength: 2, maxLength: 120 }
  }),
  tool('read_class_details', '参照を許可されたクラスの名称、種別、親、編集可否、配下件数を読む。', {
    classIds: { type: 'array', items: { type: 'string' } }
  })
]);

function checkSnapshot(editorContext, snapshot) {
  if (!snapshot?.fingerprint || editorContext.getFingerprint() !== snapshot.fingerprint) {
    const error = new Error('クラスデータが調査中に変わりました。最新状態で依頼し直してください。');
    error.code = 'stale_scope';
    throw error;
  }
}

function normalizeClass(item) {
  return {
    id: item.id,
    label: item.label,
    type: item.type,
    access: item.access,
    ...(item.parentId ? { parentId: item.parentId } : {}),
    ...(Number.isFinite(item.descendantTargetCount) ? { descendantTargetCount: item.descendantTargetCount } : {})
  };
}

export function createScopedClassTools({ editorContext, snapshot }) {
  const classes = Array.isArray(snapshot?.context?.classes) ? snapshot.context.classes : [];
  const byId = new Map(classes.map((item) => [item.id, item]));
  const definitions = SCOPED_CLASS_TOOLS;

  async function execute(name, args, { signal } = {}) {
    if (signal?.aborted) throw signal.reason || Object.assign(new Error('処理が中断されました。'), { name: 'AbortError' });
    checkSnapshot(editorContext, snapshot);
    let result;
    if (name === 'read_hierarchy_index') {
      result = { items: classes.map(normalizeClass), totalAvailable: classes.length };
    } else if (name === 'read_direct_children') {
      if (!byId.has(args.parentId)) {
        return { ok: false, code: 'out_of_scope', message: '指定された親クラスは今回の参照範囲にありません。参照範囲を変更せず、利用者へ確認してください。' };
      }
      const children = classes.filter((item) => item.parentId === args.parentId).map(normalizeClass);
      result = { parentId: args.parentId, items: children, totalAvailable: children.length };
    } else if (name === 'search_classes_by_name') {
      const query = typeof args.query === 'string' ? args.query.normalize('NFKC').trim().toLocaleLowerCase() : '';
      const queryLength = Array.from(query).length;
      if (queryLength < 2 || queryLength > 120) {
        return { ok: false, code: 'invalid_arguments', message: '検索語は2文字以上120文字以内で指定してください。' };
      }
      const matches = classes.filter((item) => String(item.label || '').normalize('NFKC').toLocaleLowerCase().includes(query));
      const ranked = [...matches].sort((left, right) => {
        const leftLabel = String(left.label || '').normalize('NFKC').toLocaleLowerCase();
        const rightLabel = String(right.label || '').normalize('NFKC').toLocaleLowerCase();
        const rank = (label) => label === query ? 0 : label.startsWith(query) ? 1 : 2;
        return rank(leftLabel) - rank(rightLabel) || leftLabel.localeCompare(rightLabel, 'ja');
      });
      result = {
        items: ranked.slice(0, SEARCH_RESULT_LIMIT).map(normalizeClass),
        totalAvailable: ranked.length,
        hasMore: ranked.length > SEARCH_RESULT_LIMIT
      };
    } else if (name === 'read_class_details') {
      if (!Array.isArray(args.classIds)) {
        return { ok: false, code: 'invalid_arguments', message: 'classIdsは配列で指定してください。' };
      }
      const unknown = args.classIds.filter((id) => !byId.has(id));
      if (unknown.length) {
        return { ok: false, code: 'out_of_scope', message: '指定されたクラスの一部が今回の参照範囲にありません。参照範囲を変更せず、利用者へ確認してください。' };
      }
      result = { classes: [...new Set(args.classIds)].map((id) => normalizeClass(byId.get(id))) };
    } else {
      return { ok: false, code: 'unknown_tool', message: 'この読み取りツールは利用できません。' };
    }
    checkSnapshot(editorContext, snapshot);
    return { ok: true, ...result };
  }

  return Object.freeze({ definitions, execute });
}
