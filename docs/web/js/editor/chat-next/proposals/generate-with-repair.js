function hasUsableProposals(result) {
  return Array.isArray(result?.proposals) && result.proposals.length > 0;
}

function isValidEmptyResult(result) {
  return Array.isArray(result?.proposals) && result.proposals.length === 0
    && Array.isArray(result?.blocked) && result.blocked.length === 0
    && Array.isArray(result?.scopeRequests) && result.scopeRequests.length === 0;
}

function validationErrors(result) {
  return (Array.isArray(result?.blocked) ? result.blocked : [])
    .map((item) => typeof item?.reason === 'string' ? item.reason : '')
    .filter(Boolean)
    .slice(0, 8);
}

export async function generateProposalWithSingleRepair({ generate, validate }) {
  if (typeof generate !== 'function' || typeof validate !== 'function') {
    throw new TypeError('提案生成と検証の関数が必要です。');
  }
  const check = async (response) => {
    try { return await validate(response); }
    catch (error) { return { proposals: [], scopeRequests: [], blocked: [{ reason: error?.message || 'AI応答を検証できませんでした。' }] }; }
  };

  const firstResponse = await generate();
  const firstResult = await check(firstResponse);
  if (isValidEmptyResult(firstResult) || firstResult?.scopeRequests?.length
    || (hasUsableProposals(firstResult) && !firstResult?.blocked?.length)) {
    return { response: firstResponse, validation: firstResult, attempts: 1 };
  }

  const repairResponse = await generate({
    previousResponse: firstResponse,
    errors: validationErrors(firstResult)
  });
  return { response: repairResponse, validation: await check(repairResponse), attempts: 2 };
}
