import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, parseDurationSeconds } from '../public/shared/evaluator-math.mjs';

function video(views, index, extra = {}) {
  return {
    id: 'video-' + index,
    title: 'Video ' + index,
    publishedAt: new Date(Date.UTC(2026, 10, 30 - index)).toISOString(),
    duration: 'PT8M',
    views,
    ...extra,
  };
}

test('duration parsing and default eligibility exclude exactly three minutes and known live uploads', () => {
  assert.equal(parseDurationSeconds('PT3M'), 180);
  assert.equal(parseDurationSeconds('PT3M1S'), 181);
  assert.equal(parseDurationSeconds('P1DT1H2M3S'), 90123);
  assert.equal(parseDurationSeconds('PT'), null);
  const snapshot = { videos: [
    video(100, 0, { duration: 'PT3M' }),
    video(200, 1, { duration: 'PT3M1S' }),
    video(300, 2, { live: true }),
    video(400, 3, { duration: null }),
    video(null, 4),
    video(500, 5, { available: false }),
  ] };
  const report = evaluate(snapshot);
  assert.deepEqual(report.samples.map(row => row.id), ['video-1']);
  assert.deepEqual(report.filtered.map(row => row.reason), [
    'short_duration', 'live', 'missing_duration', 'missing_views', 'unavailable',
  ]);
  assert.deepEqual(report.reviewReasons.map(row => row.code), ['sample_shortfall', 'missing_data']);
  assert.deepEqual(evaluate(snapshot, { mode: 'all' }).samples.map(row => row.id), ['video-0', 'video-1']);
});

test('even median, P25 interpolation, CPM and quote ceiling share the same sample', () => {
  const snapshot = { videos: [20, 30, 40, 45, 50, 50, 60, 65, 70, 500].map((v, index) => video(v * 1000, index)) };
  const report = evaluate(snapshot, { quoteAmount: 500, targetCpm: 12 });
  assert.equal(report.sampleCount, 10);
  assert.equal(report.medianViews, 50000);
  assert.equal(report.meanViews, 93000);
  assert.equal(report.p25Views, 41250);
  assert.equal(report.estimatedCpm, 10);
  assert.equal(report.maxQuote, 600);
  assert.equal(report.samples.at(-1).outlier, true);
  assert.equal(evaluate({ videos: [10, 20, 30, 40].map(video) }).p25Views, 17.5);
});

test('manual exclusion recalculates the visible sample without backfilling it', () => {
  const snapshot = { videos: [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 30000].map(video).reverse() };
  const report = evaluate(snapshot, { excludedVideoIds: ['video-0'], quoteAmount: 6 });
  assert.equal(report.sampleCount, 9);
  assert.equal(report.medianViews, 600);
  assert.equal(report.estimatedCpm, 10);
  assert.equal(report.samples[0].included, false);
  assert.equal(report.samples.some(row => row.id === 'video-10'), false);
});

test('missing quote and missing or zero denominator suppress a price estimate without erasing zero views', () => {
  assert.equal(evaluate({ videos: [video(100, 0)] }).estimatedCpm, null);
  const free = evaluate({ videos: [video(100, 0)] }, { quoteAmount: 0 });
  assert.equal(free.estimatedCpm, 0);
  const zero = evaluate({ videos: [video(0, 0), video(null, 1)] }, { quoteAmount: 1, targetCpm: 2 });
  assert.equal(zero.sampleCount, 1);
  assert.equal(zero.medianViews, 0);
  assert.equal(zero.estimatedCpm, null);
  assert.equal(zero.maxQuote, null);
});
