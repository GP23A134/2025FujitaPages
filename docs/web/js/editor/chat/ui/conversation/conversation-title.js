// Both the UI list and the agent history derive default titles the same way.
export function conversationTitleFromItems(items, limit = 32) {
  const firstRequest = Array.isArray(items)
    ? items.find((item) => item?.type === 'message' && item.role === 'user' && typeof item.text === 'string')
    : null;
  const normalized = String(firstRequest?.text || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return '新しい相談';
  return normalized.length > limit ? `${normalized.slice(0, limit)}…` : normalized;
}
