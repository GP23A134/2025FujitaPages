const clean = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

export function formatUnsupportedParts(parts, { heading = '対応できない内容' } = {}) {
  if (!Array.isArray(parts)) return '';
  const lines = parts.slice(0, 8).map((part) => {
    if (typeof part === 'string') return clean(part, 500);
    if (!part || typeof part !== 'object' || Array.isArray(part)) return '';
    const description = clean(part.description, 300);
    const reason = clean(part.reason, 500);
    if (!description) return '';
    return reason ? `${description}：${reason}` : description;
  }).filter(Boolean);
  if (!lines.length) return '';
  return `${heading}：\n${lines.map((line) => `・${line}`).join('\n')}`;
}
