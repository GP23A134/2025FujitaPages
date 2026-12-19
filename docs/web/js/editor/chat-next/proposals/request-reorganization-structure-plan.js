import { selectReorganizationStructureInput } from './reorganization-structure-input.js?v=20261220-unclassified-parent-v7';
import { REORGANIZATION_STRUCTURE_CONSOLIDATION_PROMPT } from '../prompts/reorganization/structure-design-prompt.js?v=20261221-instance-top-class-terms-v2';

function createRequestMetrics() {
  return { apiCalls: 0, retries: 0, requestBytes: 0, largestRequestBytes: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, usageReportedCalls: 0 };
}

function requestCallbacks(metrics) {
  return {
    onRequest: ({ requestBytes, attempt }) => {
      metrics.apiCalls += 1;
      if (attempt > 0) metrics.retries += 1;
      metrics.requestBytes += requestBytes;
      metrics.largestRequestBytes = Math.max(metrics.largestRequestBytes, requestBytes);
    },
    onRequestUsage: ({ usage }) => {
      if (Number.isSafeInteger(usage?.total_tokens)
        || Number.isSafeInteger(usage?.input_tokens) || Number.isSafeInteger(usage?.output_tokens)) metrics.usageReportedCalls += 1;
      metrics.inputTokens += Number.isSafeInteger(usage?.input_tokens) ? usage.input_tokens : 0;
      metrics.outputTokens += Number.isSafeInteger(usage?.output_tokens) ? usage.output_tokens : 0;
      metrics.totalTokens += Number.isSafeInteger(usage?.total_tokens)
        ? usage.total_tokens
        : (Number.isSafeInteger(usage?.input_tokens) ? usage.input_tokens : 0)
          + (Number.isSafeInteger(usage?.output_tokens) ? usage.output_tokens : 0);
    }
  };
}

function parseStructureResponse(response, requireText) {
  if (response?.status === 'incomplete') {
    const reason = response?.incomplete_details?.reason || 'unknown';
    throw Object.assign(new Error(`AIの構造案応答が未完了でした（${reason}）。`), {
      code: 'incomplete_structure_response', incompleteReason: reason
    });
  }
  let responsePlan;
  try {
    responsePlan = JSON.parse(requireText(response));
  } catch (parseError) {
    if (!(parseError instanceof SyntaxError)) throw parseError;
    throw Object.assign(new Error('AIの構造案応答がJSONとして不完全でした。'), {
      code: 'invalid_structure_response', incompleteReason: 'invalid_json', cause: parseError
    });
  }
  return Array.isArray(responsePlan?.categories) ? {
    ...responsePlan,
    categories: orderCategoriesParentFirst(
      responsePlan.categories.map((item) => item?.k === 'existing_middle' ? { ...item, i: null } : item)
    )
  } : responsePlan;
}

function orderCategoriesParentFirst(categories) {
  const byKey = new Map((categories || []).filter((item) => ['new_top', 'new_middle'].includes(item?.k)
    && typeof item.i === 'string' && item.i).map((item) => [item.i, item]));
  const result = [];
  const visited = new Set();
  const visiting = new Set();
  const visit = (item) => {
    if (visited.has(item)) return;
    if (visiting.has(item)) return;
    visiting.add(item);
    const parent = typeof item?.q === 'string' ? byKey.get(item.q) : null;
    if (parent) visit(parent);
    visiting.delete(item);
    visited.add(item);
    result.push(item);
  };
  (categories || []).forEach(visit);
  return result;
}

function categoryIdentity(item) {
  if (item?.k === 'existing_middle' && typeof item.c === 'string' && item.c) return `existing:${item.c}`;
  if (['new_top', 'new_middle'].includes(item?.k) && typeof item.i === 'string' && item.i) return `new:${item.i}`;
  return `fallback:${JSON.stringify([item?.k || '', item?.n || '', item?.p || null, item?.q || null, item?.r || ''])}`;
}

function collectAffectedCategoryIdentities(categories, invalidCategories) {
  const affected = new Set(invalidCategories.map(categoryIdentity));
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of categories || []) {
      if (affected.has(categoryIdentity(item))) continue;
      const parentIdentity = item?.q ? `new:${item.q}`
        : item?.p && (categories || []).some((candidate) => candidate?.k === 'existing_middle' && candidate.c === item.p)
          ? `existing:${item.p}` : null;
      if (parentIdentity && affected.has(parentIdentity)) {
        affected.add(categoryIdentity(item));
        changed = true;
      }
    }
  }
  return affected;
}

function collectRepairParentContext(categories, affectedIdentities) {
  const byNewKey = new Map((categories || []).filter((item) => ['new_top', 'new_middle'].includes(item?.k) && item.i)
    .map((item) => [item.i, item]));
  const byExistingId = new Map((categories || []).filter((item) => item?.k === 'existing_middle' && item.c)
    .map((item) => [item.c, item]));
  const context = new Map();
  const queue = (categories || []).filter((item) => affectedIdentities.has(categoryIdentity(item)));
  while (queue.length) {
    const item = queue.shift();
    const parent = item?.q ? byNewKey.get(item.q) : byExistingId.get(item?.p);
    if (!parent) continue;
    const identity = categoryIdentity(parent);
    if (affectedIdentities.has(identity) || context.has(identity)) continue;
    context.set(identity, parent);
    queue.push(parent);
  }
  return [...context.values()];
}

function mergeRepairedCategories(originalCategories, repairedCategories, affectedIdentities) {
  const replacements = new Map();
  for (const item of repairedCategories || []) {
    const identity = categoryIdentity(item);
    if (!replacements.has(identity)) replacements.set(identity, []);
    replacements.get(identity).push(item);
  }
  const originalAffected = (originalCategories || []).filter((item) => affectedIdentities.has(categoryIdentity(item)));
  let affectedIndex = 0;
  const canUsePositionalFallback = originalAffected.length === (repairedCategories || []).length;
  return orderCategoriesParentFirst((originalCategories || []).map((item) => {
    if (!affectedIdentities.has(categoryIdentity(item))) return item;
    const matching = replacements.get(categoryIdentity(item)) || [];
    const replacement = matching.shift()
      || (canUsePositionalFallback ? repairedCategories[affectedIndex] : null);
    affectedIndex += 1;
    return replacement || item;
  }));
}

async function requestSingleReorganizationStructurePlan({
  client,
  config,
  candidates,
  responseSchema,
  maxRequestBytes,
  signal,
  onProgress,
  requireText,
  normalizePlan = (plan) => plan,
  findInvalidDestinations
}) {
  const maxOutputTokens = Number.isSafeInteger(config.maxOutputTokens)
    ? Math.min(config.maxOutputTokens, 8000) : 8000;
  const measureRequestBytes = (input) => {
    const body = JSON.stringify({
      model: config.model, input,
      text: { format: { type: 'json_schema', name: 'reorganization_destination_plan', strict: true, schema: responseSchema } },
      max_output_tokens: maxOutputTokens
    });
    return new TextEncoder().encode(body).byteLength;
  };
  let selectedInput = selectReorganizationStructureInput(candidates, {
    maxBytes: maxRequestBytes, measureBytes: measureRequestBytes
  });
  const metrics = createRequestMetrics();
  if (!selectedInput) return { selectedInput: null, metrics,
    error: Object.assign(new Error('構造案入力がリクエストサイズ上限を超えています。'), { code: 'request_too_large' }), rawPlan: null };

  let rawPlan;
  let error = null;
  let structureRepairRetries = 0;
  let incompleteResponseRetries = 0;
  while (selectedInput) {
    if (selectedInput.profileIndex > 0) await onProgress?.({ type: 'structure_input_shrink' });
    try {
      const response = await client.request({
        apiKey: config.apiKey, model: config.model, input: selectedInput.input,
        diagnosticTaskLabel: window.appMode === 'instance' && payload.targetTypes?.includes('class')
          ? 'トップ・クラス構造案作成' : '中間クラス構造案作成',
        textFormat: { type: 'json_schema', name: 'reorganization_destination_plan', strict: true, schema: responseSchema },
        maxOutputTokens, maxRequestBytes, signal, ...requestCallbacks(metrics)
      });
      const responsePlan = parseStructureResponse(response, requireText);
      const parsedPlan = normalizePlan(responsePlan, { phase: 'initial' });
      const allowsDirectTopDestination = selectedInput.input.some((item) => item.role === 'system'
        && item.content.includes('new_topをインスタンスの直接の移動先'));
      if ((!Array.isArray(responsePlan?.categories) || responsePlan.categories.length === 0)
        && structureRepairRetries < 1) {
        structureRepairRetries += 1;
        selectedInput = {
          ...selectedInput,
          input: [
            ...selectedInput.input,
            { role: 'user', content: `前回の応答ではcategoriesが空でした。categoriesを空配列で返してはいけません。対象全体を分類できる構造案を返してください。修正依頼では最新の依頼に基づいて新設クラス案を作り直し、previousStructure内のnew_top/new_middleをそのまま引き継がないでください。${allowsDirectTopDestination
              ? '未分類インスタンスには新設トップnew_topを直接の分類先として提案できます。クラスを必須にしません。new_middleはクラスであり、第4の階層としての中間クラスは作りません。'
              : '未分類ルートの場合にだけ新設上位クラスnew_topを作り、その下に中間クラスを配置してください。'}revisionScopeがpartialの場合、selectedStructureNodesにない既存クラスは親子関係と分類基準を変えず省略しないでください。修正対象を特定できない場合も新設案を新しく作り、カテゴリを省略しないでください。` }
          ]
        };
        continue;
      }
      const invalidDestinations = findInvalidDestinations(parsedPlan);
      if (invalidDestinations.length) {
        let repairPlan = parsedPlan;
        let remainingInvalidDestinations = invalidDestinations;
        while (remainingInvalidDestinations.length && structureRepairRetries < 1) {
          structureRepairRetries += 1;
          const affectedIdentities = collectAffectedCategoryIdentities(
            repairPlan.categories, remainingInvalidDestinations
          );
          const affectedCategories = repairPlan.categories.filter((item) => affectedIdentities.has(categoryIdentity(item)));
          const parentContext = collectRepairParentContext(repairPlan.categories, affectedIdentities);
          const invalidDetails = remainingInvalidDestinations.map((item) =>
            `「${String(item.n || '名称未指定').slice(0, 80)}」: ${(item.invalidReasons || ['分類先の指定が許可範囲外']).join('、')}`);
          const allowsDirectTopDestination = selectedInput.input.some((entry) => entry.role === 'system'
            && entry.content.includes('new_topをインスタンスの直接の移動先'));
          const repairInstruction = `分類先IDと親子関係の指定に不備があります（${invalidDetails.join('；')}）。existing_middleを使う場合はeligibleDestinationsのselected=true候補のIDをcへ指定し、i=nullにしてください。new_middleとnew_topを使う場合はc=nullと一意なiを指定してください。${allowsDirectTopDestination
            ? 'インスタンス編集モードではnew_topはトップ、new_middleはクラスです。未分類ルートではnew_topをインスタンスの直接の分類先にできます。中間クラスという別階層は作らず、クラスの親はトップ、クラスの子はインスタンスだけにしてください。'
            : '未分類ルートを分類先の親にせず、必要な場合はnew_topを作り、その下にnew_middleを置いてください。'}親は許可された既存親IDをpに、新設親を使う場合はそのiをqに指定してください。固定ルートはcategoriesに含めず、参照範囲のクラスを構造案に含めないでください。pとqを同時に指定してはいけません。`;
          const repairSystemMessages = selectedInput.input.filter((item) => item.role === 'system').slice(0, 1);
          let sourcePayload = {};
          try {
            const userMessage = [...selectedInput.input].reverse().find((item) => item.role === 'user');
            sourcePayload = JSON.parse(userMessage?.content || '{}');
          } catch { sourcePayload = {}; }
          const repairInput = [
            ...repairSystemMessages,
            { role: 'system', content: `修正対象のcategoriesだけを元の順序で返してください。repairCategoriesにない分類先は返さず、アプリ側で元の有効な案を保持します。parentContextは読み取り専用です。iとcは原則維持し、iの形式自体が不正な場合に限り新しい一意なiへ変更して、repairCategories内の子のqも合わせてください。${repairInstruction}` },
            { role: 'user', content: JSON.stringify({
              objective: sourcePayload.objective || '',
              latestInstruction: sourcePayload.latestInstruction || '',
              conversationMemo: sourcePayload.conversationMemo || null,
              fixedRoots: sourcePayload.fixedRoots || [],
              eligibleParents: (sourcePayload.existingStructureContext?.eligibleParents || [])
                .map(({ id, label, type }) => ({ id, label, type })),
              eligibleDestinations: (sourcePayload.existingStructureContext?.eligibleDestinations || [])
                .map(({ id, label, type, parentId, parentLabel, selected }) => ({ id, label, type, parentId, parentLabel, selected })),
              parentContext,
              repairCategories: affectedCategories.map((item) => {
                const { invalidReasons, ...category } = item;
                return category;
              }),
              invalidDetails
            }) }
          ];
          const repairResponse = await client.request({
            apiKey: config.apiKey, model: config.model, input: repairInput,
            diagnosticTaskLabel: window.appMode === 'instance' && payload.targetTypes?.includes('class')
              ? 'トップ・クラス構造案作成' : '中間クラス構造案作成',
            textFormat: { type: 'json_schema', name: 'reorganization_destination_plan', strict: true, schema: responseSchema },
            maxOutputTokens, maxRequestBytes, signal, ...requestCallbacks(metrics)
          });
          const repairedSubset = normalizePlan(parseStructureResponse(repairResponse, requireText), { phase: 'repair' });
          repairPlan = {
            ...repairPlan,
            categories: mergeRepairedCategories(repairPlan.categories, repairedSubset.categories, affectedIdentities)
          };
          const repairedInvalidDestinations = findInvalidDestinations(repairPlan);
          remainingInvalidDestinations = !Array.isArray(repairPlan?.categories) || repairPlan.categories.length === 0
            ? remainingInvalidDestinations : repairedInvalidDestinations;
        }
        if (remainingInvalidDestinations.length === 0) {
          rawPlan = repairPlan;
          error = null;
          break;
        }
        const unresolvedDetails = remainingInvalidDestinations.slice(0, 10).map((item) => {
          const label = String(item.n || '名称未指定').slice(0, 80);
          const reasons = (item.invalidReasons || []).join('、');
          return reasons ? `${label}（${reasons}）` : label;
        });
        if (remainingInvalidDestinations.length > unresolvedDetails.length) {
          unresolvedDetails.push(`ほか${remainingInvalidDestinations.length - unresolvedDetails.length}件`);
        }
        const message = `構造案を1回修正依頼しましたが、分類先IDまたは親子関係の不備を解消できませんでした。対象: ${unresolvedDetails.join('、')}`;
        error = Object.assign(new Error(message), {
          code: 'structure_plan_invalid_destination'
        });
        break;
      }
      rawPlan = parsedPlan;
      error = null;
      break;
    } catch (requestError) {
      error = requestError;
      if (['incomplete_structure_response', 'invalid_structure_response'].includes(requestError?.code)
        && incompleteResponseRetries < 1) {
        incompleteResponseRetries += 1;
        const selectedContent = JSON.stringify(selectedInput.input);
        const smallerInput = selectReorganizationStructureInput(candidates.filter((item) =>
          item.profileIndex > selectedInput.profileIndex && JSON.stringify(item.input) !== selectedContent), {
          maxBytes: maxRequestBytes, measureBytes: measureRequestBytes
        });
        if (smallerInput) {
          selectedInput = smallerInput;
          continue;
        }
        error = Object.assign(new Error(`AIの構造案応答が完了しませんでした（${requestError.incompleteReason || requestError.message || '原因不明'}）。`), {
          code: requestError.code || 'incomplete_structure_response',
          incompleteReason: requestError.incompleteReason || requestError.message || 'unknown'
        });
      }
      if (signal?.aborted || requestError?.name === 'AbortError' || requestError?.code !== 'request_too_large') break;
      const selectedContent = JSON.stringify(selectedInput.input);
      selectedInput = selectReorganizationStructureInput(candidates.filter((item) => item.profileIndex > selectedInput.profileIndex
        && JSON.stringify(item.input) !== selectedContent), {
        maxBytes: maxRequestBytes, measureBytes: measureRequestBytes
      });
      if (!selectedInput) break;
    }
  }
  return { selectedInput, metrics, error, rawPlan };
}

function mergeMetrics(target, source) {
  for (const key of Object.keys(target)) target[key] += Number(source?.[key]) || 0;
  target.largestRequestBytes = Math.max(target.largestRequestBytes, Number(source?.largestRequestBytes) || 0);
  return target;
}

function shortKey(prefix, value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return `${prefix}${(hash >>> 0).toString(36)}`;
}

function partitionId(partition, index) {
  const value = `${partition.groupKey}:${index}:${partition.input.find((item) => item.role === 'user')?.content || ''}`;
  return shortKey(`${partition.groupKey}-`, value);
}

function countStructureTargets(payload) {
  return (payload?.selectedTargets?.targetGroups || []).reduce((groupTotal, group) => groupTotal
    + (group.clusters || []).reduce((clusterTotal, cluster) => clusterTotal + (cluster.members || []).length, 0), 0);
}

function splitStructurePayload(payload, systemPrompt, measureInput, maxBytes, maxTargetsPerPartition = Number.POSITIVE_INFINITY) {
  const fixedRoots = new Map((payload.fixedRoots || []).map((root) => [root.key, root]));
  const makeInput = (group, clusters) => {
    const selectedTargets = {
      editableCount: clusters.reduce((sum, cluster) => sum + cluster.members.length, 0),
      targetGroups: [{ ...group, targetCount: clusters.reduce((sum, cluster) => sum + cluster.members.length, 0), clusters }],
      omittedGroupCount: 0
    };
    const partPayload = {
      ...payload,
      fixedRoots: fixedRoots.has(group.key) ? [fixedRoots.get(group.key)] : [],
      selectedTargets
    };
    return [{ role: 'system', content: systemPrompt },
      { role: 'user', content: JSON.stringify(partPayload) }];
  };
  const chunks = [];
  for (const group of payload.selectedTargets?.targetGroups || []) {
    let current = [];
    let currentTargetCount = 0;
    const flush = () => {
      if (current.length) chunks.push({ group, clusters: current });
      current = [];
      currentTargetCount = 0;
    };
    const pendingClusters = [...(group.clusters || [])];
    while (pendingClusters.length) {
      const cluster = pendingClusters.shift();
      const members = cluster.members || [];
      const targetCount = members.length;
      const singleClusterFits = measureInput(makeInput(group, [cluster])) <= maxBytes;
      if ((!singleClusterFits || targetCount > maxTargetsPerPartition) && members.length > 1) {
        const midpoint = Math.ceil(members.length / 2);
        pendingClusters.unshift(
          { ...cluster, targetCount: members.length - midpoint, members: members.slice(midpoint) },
          { ...cluster, targetCount: midpoint, members: members.slice(0, midpoint) }
        );
        continue;
      }
      if (!singleClusterFits || targetCount > maxTargetsPerPartition) return null;
      const candidate = [...current, cluster];
      if (current.length && (currentTargetCount + targetCount > maxTargetsPerPartition
        || measureInput(makeInput(group, candidate)) > maxBytes)) flush();
      current.push(cluster);
      currentTargetCount += targetCount;
    }
    flush();
  }
  return chunks.map(({ group, clusters }) => ({
    groupKey: group.key, profileIndex: 0,
    input: makeInput(group, clusters)
  }));
}

export async function requestReorganizationStructurePlan(options) {
  const full = await requestSingleReorganizationStructurePlan(options);
  const partitionableErrors = new Set(['request_too_large', 'incomplete_structure_response', 'invalid_structure_response']);
  if (!full.error || !partitionableErrors.has(full.error.code) || !options.candidates?.length) return full;
  const metrics = mergeMetrics(createRequestMetrics(), full.metrics);
  const { client, config, responseSchema, maxRequestBytes, signal, onProgress, requireText } = options;
  const maxOutputTokens = Number.isSafeInteger(config.maxOutputTokens) ? Math.min(config.maxOutputTokens, 8000) : 8000;
  const measureInput = (input) => new TextEncoder().encode(JSON.stringify({
    model: config.model, input,
    text: { format: { type: 'json_schema', name: 'reorganization_destination_plan', strict: true, schema: responseSchema } },
    max_output_tokens: maxOutputTokens
  })).byteLength;
  let payload;
  try { payload = JSON.parse(options.candidates[0].input.find((item) => item.role === 'user')?.content || '{}'); }
  catch { return full; }
  const baseCandidate = options.candidates[0];
  const baseSystemPrompt = baseCandidate.input.find((item) => item.role === 'system')?.content || '';
  const partitions = splitStructurePayload(payload, baseSystemPrompt, measureInput, maxRequestBytes);
  if (!partitions?.length) return { selectedInput: null, metrics, error: Object.assign(new Error('対象を保持したまま構造案入力を分割できませんでした。'), { code: 'request_too_large' }), rawPlan: null };
  if (partitions.length > 256) return { selectedInput: partitions[0], metrics,
    error: Object.assign(new Error(`構造案の自動分割上限を超えました（${partitions.length}分割）。対象範囲を小さくして再依頼してください。`), { code: 'structure_partition_limit' }), rawPlan: null };
  const partialPlans = [];
  const checkpoint = options.structurePartitioningCheckpoint?.version === 'structure-partitioning-v2'
    && options.structurePartitioningCheckpoint.scopeSignature === options.structurePartitioningScopeSignature
    ? options.structurePartitioningCheckpoint : { version: 'structure-partitioning-v2', scopeSignature: options.structurePartitioningScopeSignature || '', partitions: [] };
  const savedParts = new Map((checkpoint.partitions || []).map((part) => [part.id, part.categories]));
  const completedParts = new Map(savedParts);
  const pendingPartitions = partitions.map((candidate, index) => ({ candidate, depth: 0, index }));
  let nextPartitionIndex = partitions.length;
  let completedTargetCount = 0;
  const expectedTargetCount = countStructureTargets(payload);
  while (pendingPartitions.length) {
    if (signal?.aborted) return { selectedInput: pendingPartitions[0].candidate, metrics, error: Object.assign(new Error('構造案作成を中断しました。'), { name: 'AbortError' }), rawPlan: null };
    const { candidate, depth, index } = pendingPartitions.shift();
    const id = partitionId(candidate, index);
    let categories = savedParts.get(id);
    if (!Array.isArray(categories) || !categories.length) {
      await onProgress?.({ type: 'structure_input_partition', index: index + 1, total: Math.max(partitions.length, index + pendingPartitions.length + 1) });
      const result = await requestSingleReorganizationStructurePlan({ ...options, candidates: [candidate], normalizePlan: (plan) => plan, findInvalidDestinations: () => [] });
      mergeMetrics(metrics, result.metrics);
      if (result.error || !result.rawPlan?.categories?.length) {
        const failure = result.error || Object.assign(new Error('分割した構造案からカテゴリを取得できませんでした。'), { code: 'invalid_structure_response' });
        if (partitionableErrors.has(failure.code)) {
          let partPayload = {};
          try {
            const userMessage = candidate.input.find((item) => item.role === 'user');
            partPayload = JSON.parse(userMessage?.content || '{}');
          } catch { partPayload = {}; }
          const targetCount = countStructureTargets(partPayload);
          const nextTargetLimit = Math.floor(targetCount / 2);
          const smallerParts = depth < 12 && nextTargetLimit >= 1
            ? splitStructurePayload(partPayload, candidate.input.find((item) => item.role === 'system')?.content || baseSystemPrompt,
              measureInput, maxRequestBytes, nextTargetLimit)
            : null;
          if (smallerParts?.length > 1 && pendingPartitions.length + smallerParts.length + partialPlans.length <= 256) {
            const children = smallerParts.map((part) => ({ candidate: part, depth: depth + 1, index: nextPartitionIndex++ }));
            pendingPartitions.unshift(...children);
            continue;
          }
          const incompleteReason = failure.incompleteReason || failure.message || failure.code;
          const message = depth >= 12 || pendingPartitions.length + partialPlans.length >= 256
            ? `構造案の自動分割上限に達しました。対象${targetCount}件の一部で応答が完了しませんでした（${incompleteReason}）。`
            : `構造案を最小単位まで分割しても応答を完成できませんでした。対象${targetCount}件で停止しました（${incompleteReason}）。`;
          return { selectedInput: result.selectedInput || candidate, metrics,
            error: Object.assign(new Error(message), { code: failure.code, incompleteReason }), rawPlan: null };
        }
        return { selectedInput: result.selectedInput, metrics, error: failure, rawPlan: null };
      }
      categories = result.rawPlan.categories.map((item) => ({ ...item }));
      completedParts.set(id, categories);
      await options.onPartitionCheckpoint?.({
        version: 'structure-partitioning-v2', scopeSignature: options.structurePartitioningScopeSignature || '',
        partitions: [...completedParts].map(([partId, partCategories]) => ({ id: partId, categories: partCategories }))
      });
    }
    completedTargetCount += countStructureTargets(JSON.parse(candidate.input.find((item) => item.role === 'user')?.content || '{}'));
    partialPlans.push({ groupKey: candidate.groupKey, categories: categories.map((item) => ({ ...item })) });
  }
  if (completedTargetCount !== expectedTargetCount) {
    return { selectedInput: partitions[0], metrics,
      error: Object.assign(new Error(`構造案の自動分割で対象範囲を完全に処理できませんでした（${completedTargetCount}/${expectedTargetCount}件）。`), { code: 'structure_partition_coverage_failed' }), rawPlan: null };
  }
  const rootGroups = payload.selectedTargets?.targetGroups || [];
  let categories = [];
  for (const [groupIndex, group] of rootGroups.entries()) {
    let pending = partialPlans.filter((part) => part.groupKey === group.key).map((part, partIndex) => {
      const keyMap = new Map(part.categories.filter((item) => ['new_top', 'new_middle'].includes(item?.k) && item.i)
        .map((item) => [item.i, shortKey(`G${groupIndex}_P${partIndex}_`, `${groupIndex}:${partIndex}:${item.i}`)]));
      return part.categories.map((item) => ({ ...item,
        ...(['new_top', 'new_middle'].includes(item?.k) ? { i: keyMap.get(item.i) || item.i, q: keyMap.get(item.q) || item.q } : {})
      }));
    });
    let round = 0;
    while (pending.length > 1) {
      round += 1;
      const next = [];
      for (let start = 0; start < pending.length; start += 2) {
        await onProgress?.({ type: 'structure_input_consolidation' });
        const batch = pending.slice(start, start + 2).flat();
        const fixedRoot = (payload.fixedRoots || []).filter((root) => root.key === group.key);
        const directTopInstanceDestinations = payload.targetTypes?.includes('class')
          && baseSystemPrompt.includes('new_topをインスタンスの直接の移動先');
        const consolidationPrompt = directTopInstanceDestinations
            ? `${REORGANIZATION_STRUCTURE_CONSOLIDATION_PROMPT.replace(
            'そのルートを分類先の親にせず、対応するgroup.keyをpにした親なしnew_topを作り、new_middleをそのnew_topの下に置きます。',
            'そのルートを分類先の親にせず、対応するgroup.keyをpにした親なしnew_topを作ります。インスタンス編集モードではnew_topを直接の移動先にできます。')
            .replaceAll('上位クラス', 'トップ').replaceAll('中間クラス', 'クラス')}\nインスタンス編集モードの階層はトップ→クラス→インスタンスの3種類だけです。new_topはトップ、new_middleとexisting_middleはクラスを表す内部名です。第4の階層として中間クラスを追加せず、クラスの親はトップ、クラスの子はインスタンスだけにしてください。元データのインスタンスラベルが英語でも、新設するトップ名・クラス名は意味を読み取り自然な日本語にしてください。既存のトップ・クラスを再利用する場合は名前を変更しないでください。`
          : REORGANIZATION_STRUCTURE_CONSOLIDATION_PROMPT;
        const consolidationInput = [
          { role: 'system', content: consolidationPrompt },
          { role: 'user', content: JSON.stringify({ objective: payload.objective, latestInstruction: payload.latestInstruction,
            conversationMemo: payload.conversationMemo || null, fixedRoots: fixedRoot,
            selectedTargets: { targetGroups: [{ ...group, clusters: [] }] }, candidateCategories: batch }) }
        ];
        if (measureInput(consolidationInput) > maxRequestBytes) {
          next.push(batch);
          continue;
        }
        const result = await requestSingleReorganizationStructurePlan({ ...options, candidates: [{ profileIndex: 0, input: consolidationInput }], normalizePlan: (plan) => plan, findInvalidDestinations: () => [] });
        mergeMetrics(metrics, result.metrics);
        if (result.error) {
          if (partitionableErrors.has(result.error.code)) {
            next.push(batch);
            continue;
          }
          return { selectedInput: result.selectedInput, metrics, error: result.error, rawPlan: null };
        }
        if (!result.rawPlan?.categories?.length) {
          next.push(batch);
          continue;
        }
        next.push(result.rawPlan.categories);
      }
      pending = next;
      if (round > 12) return { selectedInput: partitions[0], metrics, error: Object.assign(new Error('分割した構造案を統合できませんでした。'), { code: 'structure_consolidation_failed' }), rawPlan: null };
    }
    categories.push(...(pending[0] || []));
  }
  const globallyUniqueKeys = new Map();
  categories.forEach((item, index) => {
    if (['new_top', 'new_middle'].includes(item?.k) && item.i) globallyUniqueKeys.set(item.i, shortKey(`G${index}_`, `${index}:${item.i}`));
  });
  categories = categories.map((item) => ['new_top', 'new_middle'].includes(item?.k) ? ({
    ...item, i: globallyUniqueKeys.get(item.i) || item.i, q: globallyUniqueKeys.get(item.q) || item.q
  }) : item);
  const rawPlan = options.normalizePlan({ categories }, { phase: 'initial' });
  const invalid = options.findInvalidDestinations?.(rawPlan) || [];
  if (invalid.length) {
    const invalidDetails = invalid.slice(0, 20).map((item) => {
      const label = String(item?.n || '名称未指定').slice(0, 80);
      const reasons = (item?.invalidReasons || []).map((reason) => String(reason).slice(0, 120));
      return reasons.length ? `${label}（${reasons.join('、')}）` : label;
    });
    if (invalid.length > invalidDetails.length) invalidDetails.push(`ほか${invalid.length - invalidDetails.length}件`);
    return { selectedInput: partitions[0], metrics,
      error: Object.assign(new Error(`統合後の構造案に無効な分類先が${invalid.length}件あります: ${invalidDetails.join('、')}`), {
        code: 'structure_plan_invalid_destination', invalidDestinations: invalid
      }), rawPlan: null };
  }
  await options.onPartitionCheckpoint?.(null);
  return { selectedInput: partitions[0], metrics, error: null, rawPlan };
}
