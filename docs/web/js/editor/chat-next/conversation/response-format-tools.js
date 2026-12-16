const text = { type: 'string', maxLength: 1200 };
const optionalText = { type: ['string', 'null'], maxLength: 1200 };

const groupSchema = {
  type: 'object', additionalProperties: false,
  properties: { heading: text, items: { type: 'array', maxItems: 12, items: text } },
  required: ['heading', 'items']
};

export const RESPONSE_FORMAT_TOOLS = Object.freeze([
  Object.freeze({
    type: 'function', name: 'format_comparison_table', strict: true,
    description: '比較・分類案・対応関係を表で示すと読みやすい場合に使う。結論や重要な根拠も短く添えられる。',
    parameters: { type: 'object', additionalProperties: false,
      properties: {
        introduction: optionalText,
        headers: { type: 'array', minItems: 2, maxItems: 5, items: { type: 'string', minLength: 1, maxLength: 80 } },
        rows: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'array', minItems: 2, maxItems: 5, items: text } },
        note: optionalText
      }, required: ['introduction', 'headers', 'rows', 'note'] }
  }),
  Object.freeze({
    type: 'function', name: 'format_grouped_points', strict: true,
    description: '複数の論点を見出しごとに分けると読みやすい場合に使う。',
    parameters: { type: 'object', additionalProperties: false,
      properties: { introduction: optionalText, groups: { type: 'array', minItems: 1, maxItems: 6, items: groupSchema }, ending: optionalText },
      required: ['introduction', 'groups', 'ending'] }
  }),
  Object.freeze({
    type: 'function', name: 'format_steps', strict: true,
    description: '作業手順や順番のある説明を番号付きリストで示す場合に使う。',
    parameters: { type: 'object', additionalProperties: false,
      properties: { introduction: optionalText, steps: { type: 'array', minItems: 1, maxItems: 12, items: text }, ending: optionalText },
      required: ['introduction', 'steps', 'ending'] }
  }),
  Object.freeze({
    type: 'function', name: 'format_decision_summary', strict: true,
    description: '結論・理由・未決事項を分けて短く整理する場合に使う。',
    parameters: { type: 'object', additionalProperties: false,
      properties: { conclusion: { type: 'string', minLength: 1, maxLength: 800 }, reasons: { type: 'array', maxItems: 6, items: text }, undecided: optionalText },
      required: ['conclusion', 'reasons', 'undecided'] }
  })
]);

const clean = (value) => typeof value === 'string' ? value.trim() : '';

export function executeResponseFormatTool(name, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TypeError('表示形式の引数が不正です。');
  if (name === 'format_comparison_table') {
    const { introduction, headers, rows, note } = args;
    if (!Array.isArray(headers) || headers.length < 2 || headers.length > 5 || !Array.isArray(rows) || !rows.length
      || rows.some((row) => !Array.isArray(row) || row.length !== headers.length)) throw new TypeError('表の列と行が一致しません。');
    const cell = (value) => clean(value).replace(/\|/gu, '\\|').replace(/[\r\n]+/gu, '<br>');
    const table = [`| ${headers.map(cell).join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`)].join('\n');
    return [clean(introduction), table, clean(note)].filter(Boolean).join('\n\n');
  }
  if (name === 'format_grouped_points') {
    if (!Array.isArray(args.groups) || !args.groups.length) throw new TypeError('整理する論点がありません。');
    const groups = args.groups.map((group) => [clean(group.heading) ? `### ${clean(group.heading)}` : '', ...(group.items || []).map((item) => `- ${clean(item)}`)].filter(Boolean).join('\n'));
    return [clean(args.introduction), ...groups, clean(args.ending)].filter(Boolean).join('\n\n');
  }
  if (name === 'format_steps') {
    if (!Array.isArray(args.steps) || !args.steps.length) throw new TypeError('手順がありません。');
    return [clean(args.introduction), args.steps.map((step, index) => `${index + 1}. ${clean(step)}`).join('\n'), clean(args.ending)].filter(Boolean).join('\n\n');
  }
  if (name === 'format_decision_summary') {
    const reasons = Array.isArray(args.reasons) ? args.reasons.map(clean).filter(Boolean) : [];
    return [clean(args.conclusion), reasons.length ? reasons.map((reason) => `- ${reason}`).join('\n') : '', clean(args.undecided) ? `未決事項：${clean(args.undecided)}` : ''].filter(Boolean).join('\n\n');
  }
  throw new TypeError('未対応の表示形式ツールです。');
}
