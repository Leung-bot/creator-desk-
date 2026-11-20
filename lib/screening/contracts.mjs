import { z } from 'zod';

export class ScreeningError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ScreeningError';
    this.code = code;
    this.status = status;
  }
}

export const RUN_STATES = Object.freeze(['initializing','needs_plan','needs_confirmation','running','paused','batch_complete','complete','config_required']);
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
});

export const MODEL_FINISH_REASONS = Object.freeze(['stop','length','tool_calls','content_filter','insufficient_system_resource','aborted']);

export const POLICY = Object.freeze({maxInputs:1000,batchSize:20,initialVideos:10,expandedVideos:20,maxRework:2,maxCandidateCalls:12,maxBatchCalls:242,modelTimeoutMs:30000,youtubeTimeoutMs:12000,leaseMs:180000,maxOutputTokens:2000,maxInputChars:64000,evidenceTtlMs:7*24*60*60*1000});

export const CONTRACT_LIMITS = Object.freeze({
  sourceIdChars: 100, quoteMinChars: 8, quoteMaxChars: 300, citations: 8,
  rubricTextChars: 1000, scopeItems: 20, scopeChars: 80,
  requirementItems: 20, itemChars: 300, notes: 8, missing: 12,
  reasonChars: 600, reviewRequests: 4,
});
export const nonEmptyString = max => z.string().trim().min(1).max(max);
const hasText = value => value.trim().length > 0;

export const Citation = z.object({
  source_id: z.string().min(1).max(CONTRACT_LIMITS.sourceIdChars).refine(hasText),
  quote: z.string().min(CONTRACT_LIMITS.quoteMinChars).max(CONTRACT_LIMITS.quoteMaxChars).refine(hasText),
}).strict();

export const Rubric = z.object({
  product: nonEmptyString(CONTRACT_LIMITS.rubricTextChars),
  content_goal: nonEmptyString(CONTRACT_LIMITS.rubricTextChars),
  target_markets: z.array(nonEmptyString(CONTRACT_LIMITS.scopeChars)).max(CONTRACT_LIMITS.scopeItems),
  target_languages: z.array(nonEmptyString(CONTRACT_LIMITS.scopeChars)).max(CONTRACT_LIMITS.scopeItems),
  explicit_requirements: z.array(nonEmptyString(CONTRACT_LIMITS.itemChars)).max(CONTRACT_LIMITS.requirementItems),
  unknowns: z.array(nonEmptyString(CONTRACT_LIMITS.itemChars)).max(CONTRACT_LIMITS.requirementItems),
}).strict();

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
