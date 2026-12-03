const outputItems = (response) => Array.isArray(response?.output) ? response.output : [];
const functionCalls = (response) => outputItems(response).filter((item) => item?.type === 'function_call');
export const DEFAULT_AGENT_TOOL_ROUNDS = 6;

function parseArguments(call) {
  const value = JSON.parse(call.arguments || '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('ツール引数はJSONオブジェクトで指定してください。');
  return value;
}

function callSignature(call, args) {
  return `${call.name}:${JSON.stringify(args, Object.keys(args).sort())}`;
}

function callOutput(call, result) {
  return { type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(result) };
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
  signal,
  maxToolRounds = DEFAULT_AGENT_TOOL_ROUNDS
}) {
  let requestInput = [...input];
  let toolRounds = 0;
  let forceFinal = false;
  const seenCalls = new Set();
  const seenDataIds = new Set();

  while (true) {
    if (signal?.aborted) throw signal.reason || Object.assign(new Error('処理が中断されました。'), { name: 'AbortError' });
    const toolsAvailable = !forceFinal && toolRounds < maxToolRounds;
    const boundedInput = toolsAvailable ? requestInput : [
      ...requestInput,
      { role: 'user', content: `この調査では最大${maxToolRounds}回まで読み取りツールを使えます。これまでに取得した情報を確認し、追加調査を止めて回答または指定形式の提案をまとめてください。未確認の範囲を明示し、推測で補わないでください。` }
    ];
    const response = await client.request({
      apiKey, model, input: boundedInput,
      ...(toolsAvailable ? { tools } : {}),
      ...(textFormat ? { textFormat } : {}),
      maxOutputTokens, signal
    });
    const calls = functionCalls(response);
    if (!calls.length) return { response, toolRounds, input: requestInput };
    if (!toolsAvailable) {
      throw new Error('読み取り要求を続けられない状態で追加調査が求められたため、回答・変更案の作成を止めました。対象範囲を分けて依頼してください。');
    }

    toolRounds += 1;
    const outputs = [];
    let madeProgress = false;
    for (const call of calls) {
      let args;
      try {
        args = parseArguments(call);
        const signature = callSignature(call, args);
        if (seenCalls.has(signature)) {
          outputs.push(callOutput(call, { ok: false, code: 'repeated_call', message: '同じ読み取り要求はすでに実行済みで、新しい情報は得られません。取得済み情報から回答してください。' }));
          continue;
        }
        seenCalls.add(signature);
        const result = await executeTool(call.name, args, { signal });
        outputs.push(callOutput(call, result));
        const records = [
          ...(Array.isArray(result?.items) ? result.items : []),
          ...(Array.isArray(result?.classes) ? result.classes : [])
        ];
        let discovered = false;
        for (const record of records) {
          if (typeof record?.id !== 'string' || seenDataIds.has(record.id)) continue;
          seenDataIds.add(record.id);
          discovered = true;
        }
        madeProgress ||= discovered;
        if (result?.code === 'stale_scope') {
          const error = new Error(result.message || '調査対象のデータが変わりました。');
          error.code = 'stale_scope';
          throw error;
        }
      } catch (error) {
        if (error?.name === 'AbortError' || error?.code === 'stale_scope') throw error;
        outputs.push(callOutput(call, { ok: false, code: error?.code || 'tool_error', message: error?.message || '読み取りツールを実行できませんでした。' }));
      }
    }
    if (!madeProgress) forceFinal = true;
    requestInput = [...requestInput, ...outputItems(response), ...outputs];
  }
}
