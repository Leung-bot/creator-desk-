import { POLICY, REVIEW_ACTIONS, ScreeningError, VERDICTS } from './contracts.mjs';

const automaticStages = new Map([
  ['collect', 'research'], ['research', 'analyze'], ['analyze', 'review'],
]);

export function nextStage(stage) {
  if (!automaticStages.has(stage)) {
    throw new ScreeningError('INVALID_STAGE', '此步骤必须由审查或人工动作路由。');
  }
  return automaticStages.get(stage);
}

export function afterReview(candidate, review) {
  if (!REVIEW_ACTIONS.includes(review?.action)) {
    throw new ScreeningError('INVALID_REVIEW_ACTION', '审查动作无效。');
  }
  const rework = candidate.rework ?? 0;
  const next = { ...candidate, rework, body: { ...candidate.body, review } };
  if (review.action === 'ready_for_human') return { ...next, stage: 'human' };
  if (rework >= POLICY.maxRework) {
    return { ...next, stage: 'human', body: { ...next.body, stopReason: '返工已达上限，保留缺口交给人工。' } };
  }
  return { ...next, rework: rework + 1, stage: review.action === 'request_evidence' ? 'research' : 'analyze' };
}

export function canAttach(run, candidate) {
  return run?.mode === 'live' && candidate?.stage === 'human' &&
    VERDICTS.includes(candidate.body?.assessment?.verdict);
}

export function afterFailure(candidate, error) {
  // Typed errors carry controller-authored public messages; raw provider errors do not.
  const known = error instanceof ScreeningError;
  const errorCode = known ? error.code : 'SCREENING_FAILED';
  const message = known && typeof error.message === 'string' ? error.message : '本步骤未完成，请稍后重试。';
  const body = {
    ...candidate.body,
    failedStage: candidate.stage,
    errorCode,
    error: message.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 300),
  };
  let stage = 'failed', pause = false, retryable = true, requiresConfirmation = false;

  if (errorCode === 'MODEL_SCHEMA' || errorCode === 'CITATION_INVALID') {
    const retries = (body.schemaRetries?.[candidate.stage] ?? 0) + 1;
    body.schemaRetries = { ...body.schemaRetries, [candidate.stage]: retries };
    retryable = retries === 1;
    if (retryable) stage = candidate.stage;
  } else if (errorCode === 'MODEL_OUTCOME_UNKNOWN') {
    stage = 'unknown_outcome';
    requiresConfirmation = true;
  } else if (['CANDIDATE_BUDGET', 'TOOL_LIMIT', 'BATCH_BUDGET'].includes(errorCode)) {
    stage = 'human';
    retryable = false;
    pause = errorCode === 'BATCH_BUDGET';
    body.stopReason = body.error;
  } else if (errorCode === 'YOUTUBE_QUOTA' || errorCode === 'MODEL_RATE_LIMIT') {
    pause = true;
  }

  return { candidate: { ...candidate, stage, body }, pause, retryable, requiresConfirmation };
}
