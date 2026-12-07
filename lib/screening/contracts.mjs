import { z } from 'zod';

export class ScreeningError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ScreeningError';
    this.code = code;
    this.status = status;
  }
}

export const RUN_STATES = Object.freeze(['initializing','needs_plan','needs_confirmation','running','paused','batch_complete','complete','config_required','discovering']);
export const CANDIDATE_STAGES = Object.freeze(['collect','research','analyze','review','human','invalid','duplicate','expired','failed','unknown_outcome','attached']);
export const VERDICTS = Object.freeze(['priority','consider','not_fit','insufficient']);
export const REVIEW_ACTIONS = Object.freeze(['ready_for_human','request_evidence','revise_assessment']);

// Shared runtime errors retain their existing values. Business-specific codes remain valid.
export const ERROR_CODES = Object.freeze({
  INVALID_STAGE: 'INVALID_STAGE',
  INVALID_REVIEW_ACTION: 'INVALID_REVIEW_ACTION',
  SCREENING_FAILED: 'SCREENING_FAILED',
  MODEL_SCHEMA: 'MODEL_SCHEMA',
  CITATION_INVALID: 'CITATION_INVALID',
  MODEL_OUTCOME_UNKNOWN: 'MODEL_OUTCOME_UNKNOWN',
  CANDIDATE_BUDGET: 'CANDIDATE_BUDGET',
  TOOL_LIMIT: 'TOOL_LIMIT',
  BATCH_BUDGET: 'BATCH_BUDGET',
  YOUTUBE_QUOTA: 'YOUTUBE_QUOTA',
  MODEL_RATE_LIMIT: 'MODEL_RATE_LIMIT',
  YOUTUBE_INVALID_COUNT: 'YOUTUBE_INVALID_COUNT',
  YOUTUBE_NOT_CONFIGURED: 'YOUTUBE_NOT_CONFIGURED',
  YOUTUBE_RESPONSE: 'YOUTUBE_RESPONSE',
  YOUTUBE_UNAVAILABLE: 'YOUTUBE_UNAVAILABLE',
  YOUTUBE_REDIRECT: 'YOUTUBE_REDIRECT',
  CHANNEL_NOT_FOUND: 'CHANNEL_NOT_FOUND',
  YOUTUBE_INVALID_REFERENCE: 'YOUTUBE_INVALID_REFERENCE',
  MODEL_NOT_CONFIGURED: 'MODEL_NOT_CONFIGURED',
  MODEL_INPUT_LIMIT: 'MODEL_INPUT_LIMIT',
  MODEL_REJECTED: 'MODEL_REJECTED',
  MODEL_INVALID_RESPONSE: 'MODEL_INVALID_RESPONSE',
  ROLE_NOT_ALLOWED: 'ROLE_NOT_ALLOWED',
  TOOL_NOT_ALLOWED: 'TOOL_NOT_ALLOWED',
  TOOL_ARGUMENTS: 'TOOL_ARGUMENTS',
  ROLE_INCOMPLETE: 'ROLE_INCOMPLETE',
  EVIDENCE_INVALID: 'EVIDENCE_INVALID',
  YOUTUBE_TIMEOUT: 'YOUTUBE_TIMEOUT',
  MODEL_INVALID_INPUT: 'MODEL_INVALID_INPUT',
  MODEL_OUTPUT_TRUNCATED: 'MODEL_OUTPUT_TRUNCATED',
  MODEL_AUTH_ERROR: 'MODEL_AUTH_ERROR',
  YOUTUBE_INVALID_SEARCH_QUERY: 'YOUTUBE_INVALID_SEARCH_QUERY',
  YOUTUBE_INVALID_CHANNEL_IDS: 'YOUTUBE_INVALID_CHANNEL_IDS',
  ROLE_VARIANT_NOT_ALLOWED: 'ROLE_VARIANT_NOT_ALLOWED',
  SEARCH_BUDGET: 'SEARCH_BUDGET',
  DISCOVERY_ACTION_REQUIRED: 'DISCOVERY_ACTION_REQUIRED',
  DISCOVERY_OUTCOME_UNKNOWN: 'DISCOVERY_OUTCOME_UNKNOWN',
  DISCOVERY_INVALID_RESULT: 'DISCOVERY_INVALID_RESULT',
  CRM_IDENTITY_LIMIT: 'CRM_IDENTITY_LIMIT',
  CRM_IDENTITY_UNAVAILABLE: 'CRM_IDENTITY_UNAVAILABLE',
  CONNECTION_CHANGED: 'CONNECTION_CHANGED',
  NOT_CONNECTED: 'NOT_CONNECTED',
  OWNER_MISMATCH: 'OWNER_MISMATCH',
});

export const MODEL_FINISH_REASONS = Object.freeze(['stop','length','tool_calls','content_filter','insufficient_system_resource','aborted']);

export const POLICY = Object.freeze({maxInputs:1000,batchSize:20,initialVideos:10,expandedVideos:20,maxRework:2,maxCandidateCalls:12,maxBatchCalls:242,modelTimeoutMs:30000,youtubeTimeoutMs:12000,leaseMs:180000,maxOutputTokens:2000,maxInputChars:64000,evidenceTtlMs:7*24*60*60*1000,maxSearchCalls:5,maxDiscoverCandidates:50,youtubeListLimit:50,defaultDiscoverTarget:20,maxCrmIdentityBytes:524288});

export const CONTRACT_LIMITS = Object.freeze({
  sourceIdChars: 100, quoteMinChars: 8, quoteMaxChars: 300, citations: 8,
  rubricTextChars: 1000, scopeItems: 20, scopeChars: 80,
  requirementItems: 20, itemChars: 300, notes: 8, missing: 12,
  reasonChars: 600, reviewRequests: 4,
  searchQueryChars: 120, searchRationaleChars: 600,
  searchMinDays: 30, searchMaxDays: 365, searchDefaultDays: 180,
});
export const nonEmptyString = max => z.string().trim().min(1).max(max);
const hasText = value => value.trim().length > 0;

export const Citation = z.object({
  source_id: z.string().min(1).max(CONTRACT_LIMITS.sourceIdChars).refine(hasText),
  quote: z.string().min(CONTRACT_LIMITS.quoteMinChars).max(CONTRACT_LIMITS.quoteMaxChars).refine(hasText),
}).strict();

// Optional for legacy tasks. Only explicit, operator-confirmed values execute filters.
export const HardFilters = z.object({
  min_subscribers: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  max_subscribers: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  min_average_views: z.number().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  declared_countries: z.array(z.string().trim().toUpperCase().refine(value => SEARCH_REGION_CODES.includes(value))).min(1).max(20).optional(),
}).strict().superRefine((value,context) => {
  if (value.min_subscribers !== undefined && value.max_subscribers !== undefined && value.min_subscribers > value.max_subscribers) {
    context.addIssue({code:'custom',path:['max_subscribers'],message:'订阅数上限不能低于下限。'});
  }
});

export const Rubric = z.object({
  product: nonEmptyString(CONTRACT_LIMITS.rubricTextChars),
  content_goal: nonEmptyString(CONTRACT_LIMITS.rubricTextChars),
  target_markets: z.array(nonEmptyString(CONTRACT_LIMITS.scopeChars)).max(CONTRACT_LIMITS.scopeItems),
  target_languages: z.array(nonEmptyString(CONTRACT_LIMITS.scopeChars)).max(CONTRACT_LIMITS.scopeItems),
  explicit_requirements: z.array(nonEmptyString(CONTRACT_LIMITS.itemChars)).max(CONTRACT_LIMITS.requirementItems),
  unknowns: z.array(nonEmptyString(CONTRACT_LIMITS.itemChars)).max(CONTRACT_LIMITS.requirementItems),
  hard_filters: HardFilters.optional(),
}).strict();

// ISO alpha-2 values, not creator/audience location or spoken-language evidence.
// Language source: https://www.loc.gov/standards/iso639-2/php/code_list.php
// Region source: https://www.iso.org/iso-3166-country-codes.html
// YouTube requires script-specific Chinese: https://developers.google.com/youtube/v3/docs/search/list
export const SEARCH_LANGUAGE_CODES = Object.freeze((
  'aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br bs ca ce ch co cr cs cu cv cy da de dv dz ee el en eo es et eu fa ff fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ia id ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku kv kw ky la lb lg li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my na nb nd ne ng nl nn no nr nv ny oc oj om or os pa pi pl ps pt qu rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st su sv sw ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo za zu'
).split(' ').concat(['zh-Hans','zh-Hant']));
export const SEARCH_REGION_CODES = Object.freeze((
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' '));

const optionalLanguage = z.string().trim().transform(value => {
  const lower = value.toLowerCase();
  return lower === 'zh-hans' ? 'zh-Hans' : lower === 'zh-hant' ? 'zh-Hant' : lower;
}).pipe(z.union([z.literal(''),z.enum(SEARCH_LANGUAGE_CODES)])).optional();
const optionalRegion = z.string().trim().toUpperCase().pipe(z.union([z.literal(''),z.enum(SEARCH_REGION_CODES)])).optional();

export const SearchQuery = z.object({
  q: nonEmptyString(CONTRACT_LIMITS.searchQueryChars),
  relevanceLanguage: optionalLanguage,
  regionCode: optionalRegion,
  publishedDays: z.number().int().min(CONTRACT_LIMITS.searchMinDays).max(CONTRACT_LIMITS.searchMaxDays).default(CONTRACT_LIMITS.searchDefaultDays),
}).strict().transform(({q,relevanceLanguage,regionCode,publishedDays}) => ({
  q, ...(relevanceLanguage ? {relevanceLanguage} : {}), ...(regionCode ? {regionCode} : {}), publishedDays,
}));

export const SearchPlan = z.object({
  queries: z.array(SearchQuery).min(1).max(POLICY.maxSearchCalls),
  rationale: nonEmptyString(CONTRACT_LIMITS.searchRationaleChars),
}).strict().superRefine((plan,context) => {
  const seen = new Set();
  plan.queries.forEach((query,index) => {
    const key = JSON.stringify(query);
    if (seen.has(key)) context.addIssue({code:'custom',path:['queries',index],message:'请删除重复的检索条件。'});
    seen.add(key);
  });
});

export const DiscoveryPlan = z.object({rubric:Rubric,searchPlan:SearchPlan}).strict();
// New model plans must explicitly address executable gates. Legacy confirmations
// still accept the original Rubric and never gain inferred filters retroactively.
export const PlannedDiscoveryPlan = DiscoveryPlan.extend({rubric:Rubric.required({hard_filters:true})});
export const DiscoveryTargetCount = z.number().int().min(1).max(POLICY.maxDiscoverCandidates).default(POLICY.defaultDiscoverTarget);

export const ResearchResult = z.object({
  notes: z.array(nonEmptyString(CONTRACT_LIMITS.itemChars)).max(CONTRACT_LIMITS.notes),
  missing: z.array(nonEmptyString(CONTRACT_LIMITS.itemChars)).max(CONTRACT_LIMITS.missing),
}).strict();

export const AnalystResult = z.object({
  verdict: z.enum(VERDICTS),
  reason: nonEmptyString(CONTRACT_LIMITS.reasonChars),
  evidence: z.array(Citation).max(CONTRACT_LIMITS.citations),
  missing: z.array(nonEmptyString(CONTRACT_LIMITS.itemChars)).max(CONTRACT_LIMITS.missing),
}).strict();

export const ReviewResult = z.object({
  action: z.enum(REVIEW_ACTIONS),
  reason: nonEmptyString(CONTRACT_LIMITS.reasonChars),
  requests: z.array(nonEmptyString(CONTRACT_LIMITS.itemChars)).max(CONTRACT_LIMITS.reviewRequests),
  evidence: z.array(Citation).max(CONTRACT_LIMITS.citations),
}).strict().superRefine((value, context) => {
  if (value.action === 'request_evidence' && value.requests.length === 0) {
    context.addIssue({code:'custom',path:['requests'],message:'补查必须说明具体资料请求。'});
  }
});
