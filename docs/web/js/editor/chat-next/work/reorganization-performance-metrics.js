const DIAGNOSTICS_SLOT = '__chatNextReorganizationPerformanceDiagnostics';

export function isReorganizationDiagnosticsEnabled() {
  return typeof globalThis[DIAGNOSTICS_SLOT]?.record === 'function';
}

export function readHeapUsedBytes() {
  if (!isReorganizationDiagnosticsEnabled()) return null;
  const value = globalThis.performance?.memory?.usedJSHeapSize;
  return Number.isFinite(value) ? value : null;
}

export function startReorganizationMeasurement(conversationKey = null) {
  if (!isReorganizationDiagnosticsEnabled()) return null;
  return {
    startedAt: globalThis.performance?.now?.() ?? Date.now(),
    heapBeforeBytes: readHeapUsedBytes(),
    conversationKey
  };
}

export function reportReorganizationMeasurement(phase, measurement, counts = {}) {
  if (!measurement || !isReorganizationDiagnosticsEnabled()) return;
  const endedAt = globalThis.performance?.now?.() ?? Date.now();
  const heapAfterBytes = readHeapUsedBytes();
  globalThis[DIAGNOSTICS_SLOT].record({
    phase,
    elapsedMs: Math.round(endedAt - measurement.startedAt),
    heapBeforeBytes: measurement.heapBeforeBytes,
    heapAfterBytes,
    heapDeltaBytes: Number.isFinite(measurement.heapBeforeBytes) && Number.isFinite(heapAfterBytes)
      ? heapAfterBytes - measurement.heapBeforeBytes : null,
    conversationKey: measurement.conversationKey,
    ...counts
  });
}

export function recordReorganizationPerformanceValues(values, conversationKey = null) {
  if (!isReorganizationDiagnosticsEnabled() || !values || typeof values !== 'object') return;
  globalThis[DIAGNOSTICS_SLOT].record({ ...values, conversationKey });
}
