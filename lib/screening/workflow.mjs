import { ERROR_CODES, POLICY, REVIEW_ACTIONS, ScreeningError, VERDICTS } from './contracts.mjs';

const DEFAULT_FAILURE_MESSAGE = '本步骤未完成，请稍后重试。';

const automaticStages = new Map([
  ['collect', 'research'], ['research', 'analyze'], ['analyze', 'review'],
]);

export function nextStage(stage) {
  if (!automaticStages.has(stage)) {
    throw new ScreeningError(ERROR_CODES.INVALID_STAGE, '此步骤必须由审查或人工动作路由。');
  }
  return automaticStages.get(stage);
}

export function afterReview(candidate, review) {
  if (candidate?.stage !== 'review') {
    throw new ScreeningError(ERROR_CODES.INVALID_STAGE, '只有审查阶段可以处理审查结果。');
  }
  if (!REVIEW_ACTIONS.includes(review?.action)) {
    throw new ScreeningError(ERROR_CODES.INVALID_REVIEW_ACTION, '审查动作无效。');
  }
  const rework = candidate.rework ?? 0;
  const next = { ...candidate, rework, body: { ...clearFailureState(candidate.body), review } };
  if (review.action === 'ready_for_human') return { ...next, stage: 'human' };
  if (rework >= POLICY.maxRework) {
    return { ...next, stage: 'human', body: { ...next.body, stopReason: '返工已达上限，保留缺口交给人工。' } };
  }
  return { ...next, rework: rework + 1, stage: review.action === 'request_evidence' ? 'research' : 'analyze' };
}

// Clear only the current failure display, never counters, evidence or historical events.
export function clearFailureState(body) {
  const remaining = { ...body };
  for (const key of ['failedStage','errorCode','error','requiresConfirmation','retryable']) delete remaining[key];
  return remaining;
}

export function canAttach(run, candidate) {
  return run?.mode === 'live' && candidate?.stage === 'human' &&
    VERDICTS.includes(candidate.body?.assessment?.verdict);
}

export function afterFailure(candidate, error) {
  // Typed errors carry controller-authored public messages; raw provider errors do not.
  const known = error instanceof ScreeningError;
  const errorCode = known ? error.code : ERROR_CODES.SCREENING_FAILED;
  const message = known && typeof error.message === 'string' ? error.message : '';
  const cleanedMessage = message.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 300);
  const body = {
    ...candidate.body,
    failedStage: candidate.stage,
    errorCode,
    error: cleanedMessage || DEFAULT_FAILURE_MESSAGE,
  };
  let stage = 'failed', pause = false, retryable = true, requiresConfirmation = false;

  if ([ERROR_CODES.MODEL_SCHEMA, ERROR_CODES.CITATION_INVALID, ERROR_CODES.MODEL_OUTPUT_TRUNCATED].includes(errorCode)) {
    const retries = (body.schemaRetries?.[candidate.stage] ?? 0) + 1;
    body.schemaRetries = { ...body.schemaRetries, [candidate.stage]: retries };
    retryable = retries === 1;
    if (retryable) stage = candidate.stage;
  } else if (errorCode === ERROR_CODES.MODEL_OUTCOME_UNKNOWN) {
    stage = 'unknown_outcome';
    requiresConfirmation = true;
  } else if ([ERROR_CODES.CANDIDATE_BUDGET, ERROR_CODES.TOOL_LIMIT, ERROR_CODES.BATCH_BUDGET].includes(errorCode)) {
    stage = 'human';
    retryable = false;
    pause = errorCode === ERROR_CODES.BATCH_BUDGET;
    body.stopReason = body.error;
  } else if (errorCode === ERROR_CODES.YOUTUBE_QUOTA || errorCode === ERROR_CODES.MODEL_RATE_LIMIT) {
    pause = true;
  }

  return { candidate: { ...candidate, stage, body }, pause, retryable, requiresConfirmation };
}
