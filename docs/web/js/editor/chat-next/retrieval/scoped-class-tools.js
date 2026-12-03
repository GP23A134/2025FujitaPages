const PAGE_SIZE = 40;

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

const cursorSchema = { type: ['string', 'null'] };

export const SCOPED_CLASS_TOOLS = Object.freeze([
  tool('read_hierarchy_index', '参照を許可されたクラス階層の一覧をページ単位で読む。続きがある場合は返されたnextCursorを渡す。', {
    cursor: cursorSchema
  }),
  tool('read_direct_children', '参照を許可された親クラスの直接の子クラスをページ単位で読む。parentIdは既知の不透明IDを使う。', {
    parentId: { type: 'string' }, cursor: cursorSchema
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

function readCursor(cursor, length) {
  if (cursor === null) return 0;
  if (typeof cursor !== 'string' || !/^p:\d+$/u.test(cursor)) {
    const error = new Error('ページカーソルが不正です。');
    error.code = 'invalid_cursor';
    throw error;
  }
  const offset = Number(cursor.slice(2));
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > length) {
    const error = new Error('ページカーソルが現在の取得範囲にありません。');
    error.code = 'invalid_cursor';
    throw error;
  }
  return offset;
}

function page(items, cursor) {
  const offset = readCursor(cursor, items.length);
  const records = items.slice(offset, offset + PAGE_SIZE);
  const nextOffset = offset + records.length;
  return {
    items: records,
    nextCursor: nextOffset < items.length ? `p:${nextOffset}` : null,
    totalAvailable: items.length
  };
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
      result = page(classes.map(normalizeClass), args.cursor);
    } else if (name === 'read_direct_children') {
      if (!byId.has(args.parentId)) {
        return { ok: false, code: 'out_of_scope', message: '指定された親クラスは今回の参照範囲にありません。参照範囲を変更せず、利用者へ確認してください。' };
      }
      const children = classes.filter((item) => item.parentId === args.parentId).map(normalizeClass);
      result = { parentId: args.parentId, ...page(children, args.cursor) };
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
