const STOP_TOKENS = new Set(['する', 'ある', 'いる', 'ため', 'など', 'その他', '対策', '対応', '推進', '事業', '活動', '支援']);
const segmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('ja', { granularity: 'word' }) : null;

function labelTokens(value) {
  const normalized = String(value || '').normalize('NFKC').toLocaleLowerCase('ja').replace(/[\p{P}\p{S}\s]+/gu, '');
  if (!normalized) return new Set();
  const words = segmenter
    ? [...segmenter.segment(String(value || '').normalize('NFKC').toLocaleLowerCase('ja'))]
      .filter((part) => part.isWordLike)
      .map((part) => part.segment.replace(/[\p{P}\p{S}\s]+/gu, ''))
      .filter((token) => token.length > 1 && !STOP_TOKENS.has(token))
    : [];
  const characters = [...normalized];
  const bigrams = characters.length < 2 ? characters : characters.slice(0, -1)
    .map((character, index) => `#${character}${characters[index + 1]}`)
    .filter((token) => !STOP_TOKENS.has(token.slice(1)));
  return new Set([...words.map((word) => `w:${word}`), ...bigrams]);
}

function tokenSimilarity(left, right) {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return (2 * shared) / (left.size + right.size);
}

function clusterLabels(targets, groupKey, maxLabelLength = Infinity) {
  const clusters = [];
  const clustersByToken = new Map();
  for (const target of targets) {
    const tokens = labelTokens(target.label);
    let best = null;
    let bestScore = 0;
    const candidateIndexes = new Set();
    for (const token of tokens) {
      for (const index of clustersByToken.get(token) || []) candidateIndexes.add(index);
    }
    for (const index of candidateIndexes) {
      const cluster = clusters[index];
      const score = tokenSimilarity(tokens, cluster.representativeTokens);
      if (score > bestScore) { best = cluster; bestScore = score; }
    }
    if (!best || bestScore < 0.34) {
      clusters.push({ index: clusters.length, representativeTokens: tokens, members: [] });
      best = clusters.at(-1);
    }
    best.members.push({ id: target.id, type: target.type, label: String(target.label || '') });
    for (const token of best.representativeTokens) {
      if (!clustersByToken.has(token)) clustersByToken.set(token, new Set());
      clustersByToken.get(token).add(best.index);
    }
  }
  return clusters.map((cluster, index) => ({
    key: `${groupKey}-C${index + 1}`,
    targetCount: cluster.members.length,
    members: cluster.members.map((member) => ({
      id: member.id,
      ...member,
      label: String(member.label || '').slice(0, maxLabelLength)
    }))
  }));
}

export function reorganizationStructureSummary(snapshot, {
  rootGroupKeyByTopId = new Map(), rootGroupKeyByRootId = new Map(), maxLabelLength = Infinity
} = {}) {
  const classes = snapshot?.context?.classes || [];
  const byId = new Map(classes.map((item) => [item.id, item]));
  const groups = new Map();
  const targets = classes.filter((item) => item.access === 'editable')
    .sort((left, right) => String(left.label || '').localeCompare(String(right.label || ''), 'ja')
      || String(left.type || '').localeCompare(String(right.type || '')));
  for (const target of targets) {
    let current = target;
    let topId = null;
    let rootGroupKey = null;
    const visited = new Set();
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      if (rootGroupKeyByRootId.has(current.id)) {
        rootGroupKey = rootGroupKeyByRootId.get(current.id);
        break;
      }
      if (current.type === 'top') { topId = current.id; break; }
      current = current.parentId ? byId.get(current.parentId) : null;
    }
    const key = rootGroupKey || rootGroupKeyByTopId.get(topId) || 'R1';
    if (!groups.has(key)) groups.set(key, { key, targetCount: 0, members: [] });
    const group = groups.get(key);
    group.targetCount += 1;
    group.members.push({ id: target.id, type: target.type, label: String(target.label || '') });
  }
  const targetGroups = [...groups.values()].map((group) => ({
    key: group.key,
    targetCount: group.targetCount,
    clusters: clusterLabels(group.members, group.key, maxLabelLength)
  }));
  return {
    editableCount: targets.length,
    targetGroups,
    omittedGroupCount: 0
  };
}
