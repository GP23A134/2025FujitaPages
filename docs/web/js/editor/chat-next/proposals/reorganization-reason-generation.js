const REASON_FALLBACK = '共通する説明を生成できませんでした。';

export function buildReorganizationReasonGroups(proposals, classes = [], structurePlan = null, maxExamples = 16) {
  const classById = new Map(classes.map((item) => [item.id, item]));
  const additionsById = new Map();
  for (const item of proposals || []) {
    for (const operation of item?.operations || []) {
      if (operation?.type === 'addClass' && operation.temporaryId) additionsById.set(operation.temporaryId, operation);
    }
  }
  const categories = structurePlan?.categories || [];
  const groups = new Map();
  for (const item of proposals || []) {
    for (const operation of item.operations || []) {
      if (operation?.type !== 'moveClass') continue;
      const destinationId = operation.destinationId;
      if (!destinationId) continue;
      let group = groups.get(destinationId);
      if (!group) {
        const addition = additionsById.get(destinationId);
        const existing = classById.get(destinationId);
        const category = categories.find((entry) => entry.kind === 'existing_middle'
          ? entry.classId === destinationId
          : entry.tempId === destinationId || entry.label === (addition?.label || existing?.label));
        group = {
          destinationId,
          label: String(addition?.label || existing?.label || category?.label || '').slice(0, 160),
          criteria: String(addition?.description || category?.criteria || existing?.description || existing?.criteria || '').slice(0, 300),
          targetLabels: [],
          targetCount: 0,
          proposalIds: new Set()
        };
        groups.set(destinationId, group);
      }
      if (item.proposal?.id) group.proposalIds.add(item.proposal.id);
      group.targetCount += 1;
      const label = classById.get(operation.classId)?.label;
      if (label && group.targetLabels.length < maxExamples && !group.targetLabels.includes(label)) {
        group.targetLabels.push(String(label).slice(0, 160));
      }
    }
  }
  return [...groups.values()].map((group, index) => ({
    ...group,
    group: index + 1,
    proposalIds: [...group.proposalIds]
  }));
}

export function createReorganizationReasonBatches(groups, { maxGroups = 10, maxCharacters = 18000 } = {}) {
  const batches = [];
  let batch = [];
  let characters = 0;
  for (const group of groups || []) {
    const size = JSON.stringify(group).length;
    if (batch.length && (batch.length >= maxGroups || characters + size > maxCharacters)) {
      batches.push(batch);
      batch = [];
      characters = 0;
    }
    batch.push(group);
    characters += size;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export function parseReorganizationReasons(responseText, batch) {
  let value;
  try { value = JSON.parse(responseText); } catch { return new Map(); }
  if (!value || !Array.isArray(value.reasons)) return new Map();
  const allowed = new Set(batch.map((item) => item.group));
  const reasons = new Map();
  for (const item of value.reasons) {
    if (!item || !Number.isSafeInteger(item.group) || !allowed.has(item.group) || reasons.has(item.group)) continue;
    if (item.reason === null) {
      reasons.set(item.group, null);
      continue;
    }
    if (typeof item.reason !== 'string') continue;
    const reason = item.reason.trim();
    if (reason.length >= 12 && reason.length <= 120) reasons.set(item.group, reason);
  }
  return reasons;
}

export function applyReorganizationReasons(proposals, groups, reasonsByGroup) {
  const reasonsByProposalId = new Map();
  for (const group of groups || []) {
    const reason = reasonsByGroup.get(group.group) || REASON_FALLBACK;
    const renderedReason = `移動先「${group.label}」：${reason}`;
    for (const proposalId of group.proposalIds) {
      if (!reasonsByProposalId.has(proposalId)) reasonsByProposalId.set(proposalId, []);
      reasonsByProposalId.get(proposalId).push(renderedReason);
    }
  }
  return (proposals || []).map((item) => {
    const reasons = reasonsByProposalId.get(item.proposal?.id);
    if (!reasons?.length || !(item.operations || []).some((operation) => operation.type === 'moveClass')) return item;
    const reason = [...new Set(reasons)].join('\n\n');
    if (reason === item.proposal?.reason) return item;
    return { ...item, proposal: { ...item.proposal, reason } };
  });
}
