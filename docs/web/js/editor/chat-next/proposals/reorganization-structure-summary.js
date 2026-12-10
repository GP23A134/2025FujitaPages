export function reorganizationStructureSummary(snapshot, {
  maxExamples = 500, maxGroups = 100, maxLabelLength = 160, rootGroupKeyByTopId = new Map()
} = {}) {
  const classes = snapshot?.context?.classes || [];
  const byId = new Map(classes.map((item) => [item.id, item]));
  const groups = new Map();
  let exampleCount = 0;
  const targets = classes.filter((item) => item.access === 'editable')
    .sort((left, right) => left.id.localeCompare(right.id));
  for (const target of targets) {
    let current = target;
    let topId = null;
    const visited = new Set();
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      if (current.type === 'top') { topId = current.id; break; }
      current = current.parentId ? byId.get(current.parentId) : null;
    }
    const key = rootGroupKeyByTopId.get(topId) || 'R1';
    if (!groups.has(key)) groups.set(key, { key, targetCount: 0, examples: [] });
    const group = groups.get(key);
    group.targetCount += 1;
    if (exampleCount < maxExamples && group.examples.length < 24) {
      group.examples.push({ id: target.id, type: target.type, label: String(target.label || '').slice(0, maxLabelLength) });
      exampleCount += 1;
    }
  }
  const targetGroups = [...groups.values()];
  return {
    editableCount: targets.length,
    targetGroups,
    omittedGroupCount: 0,
    exampleLimit: maxExamples
  };
}
