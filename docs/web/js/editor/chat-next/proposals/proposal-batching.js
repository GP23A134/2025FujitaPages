export const TARGET_BATCH_SIZE = 100;

export function splitTargetIds(targetIds, batchSize = TARGET_BATCH_SIZE) {
  if (!Array.isArray(targetIds) || !Number.isInteger(batchSize) || batchSize < 1) {
    throw new TypeError('対象IDと正の処理単位サイズが必要です。');
  }
  const batches = [];
  for (let offset = 0; offset < targetIds.length; offset += batchSize) {
    batches.push(targetIds.slice(offset, offset + batchSize));
  }
  return batches;
}

export async function mapBatchesConcurrent(batches, worker, concurrency = 3) {
  if (!Array.isArray(batches) || typeof worker !== 'function'
    || !Number.isInteger(concurrency) || concurrency < 1) {
    throw new TypeError('処理単位、処理関数、正の並列数が必要です。');
  }
  const results = new Array(batches.length);
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < batches.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(batches[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, () => runWorker()));
  return results;
}

export function groupValidatedMovesByParent(proposalItems, alternativeGroups, editor, maxOperations = 100) {
  const protectedIds = new Set((alternativeGroups || []).flatMap((group) => group.proposalIds || []));
  const passthrough = [];
  const byParent = new Map();

  for (const item of proposalItems || []) {
    const operations = item?.operations || [];
    const destinationIds = new Set(operations.filter((operation) => operation.type === 'moveClass').map((operation) => operation.destinationId));
    const canGroup = operations.length > 0
      && operations.every((operation) => operation.type === 'moveClass')
      && destinationIds.size === 1
      && !item.structureDependencyId
      && !protectedIds.has(item.proposal?.id)
      && !item.proposal?.questions?.length;
    if (!canGroup) {
      passthrough.push(item);
      continue;
    }
    const destinationId = destinationIds.values().next().value;
    if (!byParent.has(destinationId)) byParent.set(destinationId, []);
    byParent.get(destinationId).push(item);
  }

  const grouped = [];
  const usedIds = new Set(passthrough.map((item) => item.proposal?.id).filter(Boolean));
  for (const [destinationId, items] of byParent) {
    const operations = items.flatMap((item) => item.operations);
    const base = items[0];
    const destination = editor.getState().classes.find((item) => item.id === destinationId);
    const label = destination?.label || destinationId;
    for (let offset = 0; offset < operations.length; offset += maxOperations) {
      const part = operations.slice(offset, offset + maxOperations);
      const editableIds = [...new Set(part.map((operation) => operation.classId))];
      const availableIds = [...new Set([destinationId, ...editableIds, ...items.flatMap((item) => item.availableIds || [])])];
      const partNumber = Math.floor(offset / maxOperations) + 1;
      const baseId = `${base.proposal.id}__parent_${partNumber}`;
      let id = baseId;
      let collision = 1;
      while (usedIds.has(id)) id = `${baseId}_${++collision}`;
      usedIds.add(id);
      const proposal = {
        ...base.proposal,
        id,
        title: items.length > 1 || operations.length >= 5 ? `移動案（${label}）${operations.length > maxOperations ? ` ${partNumber}` : ''}` : base.proposal.title,
        summary: `移動先「${label}」への変更 ${part.length}件`,
        operations: part
      };
      editor.applyOperations(part, base.baseFingerprint, editableIds, availableIds, base.operationPolicy);
      const { candidate: _candidate, ...proposalBase } = base;
      grouped.push({ ...proposalBase, proposal, operations: part, editableIds, availableIds });
    }
  }
  return [...passthrough, ...grouped];
}
