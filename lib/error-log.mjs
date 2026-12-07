import { ERROR_CODES } from './screening/contracts.mjs';

const ALLOWED_SCOPES = new Set(['crm_http', 'mail_http', 'screening', 'backup_http', 'nox_http', 'evaluator_http', 'integrations_http']);

const SCREENING_ACTIONS = [
  'status', 'list', 'get', 'create', 'compare',
  'confirm_discovery', 'resolve_discovery', 'confirm_brief',
  'pause', 'resume', 'next_batch', 'retry', 'decide',
  'plan', 'advance', 'attach',
];

const ALLOWED_ACTIONS = new Set([
  'state', 'activities', 'project.activities', 'audit',
  'export', 'export.csv_audit', 'member.save', 'project.save',
  'creator.save', 'creator.block', 'creator.delete', 'evaluator.save',
  'link.save', 'link.archive', 'link.restore',
  'activity.create', 'import',
  ...SCREENING_ACTIONS,
  ...SCREENING_ACTIONS.map(name => `screening.${name}`),
]);

const ALLOWED_OPERATIONS = new Set([
  'status', 'messages', 'drafts', 'attachment', 'callback',
  'connect', 'sync', 'disconnect', 'handled',
  'draft-save', 'draft-send', 'draft-delete',
  'search', 'profile', 'plan', 'lookalikes',
]);

const ALLOWED_STAGES = new Set([
  'plan', 'attach', 'collect', 'research', 'analyze', 'review',
  'discover:search', 'discover:hydrate', 'discover:precheck', 'discover:enqueue',
]);

const ALLOWED_ERROR_NAMES = new Set([
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
  'URIError', 'EvalError', 'AggregateError', 'AbortError', 'TimeoutError',
  'DOMException', 'CrmError', 'GmailError', 'ScreeningError', 'NoxError',
]);

const ALLOWED_ERROR_CODES = new Set([
  ...Object.values(ERROR_CODES),
  'send_unknown', 'send_failed', 'reauthorize', 'sync_failed',
  'network_error', 'rate_limited', 'provider_error', 'provider_forbidden',
  'provider_redirect', 'provider_configuration', 'message_too_large',
  'SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_CONSTRAINT', 'SQLITE_ERROR',
  'ABORT_ERR', 'ERR_INVALID_STATE',
  'UPSTREAM_UNAVAILABLE', 'UPSTREAM_ERROR', 'INVALID_RESPONSE', 'NOT_CONFIGURED',
]);

// Accept only Cloudflare Ray IDs or RFC 4122 UUIDs issued by platform/server code,
// never arbitrary client-supplied tokens (such as API-key-shaped strings).
const CF_RAY_RE = /^[0-9a-f]{16}(?:-[A-Z]{3})?$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function pickAllowed(value, allowlist) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return allowlist.has(trimmed) ? trimmed : undefined;
}

export function trustedRequestId(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return CF_RAY_RE.test(trimmed) || UUID_RE.test(trimmed) ? trimmed : undefined;
}

// Emit only strictly allowlisted operational enums and trusted platform/server IDs —
// never raw error.message, client-supplied free-form identifiers, secrets, or stacks.
export function operationalErrorEntry({ scope, action, operation, stage, requestId, status, errorCode } = {}, error) {
  const safeScope = pickAllowed(scope, ALLOWED_SCOPES) || 'unknown';
  const safeAction = pickAllowed(action, ALLOWED_ACTIONS);
  const safeOperation = pickAllowed(operation, ALLOWED_OPERATIONS);
  const safeStage = pickAllowed(stage, ALLOWED_STAGES);
  const safeRequestId = trustedRequestId(requestId);
  const rawCode = errorCode ?? (typeof error?.code === 'string' ? error.code : undefined);
  const safeCode = pickAllowed(rawCode, ALLOWED_ERROR_CODES);
  const safeName = pickAllowed(error instanceof Error ? error.name : undefined, ALLOWED_ERROR_NAMES) || 'UnknownError';
  return {
    scope: safeScope,
    ...(safeAction ? { action: safeAction } : {}),
    ...(safeOperation ? { operation: safeOperation } : {}),
    ...(safeStage ? { stage: safeStage } : {}),
    ...(safeRequestId ? { requestId: safeRequestId } : {}),
    ...(Number.isInteger(status) && status >= 400 && status <= 599 ? { status } : {}),
    errorName: safeName,
    ...(safeCode ? { errorCode: safeCode } : {}),
  };
}

export function logOperationalError(context, error, logger = console.error) {
  try {
    logger('Operational error', operationalErrorEntry(context, error));
  } catch {
    // Logging must never mask the primary error response.
  }
}
