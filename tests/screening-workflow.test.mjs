import test from 'node:test';
import assert from 'node:assert/strict';
import { afterReview, afterFailure, canAttach, nextStage } from '../lib/screening/workflow.mjs';
import { ScreeningError } from '../lib/screening/contracts.mjs';

const candidate = (stage = 'review', extra = {}) => ({ id: 12, stage, rework: 0, model_calls: 7, body: { assessment: { verdict: 'consider', missing: ['Audience'] }, missing: ['Language'], evidence: { docs: [] } }, ...extra });
const fail = (code, message = 'Safe public error') => new ScreeningError(code, message, 502);
const route = (c, error) => {
  const before = structuredClone(c);
  const result = afterFailure(c, error);
  assert.deepEqual(c, before);
  assert.notEqual(result.candidate, c);
  assert.notEqual(result.candidate.body, c.body);
  assert.equal(result.candidate.model_calls, c.model_calls);
  assert.deepEqual(result.candidate.body.assessment, c.body.assessment);
  assert.deepEqual(result.candidate.body.missing, c.body.missing);
  assert.equal(result.candidate.body.failedStage, c.stage);
  for (const key of ['pause', 'retryable', 'requiresConfirmation']) assert.equal(typeof result[key], 'boolean');
  return result;
};

test('basic path includes research and rejects all nonautomatic states', () => {
  for (const [from, to] of [['collect', 'research'], ['research', 'analyze'], ['analyze', 'review']]) assert.equal(nextStage(from), to);
  for (const stage of ['review', 'human', 'failed', 'unknown_outcome', '', null, undefined, 'constructor', '__proto__', 'toString', {}]) assert.throws(() => nextStage(stage), ScreeningError);
});

test('review feedback is stored inside body without mutating either input', () => {
  const c = candidate(), review = { action: 'ready_for_human', reason: 'Reviewed', requests: ['Gap'] };
  const before = structuredClone(c), beforeReview = structuredClone(review);
  const next = afterReview(c, review);
  assert.equal(next.stage, 'human');
  assert.equal(next.rework, 0);
  assert.deepEqual(next.body.review, review);
  assert.equal(Object.hasOwn(next, 'review'), false);
  assert.deepEqual(next.body.assessment, c.body.assessment);
  assert.deepEqual(c, before);
  assert.deepEqual(review, beforeReview);
  assert.notEqual(next, c);
  assert.notEqual(next.body, c.body);
});

test('review routes both rework actions and enforces the exact two-round boundary', () => {
  for (const [action, stage] of [['request_evidence', 'research'], ['revise_assessment', 'analyze']]) {
    for (const rework of [0, 1, 2, 3]) {
      const c = candidate('review', { rework }), review = { action, reason: 'Missing evidence', requests: ['Audience'] };
      const next = afterReview(c, review);
      assert.equal(next.stage, rework < 2 ? stage : 'human');
      assert.equal(next.rework, rework < 2 ? rework + 1 : rework);
      assert.deepEqual(next.body.review, review);
      assert.deepEqual(next.body.assessment, c.body.assessment);
      assert.deepEqual(next.body.missing, c.body.missing);
      if (rework >= 2) assert.ok(next.body.stopReason);
    }
    assert.equal(afterReview({ stage:'review', body: {} }, { action }).rework, 1);
  }
  assert.equal(afterReview(candidate('review', { rework: 2 }), { action: 'ready_for_human' }).rework, 2);
  assert.equal(afterReview({ stage:'review', body: {} }, { action: 'ready_for_human' }).rework, 0);
});

test('unsupported review actions are rejected even when rework is exhausted', () => {
  for (const review of [null, undefined, {}, { action: 'insert' }, { action: 'constructor' }]) {
    for (const rework of [0, 2]) assert.throws(() => afterReview(candidate('review', { rework }), review), ScreeningError);
  }
});

test('attachment eligibility requires live mode, human stage and a supported assessment', () => {
  for (const verdict of ['priority', 'consider', 'insufficient', 'not_fit']) {
    const body = { assessment: { verdict } };
    assert.equal(canAttach({ mode: 'live' }, { stage: 'human', body }), true);
    for (const stage of ['collect', 'research', 'analyze', 'review', 'failed', 'unknown_outcome', 'attached']) assert.equal(canAttach({ mode: 'live' }, { stage, body }), false);
    assert.equal(canAttach({ mode: 'demo' }, { stage: 'human', body }), false);
  }
  for (const body of [{}, { assessment: {} }, { assessment: { verdict: 'approved' } }]) assert.equal(canAttach({ mode: 'live' }, { stage: 'human', body }), false);
  assert.equal(canAttach({}, { stage: 'human' }), false);
});

test('schema and citation failures share one known-result retry per role step', () => {
  for (const stage of ['research', 'analyze', 'review']) {
    const c = candidate(stage);
    const first = route(c, fail('MODEL_SCHEMA'));
    assert.equal(first.candidate.stage, stage);
    assert.deepEqual(first.candidate.body.schemaRetries, { [stage]: 1 });
    assert.deepEqual([first.pause, first.retryable, first.requiresConfirmation], [false, true, false]);
    const second = route(first.candidate, fail('CITATION_INVALID'));
    assert.equal(second.candidate.stage, 'failed');
    assert.equal(second.candidate.body.schemaRetries[stage], 2);
    assert.equal(second.retryable, false);
    const other = route(candidate(stage, { body: { ...c.body, schemaRetries: { another: 1 } } }), fail('CITATION_INVALID'));
    assert.deepEqual(other.candidate.body.schemaRetries, { another: 1, [stage]: 1 });
  }
});

test('unknown paid outcomes require confirmation without consuming a schema retry', () => {
  const c = candidate('analyze');
  c.body.schemaRetries = { analyze: 1 };
  const result = route(c, fail('MODEL_OUTCOME_UNKNOWN'));
  assert.equal(result.candidate.stage, 'unknown_outcome');
  assert.deepEqual(result.candidate.body.schemaRetries, { analyze: 1 });
  assert.deepEqual([result.pause, result.retryable, result.requiresConfirmation], [false, true, true]);
});

test('ordinary read errors permit manual retries, and quota or rate limits pause', () => {
  for (const code of ['YOUTUBE_UNAVAILABLE', 'YOUTUBE_RESPONSE', 'CHANNEL_NOT_FOUND', 'YOUTUBE_QUOTA', 'MODEL_RATE_LIMIT']) {
    const result = route(candidate('collect'), fail(code));
    assert.equal(result.candidate.stage, 'failed');
    assert.equal(result.candidate.body.errorCode, code);
    assert.deepEqual([result.pause, result.retryable, result.requiresConfirmation], [['YOUTUBE_QUOTA', 'MODEL_RATE_LIMIT'].includes(code), true, false]);
  }
});

test('call and tool budgets preserve evidence for human review without manufacturing verdicts', () => {
  for (const code of ['CANDIDATE_BUDGET', 'TOOL_LIMIT', 'BATCH_BUDGET']) {
    const c = candidate('research');
    delete c.body.assessment;
    const result = route(c, fail(code));
    assert.equal(result.candidate.stage, 'human');
    assert.ok(result.candidate.body.stopReason);
    assert.equal(Object.hasOwn(result.candidate.body, 'assessment'), false);
    assert.deepEqual([result.pause, result.retryable, result.requiresConfirmation], [code === 'BATCH_BUDGET', false, false]);
  }
});

test('failure messages only expose sanitized short typed errors, with generic fallback', () => {
  const safe = route(candidate(), fail('YOUTUBE_RESPONSE', 'Safe\nmessage\u0000 ' + 'x'.repeat(500)));
  assert.ok(safe.candidate.body.error.length <= 300);
  assert.ok(!/[\u0000-\u001f\u007f]/u.test(safe.candidate.body.error));
  for (const error of [new Error('secret-token-123'), { code: 'BATCH_BUDGET', message: 'secret-token-123' }, null]) {
    const result = route(candidate(), error);
    assert.equal(result.candidate.stage, 'failed');
    assert.ok(result.candidate.body.errorCode);
    assert.ok(!JSON.stringify(result).includes('secret-token-123'));
    assert.equal(result.pause, false);
  }
});

test('empty sanitized typed errors retain failure context and show a useful fallback', () => {
  for (const message of ['', ' \u0000\t\n\u007f ']) {
    const result = route(candidate('research'), fail('YOUTUBE_RESPONSE', message));
    assert.equal(result.candidate.body.error, '本步骤未完成，请稍后重试。');
    assert.equal(result.candidate.body.errorCode, 'YOUTUBE_RESPONSE');
    assert.equal(result.candidate.body.failedStage, 'research');
    assert.equal(result.candidate.stage, 'failed');
    assert.equal(result.retryable, true);
  }
});

test('review results reject every nonreview stage before routing', () => {
  for (const stage of [undefined,'collect','research','analyze','human','failed','unknown_outcome']) {
    assert.throws(() => afterReview({...candidate(),stage}, {action:'ready_for_human'}), error => error.code === 'INVALID_STAGE');
  }
  assert.throws(() => afterReview(null, {action:'ready_for_human'}), error => error.code === 'INVALID_STAGE');
});

test('successful review clears current errors but retains retry counts and evidence', () => {
  const c = candidate('review', {body:{failedStage:'analyze',errorCode:'MODEL_SCHEMA',error:'Old error',requiresConfirmation:true,retryable:true,schemaRetries:{analyze:1},evidence:{docs:[]},assessment:{verdict:'consider'}}});
  const before=structuredClone(c);
  const result=afterReview(c,{action:'ready_for_human',reason:'Checked',requests:[],evidence:[]});
  for(const key of ['failedStage','errorCode','error','requiresConfirmation','retryable'])assert.equal(Object.hasOwn(result.body,key),false);
  assert.deepEqual(result.body.schemaRetries,{analyze:1});assert.deepEqual(result.body.evidence,c.body.evidence);
  assert.equal(result.model_calls,7);assert.equal(result.stage,'human');assert.deepEqual(c,before);
});

test('truncation and schema errors share one retry without resetting paid calls',()=>{
 const first=route(candidate('analyze'),fail('MODEL_OUTPUT_TRUNCATED'));
 assert.equal(first.candidate.stage,'analyze');assert.equal(first.candidate.body.schemaRetries.analyze,1);
 const second=route(first.candidate,fail('MODEL_SCHEMA'));
 assert.equal(second.candidate.stage,'failed');assert.equal(second.retryable,false);assert.equal(second.candidate.body.schemaRetries.analyze,2);
});
