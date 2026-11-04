import { z } from 'zod';

export class ScreeningError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ScreeningError';
    this.code = code;
    this.status = status;
  }
}

export const RUN_STATES = ['initializing','needs_plan','needs_confirmation','running','paused','batch_complete','complete','config_required'];
export const CANDIDATE_STAGES = ['collect','research','analyze','review','human','invalid','duplicate','expired','failed','unknown_outcome','attached'];
export const VERDICTS = ['priority','consider','not_fit','insufficient'];
export const REVIEW_ACTIONS = ['ready_for_human','request_evidence','revise_assessment'];
export const POLICY = Object.freeze({maxInputs:1000,batchSize:20,initialVideos:10,expandedVideos:20,maxRework:2,maxCandidateCalls:12,maxBatchCalls:242,modelTimeoutMs:30000,youtubeTimeoutMs:12000,leaseMs:180000,maxOutputTokens:2000,maxInputChars:64000,evidenceTtlMs:7*24*60*60*1000});

export const Citation = z.object({
  source_id: z.string().min(1).max(100),
  quote: z.string().min(8).max(300),
}).strict();

export const Rubric = z.object({
  product: z.string().min(1).max(1000),
  content_goal: z.string().min(1).max(1000),
  target_markets: z.array(z.string().max(80)).max(20),
  target_languages: z.array(z.string().max(80)).max(20),
  explicit_requirements: z.array(z.string().max(300)).max(20),
  unknowns: z.array(z.string().max(300)).max(20),
}).strict();

export const ResearchResult = z.object({
  notes: z.array(z.string().max(300)).max(8),
  missing: z.array(z.string().max(300)).max(12),
}).strict();

export const AnalystResult = z.object({
  verdict: z.enum(['priority', 'consider', 'not_fit', 'insufficient']),
  reason: z.string().min(1).max(600),
  evidence: z.array(Citation).max(8),
  missing: z.array(z.string().max(300)).max(12),
}).strict();

export const ReviewResult = z.object({
  action: z.enum(['ready_for_human', 'request_evidence', 'revise_assessment']),
  reason: z.string().min(1).max(600),
  requests: z.array(z.string().max(300)).max(4),
  evidence: z.array(Citation).max(8),
}).strict();
