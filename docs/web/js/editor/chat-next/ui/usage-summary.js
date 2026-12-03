const formatUsd = (value) => `$${Number(value || 0).toFixed(6)}`;

export function createUsageSummary({ element, models = [] }) {
  if (!element) throw new TypeError('利用状況表示欄が必要です。');
  const totals = { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, costKnown: true };
  const modelById = new Map(models.map((item) => [item.id, item]));

  function render() {
    const label = document.createElement('span');
    label.className = 'ai-usage-label';
    label.textContent = '合計';
    const amount = document.createElement('strong');
    amount.className = 'ai-usage-cost';
    amount.textContent = totals.costKnown ? formatUsd(totals.costUsd) : '料金不明';
    const details = document.createElement('span');
    details.className = 'ai-usage-detail';
    details.textContent = `入力 ${totals.inputTokens.toLocaleString()} / 出力 ${totals.outputTokens.toLocaleString()} tokens`;
    const requests = document.createElement('span');
    requests.className = 'ai-usage-requests';
    requests.textContent = `送信 ${totals.requests}回`;
    element.replaceChildren(label, amount, details, requests);
  }

  function record({ model, usage } = {}) {
    if (!Number.isFinite(usage?.input_tokens) || !Number.isFinite(usage?.output_tokens)) return;
    const pricing = modelById.get(model);
    const inputTokens = usage.input_tokens;
    const outputTokens = usage.output_tokens;
    const inputDetails = usage.input_tokens_details || {};
    const cached = Math.min(inputTokens, Number(inputDetails.cached_tokens || 0));
    const cacheWrite = Math.min(inputTokens - cached, Number(inputDetails.cache_write_tokens || 0));
    const priced = pricing?.pricingVerified === true
      && Number.isFinite(pricing.inputUsdPerMillion)
      && Number.isFinite(pricing.cachedInputUsdPerMillion)
      && Number.isFinite(pricing.cacheWriteUsdPerMillion)
      && Number.isFinite(pricing.outputUsdPerMillion);
    if (priced) {
      totals.costUsd += ((inputTokens - cached - cacheWrite) * pricing.inputUsdPerMillion
        + cached * pricing.cachedInputUsdPerMillion
        + cacheWrite * pricing.cacheWriteUsdPerMillion
        + outputTokens * pricing.outputUsdPerMillion) / 1_000_000;
    } else totals.costKnown = false;
    totals.requests += 1;
    totals.inputTokens += inputTokens;
    totals.outputTokens += outputTokens;
    render();
  }

  window.addEventListener('assistant-api-usage', (event) => record(event.detail));
  render();
  return Object.freeze({ record, get totals() { return { ...totals }; } });
}
