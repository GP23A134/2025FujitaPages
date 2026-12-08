export function readHeapUsedBytes() {
  const value = globalThis.performance?.memory?.usedJSHeapSize;
  return Number.isFinite(value) ? value : null;
}

export function startReorganizationMeasurement() {
  return {
    startedAt: globalThis.performance?.now?.() ?? Date.now(),
    heapBeforeBytes: readHeapUsedBytes()
  };
}

export function reportReorganizationMeasurement(phase, measurement, counts = {}) {
  const endedAt = globalThis.performance?.now?.() ?? Date.now();
  const heapAfterBytes = readHeapUsedBytes();
  console.info('[AIチャット 再編性能計測]', {
    phase,
    elapsedMs: Math.round(endedAt - measurement.startedAt),
    heapBeforeBytes: measurement.heapBeforeBytes,
    heapAfterBytes,
    heapDeltaBytes: Number.isFinite(measurement.heapBeforeBytes) && Number.isFinite(heapAfterBytes)
      ? heapAfterBytes - measurement.heapBeforeBytes : null,
    ...counts
  });
}
