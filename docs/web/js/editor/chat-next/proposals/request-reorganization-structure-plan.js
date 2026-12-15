import { selectReorganizationStructureInput } from './reorganization-structure-input.js?v=20261210-structure-context-choice-v1';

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

export async function requestReorganizationStructurePlan({
  client,
  config,
  candidates,
  responseSchema,
  maxRequestBytes,
  signal,
  onProgress,
  requireText,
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
      const parsedPlan = parseStructureResponse(response, requireText);
      if ((!Array.isArray(parsedPlan?.categories) || parsedPlan.categories.length === 0)
        && structureRepairRetries < 1) {
        structureRepairRetries += 1;
        selectedInput = {
          ...selectedInput,
          input: [
            ...selectedInput.input,
          { role: 'user', content: '前回の応答ではcategoriesが空でした。categoriesを空配列で返してはいけません。対象全体を分類できる構造案を親から子の順に返してください。修正依頼では最新の依頼に基づいて新設クラス案を作り直し、previousStructure内のnew_middleをそのまま引き継がないでください。revisionScopeがpartialの場合、selectedStructureNodesにない既存クラスは親子関係と分類基準を変えず省略しないでください。修正対象を特定できない場合も新設案を新しく作り、カテゴリを省略しないでください。' }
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
            ? `新設中間クラスのラベルが、今回再利用できない既存上位クラスまたは中間クラスと衝突しています。衝突内容: ${conflictDetails.join('。')}。既存クラスは再利用・移動・改名せず、そのまま維持してください。分類基準と親子関係を保ち、衝突している新設案側のラベルだけを既存ラベルと区別できる名称に変更してください。あわせて、分類先の指定不備（${invalidDetails.join('；')}）も修正してください。衝突していない有効な分類先は変更せず、categories全体を返してください。`
            : `分類先の指定に不備があります（${invalidDetails.join('；')}）。new_middleの最上位カテゴリではpにtargetGroupsのgroup.keyを指定し、子カテゴリではqに先行するnew_middleのiを指定してください。各分類先の名称と分類基準は指定した親の概念に適合させ、最上位分類先は対応する固定ルートに含まれる概念、下位分類先は親に含まれるより具体的な概念にしてください。固定ルート自体をcategoriesに含めないでください。existing_middleとして再利用できるのはeligibleDestinationsのselected=trueの中間クラスだけで、名称nをそのクラス名と一致させ、iをnullにしてください。再利用クラスの親を維持する場合はpとqをnull、再編構造内の既存親へ移す場合はpにeligibleParentsのID、新設親へ移す場合はqに親new_middleのiを指定します。既存中間クラスは元の固定ルート配下に固定せず、異なる固定ルート配下への移動も可能です。ただし、ラベルと分類内容が新しい親の概念に適合する場合だけ移し、適合する親がなければ現在の親を維持してください。親子は異なる概念に限り、同じ概念や同義語を親子にしないでください。参照設定で追加される参照クラスを構造案の親候補に使わないでください。selected=falseの既存クラスは再利用せず、新設案にも同名ラベルを使わないでください。pとqを同時に指定してはいけません。有効な分類先は維持し、問題のある親・参照だけを修正してcategories全体を返してください。`;
          const repairInput = [
            ...selectedInput.input,
            { role: 'assistant', content: JSON.stringify(repairPlan) },
            { role: 'user', content: repairInstruction }
          ];
          const repairResponse = await client.request({
            apiKey: config.apiKey, model: config.model, input: repairInput,
            diagnosticTaskLabel: '中間クラス構造案作成',
            textFormat: { type: 'json_schema', name: 'reorganization_destination_plan', strict: true, schema: responseSchema },
            maxOutputTokens, maxRequestBytes, signal, ...requestCallbacks(metrics)
          });
          repairPlan = parseStructureResponse(repairResponse, requireText);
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
