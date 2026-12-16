const outputItems = (response) => Array.isArray(response?.output) ? response.output : [];
const functionCalls = (response) => outputItems(response).filter((item) => item?.type === 'function_call');

function parseArguments(call) {
  const value = JSON.parse(call.arguments || '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('ツール引数はJSONオブジェクトで指定してください。');
  return value;
}

function callSignature(call, args) {
  return `${call.name}:${JSON.stringify(args, Object.keys(args).sort())}`;
}

function compactRecord(item) {
  if (!item || typeof item.id !== 'string') return null;
  return Object.fromEntries(['id', 'label', 'type', 'access', 'parentId', 'descendantTargetCount']
    .filter((key) => item[key] !== undefined)
    .map((key) => [key, item[key]]));
}

export async function runScopedAgentLoop({
  client,
  apiKey,
  model,
  input,
  tools,
  executeTool,
  textFormat,
  maxOutputTokens,
  maxRequestBytes,
  allowTools = true,
  onRequest,
  onRequestTiming,
  onRequestUsage,
  diagnosticTaskLabel,
  signal,
  onProgress
}) {
  const baseInput = [...input];
  const retrievedClasses = new Map();
  const retrievals = [];
  const composeInput = () => retrievals.length
    ? [...baseInput, { role: 'user', content: `取得済みデータ（JSON）:\n${JSON.stringify({
      classes: [...retrievedClasses.values()], retrievals
    })}` }]
    : [...baseInput];
  let requestInput = composeInput();
  let toolRounds = 0;
  let forceFinal = !allowTools;
  const seenCalls = new Set();
  const seenDataIds = new Set();
  let requestIndex = 0;

  while (true) {
    if (signal?.aborted) throw signal.reason || Object.assign(new Error('処理が中断されました。'), { name: 'AbortError' });
    const toolsAvailable = !forceFinal;
    const boundedInput = requestInput;
    const requestStartedAt = onRequestTiming ? globalThis.performance?.now?.() ?? Date.now() : null;
    const requestHeapBeforeBytes = onRequestTiming ? globalThis.performance?.memory?.usedJSHeapSize : null;
    let response;
    try {
      response = await client.request({
        apiKey, model, input: boundedInput,
        ...(toolsAvailable ? { tools } : {}),
        ...(textFormat ? { textFormat } : {}),
        maxOutputTokens, maxRequestBytes, onRequest, onRequestUsage, signal, diagnosticTaskLabel
      });
    } finally {
      if (onRequestTiming) {
        const requestEndedAt = globalThis.performance?.now?.() ?? Date.now();
        const requestHeapAfterBytes = globalThis.performance?.memory?.usedJSHeapSize;
        onRequestTiming({
          requestIndex: ++requestIndex,
          elapsedMs: requestEndedAt - requestStartedAt,
          heapBeforeBytes: Number.isFinite(requestHeapBeforeBytes) ? requestHeapBeforeBytes : null,
          heapAfterBytes: Number.isFinite(requestHeapAfterBytes) ? requestHeapAfterBytes : null,
          heapDeltaBytes: Number.isFinite(requestHeapBeforeBytes) && Number.isFinite(requestHeapAfterBytes)
            ? requestHeapAfterBytes - requestHeapBeforeBytes : null
        });
      }
    }
    const calls = functionCalls(response);
    if (!calls.length) return { response, toolRounds, input: requestInput };
    if (!toolsAvailable) {
      throw new Error('読み取り要求を続けられない状態で追加調査が求められたため、回答・変更案の作成を止めました。対象範囲を分けて依頼してください。');
    }

    toolRounds += 1;
    let madeProgress = false;
    for (const call of calls) {
      await onProgress?.({ type: 'tool_call', toolName: call.name });
      let args;
      try {
        args = parseArguments(call);
        const signature = callSignature(call, args);
        if (seenCalls.has(signature)) {
          retrievals.push({ tool: call.name, arguments: args, ok: false, code: 'repeated_call', message: '同じ読み取り要求はすでに実行済みです。' });
          continue;
        }
        seenCalls.add(signature);
        const result = await executeTool(call.name, args, { signal });
        await onProgress?.({ type: 'tool_result', toolName: call.name, result });
        const records = [
          ...(Array.isArray(result?.items) ? result.items : []),
          ...(Array.isArray(result?.classes) ? result.classes : [])
        ].map(compactRecord).filter(Boolean);
        const itemIds = [];
        let addedRecord = false;
        for (const record of records) {
          const previous = retrievedClasses.get(record.id);
          retrievedClasses.set(record.id, previous ? { ...previous, ...record } : record);
          itemIds.push(record.id);
          if (!seenDataIds.has(record.id)) {
            seenDataIds.add(record.id);
            addedRecord = true;
          }
        }
        const retrieval = {
          tool: call.name,
          arguments: args,
          ok: result?.ok !== false,
          itemIds: [...new Set(itemIds)]
        };
        for (const key of ['totalAvailable', 'totalCount', 'nextCursor', 'parentId', 'hasMore']) {
          if (result?.[key] !== undefined) retrieval[key] = result[key];
        }
        if (typeof result?.formattedResponse === 'string') {
          retrieval.formattedResponse = result.formattedResponse.slice(0, 12000);
        }
        if (result?.ok === false) {
          retrieval.code = result.code || 'tool_error';
          retrieval.message = String(result.message || '読み取りに失敗しました。').slice(0, 300);
        }
        retrievals.push(retrieval);
        madeProgress ||= addedRecord;
        if (result?.code === 'stale_scope') {
          const error = new Error(result.message || '調査対象のデータが変わりました。');
          error.code = 'stale_scope';
          throw error;
        }
      } catch (error) {
        if (error?.name === 'AbortError' || error?.code === 'stale_scope') throw error;
        retrievals.push({
          tool: call.name,
          arguments: args || null,
          ok: false,
          code: error?.code || 'tool_error',
          message: String(error?.message || '読み取りツールを実行できませんでした。').slice(0, 300)
        });
      }
    }
    if (!madeProgress) forceFinal = true;
    requestInput = composeInput();
  }
}
