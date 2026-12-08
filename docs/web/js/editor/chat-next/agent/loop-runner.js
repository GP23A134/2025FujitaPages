const MAX_TOOL_CALLS = 8;
const MAX_ELAPSED_MS = 60_000;
const MAX_TOTAL_TOKENS = 20_000;
const MAX_CONSECUTIVE_SAME_TOOL = 2;

function estimateTokens(value) {
  return Math.ceil(new TextEncoder().encode(JSON.stringify(value)).byteLength / 4);
}

function createDeadlineSignal(parentSignal, remainingMs) {
  const controller = new AbortController();
  const abortParent = () => controller.abort(parentSignal.reason);
  if (parentSignal?.aborted) abortParent();
  else parentSignal?.addEventListener('abort', abortParent, { once: true });
  const timer = setTimeout(() => controller.abort(Object.assign(new Error('調整役の実行時間上限に達しました。'), { code: 'orchestrator_timeout' })), Math.max(1, remainingMs));
  return {
    signal: controller.signal,
    dispose() { clearTimeout(timer); parentSignal?.removeEventListener('abort', abortParent); }
  };
}

function boundedLimit(value, maximum) {
  return Number.isSafeInteger(value) && value > 0 ? Math.min(maximum, value) : maximum;
}

function budgetError(message) {
  return Object.assign(new Error(message), { code: 'orchestrator_budget_exceeded' });
}

export function createLoopRunner({ now = Date.now } = {}) {
  return Object.freeze({
    async run(profile, { input, signal, context, startedAt } = {}) {
      if (!profile || typeof profile.request !== 'function' || !Array.isArray(profile.toolNames)) {
        throw new TypeError('有効なループプロファイルが必要です。');
      }
      const limits = {
        maxToolCalls: boundedLimit(profile.limits.maxToolCalls, MAX_TOOL_CALLS),
        maxElapsedMs: boundedLimit(profile.limits.maxElapsedMs, MAX_ELAPSED_MS),
        maxTotalTokens: boundedLimit(profile.limits.maxTotalTokens, MAX_TOTAL_TOKENS),
        maxConsecutiveSameTool: boundedLimit(profile.limits.maxConsecutiveSameTool, MAX_CONSECUTIVE_SAME_TOOL)
      };
      const state = {
        input: [...(input || [])], context,
        startedAt: Number.isFinite(startedAt) ? startedAt : now(), tokenCount: 0, toolCallCount: 0,
        previousTool: '', consecutiveCount: 0, calledTools: []
      };
      try {
        while (true) {
          if (signal?.aborted) throw signal.reason || Object.assign(new Error('処理が中断されました。'), { name: 'AbortError' });
          const elapsed = now() - state.startedAt;
          if (elapsed >= limits.maxElapsedMs || state.tokenCount >= limits.maxTotalTokens
            || state.toolCallCount >= limits.maxToolCalls) {
            throw budgetError('調整役の実行上限に達しました。');
          }
          const requestBudget = createDeadlineSignal(signal, limits.maxElapsedMs - elapsed);
          let response;
          try {
            response = await profile.request({ input: state.input, signal: requestBudget.signal, state });
          } finally { requestBudget.dispose(); }
          const usage = response?.usage || {};
          const measured = Number.isSafeInteger(usage.total_tokens) ? usage.total_tokens
            : Number.isSafeInteger(usage.input_tokens) && Number.isSafeInteger(usage.output_tokens)
              ? usage.input_tokens + usage.output_tokens
              : profile.estimateTokens(state.input) + profile.estimateTokens(response);
          state.tokenCount += measured;
          if (state.tokenCount > limits.maxTotalTokens) throw budgetError('調整役のトークン上限に達しました。');

          const calls = (Array.isArray(response?.output) ? response.output : [])
            .filter((item) => item?.type === 'function_call');
          if (!calls.length) return await profile.finish(response, state);

          for (const call of calls) {
            if (state.toolCallCount >= limits.maxToolCalls) throw budgetError('道具呼び出し数の上限に達しました。');
            if (!profile.toolNames.includes(call.name)) throw new Error('未登録の道具が選択されました。');
            state.consecutiveCount = state.previousTool === call.name ? state.consecutiveCount + 1 : 1;
            state.previousTool = call.name;
            if (state.consecutiveCount > limits.maxConsecutiveSameTool) {
              throw budgetError('同じ道具の連続呼び出し上限に達しました。');
            }
            const args = profile.parseToolCall(call);
            state.toolCallCount += 1;
            state.calledTools.push(call.name);
            const outcome = await profile.executeTool({ call, args, state, signal, context });
            if (outcome?.done) return outcome.value;
            if (Array.isArray(outcome?.input)) state.input = outcome.input;
          }
        }
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        return profile.onError(error, state);
      }
    }
  });
}
