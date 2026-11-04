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
