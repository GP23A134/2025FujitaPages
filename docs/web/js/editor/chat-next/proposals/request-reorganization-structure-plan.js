import { selectReorganizationStructureInput } from './reorganization-structure-input.js?v=20261210-structure-context-choice-v1';
import { REORGANIZATION_STRUCTURE_CONSOLIDATION_PROMPT } from '../prompts/reorganization/structure-design-prompt.js?v=20261215-reorg-structure-prompt-v4';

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
      code: 'incomplete_structure_response'
    });
  }
  let responsePlan;
  try {
    responsePlan = JSON.parse(requireText(response));
  } catch (parseError) {
    if (!(parseError instanceof SyntaxError)) throw parseError;
    throw Object.assign(new Error('AIの構造案応答がJSONとして不完全でした。'), {
      code: 'invalid_structure_response', cause: parseError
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
  const byKey = new Map((categories || []).filter((item) => item?.k === 'new_middle'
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
  if (item?.k === 'new_middle' && typeof item.i === 'string' && item.i) return `new:${item.i}`;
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
  const byNewKey = new Map((categories || []).filter((item) => item?.k === 'new_middle' && item.i)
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

function describeSelectedClassAmbiguities(items) {
  return [...new Map(items.map((item) => {
    const candidates = (item.selectionAmbiguity || []).map((candidate) => {
      const parent = candidate.parentLabel ? `親: ${candidate.parentLabel}` : '親を特定できません';
      const id = String(candidate.id || '').split('/').filter(Boolean).at(-1) || 'ID不明';
      return `${parent}（${id.slice(-32)}）`;
    });
    const label = String(item.n || '名称未指定').slice(0, 80);
    return [label, `${label}［${candidates.join('、')}］`];
  }))].map(([, description]) => description).join('、');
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
  if (!selectedInput) return { selectedInput: null, metrics, error: null, rawPlan: null };

  let rawPlan;
  let error = null;
  let structureRepairRetries = 0;
  let incompleteResponseRetries = 0;
  while (selectedInput) {
    if (selectedInput.profileIndex > 0) await onProgress?.({ type: 'structure_input_shrink' });
    try {
      const response = await client.request({
        apiKey: config.apiKey, model: config.model, input: selectedInput.input,
        diagnosticTaskLabel: '中間クラス構造案作成',
        textFormat: { type: 'json_schema', name: 'reorganization_destination_plan', strict: true, schema: responseSchema },
        maxOutputTokens, maxRequestBytes, signal, ...requestCallbacks(metrics)
      });
      const responsePlan = parseStructureResponse(response, requireText);
      const parsedPlan = normalizePlan(responsePlan, { phase: 'initial' });
      if ((!Array.isArray(responsePlan?.categories) || responsePlan.categories.length === 0)
        && structureRepairRetries < 1) {
        structureRepairRetries += 1;
        selectedInput = {
          ...selectedInput,
          input: [
            ...selectedInput.input,
            { role: 'user', content: '前回の応答ではcategoriesが空でした。commentに構造案の分類方針を短く説明し、categoriesを空配列で返してはいけません。対象全体を分類できる構造案を親から子の順に返してください。修正依頼では最新の依頼に基づいて新設クラス案を作り直し、previousStructure内のnew_middleをそのまま引き継がないでください。revisionScopeがpartialの場合、selectedStructureNodesにない既存クラスは親子関係と分類基準を変えず省略しないでください。修正対象を特定できない場合も新設案を新しく作り、カテゴリを省略しないでください。' }
          ]
        };
        continue;
      }
      const invalidDestinations = findInvalidDestinations(parsedPlan);
      if (invalidDestinations.length) {
        let repairPlan = parsedPlan;
        let remainingInvalidDestinations = invalidDestinations;
        const ambiguousSelectedMatches = remainingInvalidDestinations.filter((item) =>
          Array.isArray(item.selectionAmbiguity) && item.selectionAmbiguity.length > 1);
        if (ambiguousSelectedMatches.length) {
          error = Object.assign(new Error(
            `直接選択された同名クラスが複数あり、自動で再利用先を決められません。候補: ${describeSelectedClassAmbiguities(ambiguousSelectedMatches)}`
          ), { code: 'ambiguous_selected_structure_class' });
          break;
        }
        while (remainingInvalidDestinations.length && structureRepairRetries < 1) {
          structureRepairRetries += 1;
          const affectedIdentities = collectAffectedCategoryIdentities(
            repairPlan.categories, remainingInvalidDestinations
          );
          const affectedCategories = repairPlan.categories.filter((item) => affectedIdentities.has(categoryIdentity(item)));
          const parentContext = collectRepairParentContext(repairPlan.categories, affectedIdentities);
          const conflicts = remainingInvalidDestinations.filter((item) => item.k === 'new_middle'
            && Array.isArray(item.conflictingExisting) && item.conflictingExisting.length > 0);
          const invalidDetails = remainingInvalidDestinations.map((item) =>
            `「${String(item.n || '名称未指定').slice(0, 80)}」: ${(item.invalidReasons || ['分類先の指定が許可範囲外']).join('、')}`);
          const conflictDetails = conflicts.map((item) => {
            const existing = (item.conflictingExisting || []).map((match) =>
              `「${String(match.label || '名称未指定').slice(0, 80)}」（${match.type === 'top' ? '上位クラス' : '中間クラス'}${match.parentLabel ? `・親: ${String(match.parentLabel).slice(0, 80)}` : ''}）`);
            return `新設案「${String(item.n || '名称未指定').slice(0, 80)}」（予定親: ${String(item.plannedParentLabel || '未特定').slice(0, 80)}）は、再利用対象外の${existing.join('、') || '既存クラス'}と同名です`;
          });
          const repairInstruction = conflicts.length
            ? `新設中間クラスのラベルが、再利用対象外の既存上位クラスまたは固定ルートと衝突しています。衝突内容: ${conflictDetails.join('。')}。固定ルートと既存クラスは変更せず、分類基準と親子関係を保ってください。再編範囲内で整理削除される中間クラスとの同名は許可されます。分類先の指定不備（${invalidDetails.join('；')}）も直してください。`
            : `分類先の指定に不備があります（${invalidDetails.join('；')}）。new_middleの最上位カテゴリではpにtargetGroupsのgroup.keyを指定し、子カテゴリではqに先行するnew_middleのiを指定してください。各分類先の名称と分類基準は指定した親の概念に適合させ、最上位分類先は対応する固定ルートに含まれる概念、下位分類先は親に含まれるより具体的な概念にしてください。固定ルート自体をcategoriesに含めないでください。分類先はnew_middleとして出力し、既存クラスIDは指定しないでください。アプリが直接選択IDとラベルで既存クラスを対応づけます。再編範囲内で整理削除される中間クラスとの同名は許可されます。参照設定で追加される参照クラスを構造案の親候補に使わないでください。pとqを同時に指定してはいけません。`;
          const repairSystemMessages = selectedInput.input.filter((item) => item.role === 'system').slice(0, 1);
          let sourcePayload = {};
          try {
            const userMessage = [...selectedInput.input].reverse().find((item) => item.role === 'user');
            sourcePayload = JSON.parse(userMessage?.content || '{}');
          } catch { sourcePayload = {}; }
          const repairInput = [
            ...repairSystemMessages,
            { role: 'system', content: `commentには修正後の分類方針を短く説明し、修正対象のcategoriesだけを元の順序で返してください。repairCategoriesにない分類先は返さず、アプリ側で元の有効な案を保持します。parentContextは読み取り専用です。iとcは原則維持し、iの形式自体が不正な場合に限り新しい一意なiへ変更して、repairCategories内の子のqも合わせてください。${repairInstruction}` },
            { role: 'user', content: JSON.stringify({
              objective: sourcePayload.objective || '',
              latestInstruction: sourcePayload.latestInstruction || '',
              conversationMemo: sourcePayload.conversationMemo || null,
              fixedRoots: sourcePayload.fixedRoots || [],
              eligibleParents: (sourcePayload.existingStructureContext?.eligibleParents || [])
                .map(({ id, label, type }) => ({ id, label, type })),
              parentContext,
              repairCategories: affectedCategories.map((item) => {
                const {
                  invalidReasons, conflictingExisting, plannedParentLabel,
                  selectionAmbiguity, selectionResolvedByApp, ...category
                } = item;
                return category;
              }),
              invalidDetails
            }) }
          ];
          const repairResponse = await client.request({
            apiKey: config.apiKey, model: config.model, input: repairInput,
            diagnosticTaskLabel: '中間クラス構造案作成',
            textFormat: { type: 'json_schema', name: 'reorganization_destination_plan', strict: true, schema: responseSchema },
            maxOutputTokens, maxRequestBytes, signal, ...requestCallbacks(metrics)
          });
          const repairedSubset = normalizePlan(parseStructureResponse(repairResponse, requireText), { phase: 'repair' });
          repairPlan = {
            ...repairPlan,
            comment: repairedSubset.comment || repairPlan.comment || '',
            categories: mergeRepairedCategories(repairPlan.categories, repairedSubset.categories, affectedIdentities)
          };
          const repairedInvalidDestinations = findInvalidDestinations(repairPlan);
          const repairedAmbiguities = repairedInvalidDestinations.filter((item) =>
            Array.isArray(item.selectionAmbiguity) && item.selectionAmbiguity.length > 1);
          if (repairedAmbiguities.length) {
            error = Object.assign(new Error(
              `直接選択された同名クラスが複数あり、自動で再利用先を決められません。候補: ${describeSelectedClassAmbiguities(repairedAmbiguities)}`
            ), { code: 'ambiguous_selected_structure_class' });
            throw error;
          }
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
        const unresolvedLabelConflict = remainingInvalidDestinations.some((item) =>
          item.k === 'new_middle' && item.conflictingExisting?.length);
        const message = unresolvedLabelConflict
          ? `再利用対象外の既存クラスとのラベル衝突を1回修正依頼しましたが解消できませんでした。対象: ${unresolvedDetails.join('、')}`
          : `構造案を1回修正依頼しましたが、不正な分類先指定を解消できませんでした。対象: ${unresolvedDetails.join('、')}`;
        error = Object.assign(new Error(message), {
          code: 'structure_plan_label_conflict'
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
        error = Object.assign(new Error('AIの構造案応答が途中で終わりました。対象範囲を分けて再依頼してください。'), {
          code: 'incomplete_structure_response'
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

function splitStructurePayload(payload, systemPrompt, measureInput, maxBytes) {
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
    const flush = () => { if (current.length) chunks.push({ group, clusters: current }); current = []; };
    for (const cluster of group.clusters || []) {
      const candidate = [...current, cluster];
      if (measureInput(makeInput(group, candidate)) <= maxBytes) { current = candidate; continue; }
      flush();
      if (measureInput(makeInput(group, [cluster])) <= maxBytes) { current = [cluster]; continue; }
      let memberChunk = [];
      for (const member of cluster.members || []) {
        const memberCluster = { ...cluster, targetCount: memberChunk.length + 1, members: [...memberChunk, member] };
        if (measureInput(makeInput(group, [memberCluster])) <= maxBytes) { memberChunk.push(member); continue; }
        if (!memberChunk.length) return null;
        chunks.push({ group, clusters: [{ ...cluster, targetCount: memberChunk.length, members: memberChunk }] });
        memberChunk = [member];
        if (measureInput(makeInput(group, [{ ...cluster, targetCount: 1, members: memberChunk }])) > maxBytes) return null;
      }
      if (memberChunk.length) chunks.push({ group, clusters: [{ ...cluster, targetCount: memberChunk.length, members: memberChunk }] });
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
  if (full.selectedInput || (full.error && full.error.code !== 'request_too_large') || !options.candidates?.length) return full;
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
  const partialPlans = [];
  const checkpoint = options.structurePartitioningCheckpoint?.version === 'structure-partitioning-v2'
    && options.structurePartitioningCheckpoint.scopeSignature === options.structurePartitioningScopeSignature
    ? options.structurePartitioningCheckpoint : { version: 'structure-partitioning-v2', scopeSignature: options.structurePartitioningScopeSignature || '', partitions: [] };
  const savedParts = new Map((checkpoint.partitions || []).map((part) => [part.id, part]));
  const completedParts = new Map(savedParts);
  for (let index = 0; index < partitions.length; index += 1) {
    if (signal?.aborted) return { selectedInput: partitions[index], metrics, error: Object.assign(new Error('構造案作成を中断しました。'), { name: 'AbortError' }), rawPlan: null };
    const id = partitionId(partitions[index], index);
    const savedPart = savedParts.get(id);
    let categories = savedPart?.categories;
    let comment = typeof savedPart?.comment === 'string' ? savedPart.comment : '';
    if (!Array.isArray(categories) || !categories.length) {
      await onProgress?.({ type: 'structure_input_partition', index: index + 1, total: partitions.length });
      const result = await requestSingleReorganizationStructurePlan({ ...options, candidates: [partitions[index]], normalizePlan: (plan) => plan, findInvalidDestinations: () => [] });
      mergeMetrics(metrics, result.metrics);
      if (result.error || !result.rawPlan?.categories?.length) return { selectedInput: result.selectedInput, metrics, error: result.error || Object.assign(new Error(`分割した構造案の${index + 1}件目でカテゴリを取得できませんでした。`), { code: 'invalid_structure_response' }), rawPlan: null };
      categories = result.rawPlan.categories.map((item) => ({ ...item }));
      comment = String(result.rawPlan.comment || '').slice(0, 240);
      completedParts.set(id, { categories, comment });
      await options.onPartitionCheckpoint?.({
        version: 'structure-partitioning-v2', scopeSignature: options.structurePartitioningScopeSignature || '',
        partitions: [...completedParts].map(([partId, part]) => ({ id: partId, ...part }))
      });
    }
    partialPlans.push({ groupKey: partitions[index].groupKey, comment, categories: categories.map((item) => ({ ...item })) });
  }
  const rootGroups = payload.selectedTargets?.targetGroups || [];
  let categories = [];
  const structureComments = [];
  for (const group of rootGroups) {
    let pending = partialPlans.filter((part) => part.groupKey === group.key).map((part, partIndex) => {
      const keyMap = new Map(part.categories.filter((item) => item?.k === 'new_middle' && item.i)
        .map((item) => [item.i, shortKey(`P${partIndex}_`, `${partIndex}:${item.i}`)]));
      return {
        comment: part.comment,
        categories: part.categories.map((item) => ({ ...item,
          ...(item?.k === 'new_middle' ? { i: keyMap.get(item.i) || item.i, q: keyMap.get(item.q) || item.q } : {})
        }))
      };
    });
    let round = 0;
    while (pending.length > 1) {
      round += 1;
      const next = [];
      for (let start = 0; start < pending.length; start += 2) {
        await onProgress?.({ type: 'structure_input_consolidation' });
        const batchTrees = pending.slice(start, start + 2);
        const batch = batchTrees.flatMap((tree) => tree.categories);
        const fixedRoot = (payload.fixedRoots || []).filter((root) => root.key === group.key);
        const consolidationInput = [
          { role: 'system', content: REORGANIZATION_STRUCTURE_CONSOLIDATION_PROMPT },
          { role: 'user', content: JSON.stringify({ objective: payload.objective, latestInstruction: payload.latestInstruction,
            conversationMemo: payload.conversationMemo || null, fixedRoots: fixedRoot,
            selectedTargets: { targetGroups: [{ ...group, clusters: [] }] },
            candidateComments: batchTrees.map((tree) => tree.comment).filter(Boolean), candidateCategories: batch }) }
        ];
        if (measureInput(consolidationInput) > maxRequestBytes) return { selectedInput: partitions[0], metrics, error: Object.assign(new Error('分割後の部分案を統合する入力がサイズ上限を超えました。対象範囲をさらに分けてください。'), { code: 'request_too_large' }), rawPlan: null };
        const result = await requestSingleReorganizationStructurePlan({ ...options, candidates: [{ profileIndex: 0, input: consolidationInput }], normalizePlan: (plan) => plan, findInvalidDestinations: () => [] });
        mergeMetrics(metrics, result.metrics);
        if (result.error || !result.rawPlan?.categories?.length) return { selectedInput: result.selectedInput, metrics, error: result.error || Object.assign(new Error('分割した構造案の統合に失敗しました。'), { code: 'invalid_structure_response' }), rawPlan: null };
        next.push({ comment: String(result.rawPlan.comment || '').slice(0, 240), categories: result.rawPlan.categories });
      }
      pending = next;
      if (round > 12) return { selectedInput: partitions[0], metrics, error: Object.assign(new Error('分割した構造案を統合できませんでした。'), { code: 'structure_consolidation_failed' }), rawPlan: null };
    }
    const consolidatedTree = pending[0] || { comment: '', categories: [] };
    categories.push(...consolidatedTree.categories);
    if (consolidatedTree.comment) structureComments.push(consolidatedTree.comment);
  }
  const globallyUniqueKeys = new Map();
  categories.forEach((item, index) => {
    if (item?.k === 'new_middle' && item.i) globallyUniqueKeys.set(item.i, shortKey(`G${index}_`, `${index}:${item.i}`));
  });
  categories = categories.map((item) => item?.k === 'new_middle' ? ({
    ...item, i: globallyUniqueKeys.get(item.i) || item.i, q: globallyUniqueKeys.get(item.q) || item.q
  }) : item);
  const rawPlan = options.normalizePlan({ comment: [...new Set(structureComments)].join('\n').slice(0, 600), categories }, { phase: 'initial' });
  const invalid = options.findInvalidDestinations?.(rawPlan) || [];
  if (invalid.length) return { selectedInput: partitions[0], metrics, error: Object.assign(new Error(`統合後の構造案に無効な分類先が${invalid.length}件あります。`), { code: 'structure_plan_label_conflict' }), rawPlan: null };
  await options.onPartitionCheckpoint?.(null);
  return { selectedInput: partitions[0], metrics, error: null, rawPlan };
}
