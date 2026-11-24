import { ERROR_CODES, POLICY, ScreeningError, VERDICTS } from './contracts.mjs';
import { summarizeViews } from './facts.mjs';

const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

// Server facts decide numerical gates. A missing value is unknown, never zero.
// The confirmed mean always uses the initial ten uploads; later expansion is diagnostic.
export function evaluateHardFilters(filters = {}, channel = {}, videos) {
  const checks = [];
  const check = (key,actual,expected,passes) => checks.push({key,actual,expected,status:actual === null ? 'unknown' : passes(actual) ? 'pass' : 'fail'});
  if (filters.min_subscribers !== undefined) check('min_subscribers',number(channel.subscribers),filters.min_subscribers,value => value >= filters.min_subscribers);
  if (filters.max_subscribers !== undefined) check('max_subscribers',number(channel.subscribers),filters.max_subscribers,value => value <= filters.max_subscribers);
  if (filters.declared_countries?.length) check('declared_countries',channel.declaredCountry || null,filters.declared_countries,value => filters.declared_countries.includes(value));
  if (filters.min_average_views !== undefined && videos !== undefined) {
    const views = summarizeViews(videos.slice(0,POLICY.initialVideos).map(video => video.views));
    check('min_average_views',views.sampleSize === POLICY.initialVideos ? views.mean : null,filters.min_average_views,value => value >= filters.min_average_views);
  }
  return {status:checks.some(row => row.status === 'fail') ? 'fail' : checks.some(row => row.status === 'unknown') ? 'unknown' : 'pass',checks};
}

export function roleCriteria(run, body) {
  const initial = body.initialSnapshot || body;
  return {
    allowed_verdicts: VERDICTS,
    hard_filters: run.rubric?.hard_filters || {},
    hard_filter_result: evaluateHardFilters(run.rubric?.hard_filters,initial.channel,initial.videos || []),
    mean_sample_policy: `Initial ${POLICY.initialVideos} public uploads, valid view counts only; mixed formats included. Expanded samples do not replace this gate.`,
    country_policy: 'declared_countries checks only the channel API declaredCountry, not residence, nationality or audience geography.',
    unknowns_policy: 'Unknown fields are informational unless the confirmed rubric explicitly makes them required. Do not add budget, brand, contacts, audience share, spoken language or Shorts verification as new gates.',
  };
}

// Do not silently rewrite a model verdict. Invalid positive results take the
// existing bounded schema retry path and remain inspectable in the event log.
export function assertAssessmentCriteria(assessment,contract) {
  if(['priority','consider'].includes(assessment.verdict) && contract.hard_filter_result.status !== 'pass') {
    throw new ScreeningError(ERROR_CODES.MODEL_SCHEMA,'分析结论与已确认的硬条件核验结果冲突。',502);
  }
}
