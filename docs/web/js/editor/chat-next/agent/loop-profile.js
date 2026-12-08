export function createLoopProfile({
  id,
  tools,
  limits,
  parseToolCall,
  request,
  executeTool,
  finish,
  onError,
  estimateTokens
}) {
  if (typeof id !== 'string' || !id.trim() || !Array.isArray(tools)
    || typeof parseToolCall !== 'function' || typeof request !== 'function'
    || typeof executeTool !== 'function' || typeof finish !== 'function'
    || typeof onError !== 'function' || typeof estimateTokens !== 'function') {
    throw new TypeError('ループプロファイルの識別子、ツール、実行関数が必要です。');
  }
  const toolNames = tools.map((item) => item?.name).filter((name) => typeof name === 'string');
  if (toolNames.length !== tools.length || new Set(toolNames).size !== toolNames.length) {
    throw new TypeError('ループプロファイルのツール名は一意である必要があります。');
  }
  return Object.freeze({
    id,
    tools,
    toolNames: Object.freeze(toolNames),
    limits: Object.freeze({ ...(limits || {}) }),
    parseToolCall,
    request,
    executeTool,
    finish,
    onError,
    estimateTokens
  });
}
