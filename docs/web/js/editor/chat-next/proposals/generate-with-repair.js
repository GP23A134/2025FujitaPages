function hasUsableProposals(result) {
  return Array.isArray(result?.proposals) && result.proposals.length > 0;
}

function isValidEmptyResult(result) {
  return Array.isArray(result?.proposals) && result.proposals.length === 0
    && Array.isArray(result?.blocked) && result.blocked.length === 0
    && Array.isArray(result?.scopeRequests) && result.scopeRequests.length === 0;
}

function validationErrors(result) {
  const errors = (Array.isArray(result?.blocked) ? result.blocked : [])
    .map((item) => typeof item?.reason === 'string' ? item.reason : '')
    .filter(Boolean)
    .slice(0, 7);
  if (Number.isSafeInteger(result?.reevaluateTargetCount) && result.reevaluateTargetCount > 0) {
    errors.push(`保留または未処理の対象${result.reevaluateTargetCount}件を確定済みの分類先に沿って再判定してください。確定できない場合だけ、対象IDと理由を明記して保留にしてください。`);
  }
  return errors.slice(0, 8);
}

export async function generateProposalWithSingleRepair({ generate, validate, reevaluateHolds = false }) {
  if (typeof generate !== 'function' || typeof validate !== 'function') {
    throw new TypeError('提案生成と検証の関数が必要です。');
  }
  const check = async (response) => {
    try { return await validate(response); }
    catch (error) { return { proposals: [], scopeRequests: [], blocked: [{ reason: error?.message || 'AI応答を検証できませんでした。' }] }; }
  };

  const firstResponse = await generate();
  const firstResult = await check(firstResponse);
  const needsHoldReevaluation = reevaluateHolds && firstResult?.reevaluateTargetCount > 0;
  if (firstResult?.scopeRequests?.length
    || (!needsHoldReevaluation && (isValidEmptyResult(firstResult)
      || (!firstResult?.blocked?.length && hasUsableProposals(firstResult))))) {
    return { response: firstResponse, validation: firstResult, attempts: 1 };
  }

  const repairResponse = await generate({
    previousResponse: firstResponse,
    errors: validationErrors(firstResult)
  });
  return { response: repairResponse, validation: await check(repairResponse), attempts: 2 };
}
