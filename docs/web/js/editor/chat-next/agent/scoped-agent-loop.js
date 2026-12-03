export const MAX_AGENT_TOOL_ROUNDS = 5;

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
  maxToolRounds = MAX_AGENT_TOOL_ROUNDS
}) {
  let requestInput = [...input];
  let toolRounds = 0;
  let forceFinal = false;
  const seenCalls = new Set();

  while (true) {
    if (signal?.aborted) throw signal.reason || Object.assign(new Error('処理が中断されました。'), { name: 'AbortError' });
    const toolsAvailable = !forceFinal && toolRounds < maxToolRounds;
    const boundedInput = toolsAvailable ? requestInput : [
      ...requestInput,
      { role: 'user', content: `読み取りツールはこの依頼で${maxToolRounds}往復まで利用できます。追加調査を行わず、これまでに取得した情報だけで回答または指定形式の変更案をまとめてください。不足があれば明示し、推測で補わないでください。` }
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
      throw new Error('読み取り調査の上限後もAIが追加調査を要求したため、回答・変更案の作成を止めました。依頼を分けるか、対象範囲を見直してください。');
    }

    toolRounds += 1;
    const outputs = [];
    for (const call of calls) {
      let args;
      try {
        args = parseArguments(call);
        const signature = callSignature(call, args);
        if (seenCalls.has(signature)) {
          outputs.push(callOutput(call, { ok: false, code: 'repeated_call', message: '同じ読み取り要求はすでに実行済みで、新しい情報は得られません。取得済み情報から回答してください。' }));
          forceFinal = true;
          continue;
        }
        seenCalls.add(signature);
        const result = await executeTool(call.name, args, { signal });
        outputs.push(callOutput(call, result));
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
    requestInput = [...requestInput, ...outputItems(response), ...outputs];
  }
}
