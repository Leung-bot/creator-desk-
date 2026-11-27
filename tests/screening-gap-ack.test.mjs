import test from 'node:test';
import assert from 'node:assert/strict';
import { operate } from '../lib/crm.mjs';
import { readRun } from '../lib/screening/store.mjs';
import { needsGapAcknowledgement } from '../public/screening-results.mjs';
import { withScreeningDb } from './helpers/d1.mjs';
import { seedReadyCandidate } from './helpers/screening-ready.mjs';

async function readyWith(ctx, { research = [], assessment = [], requests = [], verdict = 'priority', action = 'ready_for_human', stopReason } = {}) {
  const ready = await seedReadyCandidate(ctx.db, ctx.actor, ctx.project), body = ready.candidate.body;
  body.research = { missing: research };
  body.assessment = { ...body.assessment, verdict, missing: assessment };
  body.review = { action, requests };
  if (stopReason) body.stopReason = stopReason;
  ctx.sqlite.prepare('UPDATE screening_candidates SET body_json=? WHERE id=?').run(JSON.stringify(body), ready.candidate.id);
  const run = await readRun(ctx.db, ready.run.id);
  return { run, candidate: run.candidates[0] };
}
const input = ready => ({ run_id: ready.run.id, version: ready.run.version, candidate_id: ready.candidate.id, candidate_version: ready.candidate.version, note: 'I reviewed the saved evidence and gaps.' });
const attach = (ctx, value) => operate(ctx.db, ctx.actor, 'screening.attach', value, { fetcher() { throw Error('Unexpected network'); } });
function snapshot(ctx, ready) {
  return {
    run: ctx.sqlite.prepare('SELECT * FROM screening_runs WHERE id=?').get(ready.run.id),
    candidate: ctx.sqlite.prepare('SELECT * FROM screening_candidates WHERE id=?').get(ready.candidate.id),
    counts: ['crm_creators', 'crm_creator_identities', 'crm_links', 'crm_activities', 'crm_audit', 'screening_events'].map(table => ctx.sqlite.prepare(`SELECT count(*) n FROM ${table}`).get().n),
  };
}

for (const [label, gaps] of [['research.missing', { research: ['Country not verified'] }], ['assessment.missing', { assessment: ['Audience geography'] }], ['review.requests', { requests: ['Review one additional video'] }]]) {
  test(`${label} requires strict acknowledgement before any CRM write or lease claim`, () => withScreeningDb(async ctx => {
    const ready = await readyWith(ctx, gaps), value = input(ready), before = snapshot(ctx, ready);
    assert.equal(needsGapAcknowledgement(ready.candidate), true, 'UI and backend must require the same approval');
    for (const acknowledge_gaps of [undefined, false, null, 0, 1, 'true']) {
      await assert.rejects(attach(ctx, { ...value, acknowledge_gaps }), error => error.code === 'ACKNOWLEDGE_GAPS' && error.status === 422);
      assert.deepEqual(snapshot(ctx, ready), before);
    }
    const saved = await attach(ctx, { ...value, acknowledge_gaps: true });
    assert.ok(saved.link_id);
    const approved = await readRun(ctx.db, ready.run.id);
    assert.equal(approved.candidates[0].body.humanDecision.acknowledge_gaps, true);
    assert.deepEqual(await attach(ctx, { ...value, acknowledge_gaps: false }), saved, 'Replay preserves an already recorded human decision');
    assert.equal((await readRun(ctx.db, ready.run.id)).candidates[0].body.humanDecision.acknowledge_gaps, true);
  }));
}

test('empty or whitespace-only gap entries do not create an acknowledgement requirement', () => withScreeningDb(async ctx => {
  const ready = await readyWith(ctx, { research: [' ', '\n\t', null], assessment: [], requests: [null, 42, {}, '  '] });
  assert.equal(needsGapAcknowledgement(ready.candidate), false);
  const saved = await attach(ctx, input(ready));
  assert.ok(saved.link_id);
  assert.equal((await readRun(ctx.db, ready.run.id)).candidates[0].body.humanDecision.acknowledge_gaps, false);
}));

test('meaningful gaps remain blocking even when surrounded by whitespace and invalid entries', () => withScreeningDb(async ctx => {
  const ready = await readyWith(ctx, { research: [null, ' ', '  Missing recent content  ', 0] });
  assert.equal(needsGapAcknowledgement(ready.candidate), true);
  await assert.rejects(attach(ctx, input(ready)), error => error.code === 'ACKNOWLEDGE_GAPS');
}));

for (const condition of [{ verdict: 'insufficient' }, { verdict: 'not_fit' }, { action: 'request_evidence' }, { stopReason: 'Model budget ended' }]) {
  test(`existing unfinished-review restrictions still require acknowledgement: ${JSON.stringify(condition)}`, () => withScreeningDb(async ctx => {
    const ready = await readyWith(ctx, condition);
    assert.equal(needsGapAcknowledgement(ready.candidate), true);
    await assert.rejects(attach(ctx, input(ready)), error => error.code === 'ACKNOWLEDGE_GAPS');
    assert.ok((await attach(ctx, { ...input(ready), acknowledge_gaps: true })).link_id);
  }));
}
