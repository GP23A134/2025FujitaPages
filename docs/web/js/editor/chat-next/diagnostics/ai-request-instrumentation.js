const DIAGNOSTICS_SLOT = '__chatNextReorganizationPerformanceDiagnostics';

function readHeapUsedBytes() {
  const value = globalThis.performance?.memory?.usedJSHeapSize;
  return Number.isFinite(value) ? value : null;
}

export function createInstrumentedAiClient(client) {
  return Object.freeze({
    ...client,
    async request(options = {}) {
      const diagnostics = globalThis[DIAGNOSTICS_SLOT];
      if (typeof diagnostics?.record !== 'function') return client.request(options);

      const startedAt = globalThis.performance?.now?.() ?? Date.now();
      const heapBeforeBytes = readHeapUsedBytes();
      let requestCount = 0;
      let retryCount = 0;
      let requestBytes = 0;
      let largestRequestBytes = 0;
      let usage = null;
      let failed = false;
      const onRequest = options.onRequest;
      const onRetry = options.onRetry;
      const onRequestUsage = options.onRequestUsage;
      const wrappedOptions = {
        ...options,
        onRequest: (event) => {
          requestCount += 1;
          requestBytes += Number.isFinite(event?.requestBytes) ? event.requestBytes : 0;
          largestRequestBytes = Math.max(largestRequestBytes, Number.isFinite(event?.requestBytes) ? event.requestBytes : 0);
          try { onRequest?.(event); } catch { /* Caller metrics must not affect the request. */ }
        },
        onRetry: (event) => {
          retryCount += 1;
          try { onRetry?.(event); } catch { /* Caller progress must not affect retries. */ }
        },
        onRequestUsage: (event) => {
          usage = event?.usage || null;
          try { onRequestUsage?.(event); } catch { /* Caller metrics must not affect the response. */ }
        }
      };

      try {
        return await client.request(wrappedOptions);
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        const endedAt = globalThis.performance?.now?.() ?? Date.now();
        const heapAfterBytes = readHeapUsedBytes();
        try {
          diagnostics.record({
            phase: failed ? 'ai_client_request_failed' : 'ai_client_request',
            conversationKey: diagnostics.getConversationKey?.() ?? null,
            taskLabel: options.diagnosticTaskLabel || null,
            elapsedMs: Math.round(endedAt - startedAt),
            heapBeforeBytes,
            heapAfterBytes,
            heapDeltaBytes: Number.isFinite(heapBeforeBytes) && Number.isFinite(heapAfterBytes)
              ? heapAfterBytes - heapBeforeBytes : null,
            apiCalls: requestCount,
            retries: retryCount,
            requestBytes,
            largestRequestBytes,
            inputTokens: Number.isFinite(usage?.input_tokens) ? usage.input_tokens : null,
            outputTokens: Number.isFinite(usage?.output_tokens) ? usage.output_tokens : null,
            totalTokens: Number.isFinite(usage?.total_tokens) ? usage.total_tokens : null
          });
        } catch { /* Diagnostics must never affect AI work. */ }
      }
    }
  });
}
