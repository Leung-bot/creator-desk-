import { sql } from 'drizzle-orm';
import { foreignKey, integer, primaryKey, sqliteTable, text, uniqueIndex, index } from 'drizzle-orm/sqlite-core';
export const members = sqliteTable('crm_members', {
  id: text('id').primaryKey(), email: text('email').notNull(), userId: text('user_id'), name: text('name').notNull(),
  role: text('role').notNull().default('member'), active: integer('active').notNull().default(1), createdAt: text('created_at').notNull(),
  apiVerificationAfter: integer('api_verification_after').notNull().default(0)
}, t => [uniqueIndex('crm_member_email').on(t.email), uniqueIndex('crm_member_user').on(t.userId)]);
export const projects = sqliteTable('crm_projects', {
  id: text('id').primaryKey(), name: text('name').notNull(), client: text('client').notNull().default(''), brief: text('brief').notNull().default(''),
  ownerId: text('owner_id').notNull().references(()=>members.id), status: text('status').notNull().default('进行中'),
  createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(), version: integer('version').notNull().default(1)
});
export const creators = sqliteTable('crm_creators', {
  id: text('id').primaryKey(), name: text('name').notNull(), platform: text('platform').notNull(), handle: text('handle').notNull().default(''),
  profileUrl: text('profile_url').notNull().default(''), email: text('email').notNull().default(''), country: text('country').notNull().default(''),
  niche: text('niche').notNull().default(''), followers: text('followers').notNull().default(''), source: text('source').notNull().default(''),
  ownerId: text('owner_id').notNull().references(()=>members.id), doNotContact: integer('do_not_contact').notNull().default(0),
  refusalReason: text('refusal_reason').notNull().default(''), note: text('note').notNull().default(''),
  createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(), version: integer('version').notNull().default(1)
},t=>[index('crm_creator_email').on(t.email),uniqueIndex('crm_creator_account').on(t.platform,t.handle).where(sql`${t.handle} <> ''`),uniqueIndex('crm_creator_profile').on(t.profileUrl).where(sql`${t.profileUrl} <> ''`),uniqueIndex('crm_creator_unique_email').on(t.email).where(sql`${t.email} <> ''`)]);
export const creatorIdentities = sqliteTable('crm_creator_identities', {
  identityKey: text('identity_key').notNull(),
  creatorId: text('creator_id').notNull().references(() => creators.id, { onDelete: 'cascade' }),
}, t => [
  primaryKey({ columns: [t.identityKey, t.creatorId] }),
  index('crm_creator_identity_creator').on(t.creatorId),
]);
export const links = sqliteTable('crm_links', {
  id:text('id').primaryKey(),creatorId:text('creator_id').notNull().references(()=>creators.id),projectId:text('project_id').notNull().references(()=>projects.id),
  ownerId:text('owner_id').notNull().references(()=>members.id),status:text('status').notNull().default('待联系'),quote:text('quote').notNull().default(''),currency:text('currency').notNull().default('USD'),
  nextFollowup:text('next_followup').notNull().default(''),note:text('note').notNull().default(''),archivedAt:text('archived_at'),createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull(),version:integer('version').notNull().default(1)
},t=>[uniqueIndex('crm_creator_project').on(t.creatorId,t.projectId),index('crm_followup').on(t.nextFollowup),index('crm_link_project').on(t.projectId,t.archivedAt)]);
export const activities = sqliteTable('crm_activities', {
  id:text('id').primaryKey(),creatorId:text('creator_id').notNull().references(()=>creators.id),projectId:text('project_id').references(()=>projects.id),
  actorId:text('actor_id').notNull().references(()=>members.id),kind:text('kind').notNull(),subject:text('subject').notNull().default(''),body:text('body').notNull(),occurredAt:text('occurred_at').notNull(),createdAt:text('created_at').notNull(),
  source:text('source').notNull().default('manual'),externalId:text('external_id')
},t=>[index('crm_activity_creator').on(t.creatorId,t.occurredAt),index('crm_activity_project').on(t.projectId,t.occurredAt),uniqueIndex('crm_external_message').on(t.source,t.externalId)]);
export const audit = sqliteTable('crm_audit', {
  id:text('id').primaryKey(),actorId:text('actor_id').notNull(),action:text('action').notNull(),entityType:text('entity_type').notNull(),entityId:text('entity_id').notNull(),summary:text('summary').notNull(),createdAt:text('created_at').notNull()
},t=>[index('crm_audit_time').on(t.createdAt)]);
export const mailboxes = sqliteTable('crm_mailboxes', {
  id:text('id').primaryKey(), ownerId:text('owner_id').notNull().references(()=>members.id), provider:text('provider').notNull().default('gmail'),
  email:text('email').notNull(), tokenCipher:text('token_cipher').notNull(), scopes:text('scopes').notNull(), status:text('status').notNull().default('connected'),
  lastSync:text('last_sync'), syncCursor:text('sync_cursor'), syncLock:text('sync_lock'), syncLockUntil:integer('sync_lock_until').notNull().default(0),
  lastError:text('last_error').notNull().default(''), createdAt:text('created_at').notNull(), updatedAt:text('updated_at').notNull()
},t=>[uniqueIndex('crm_mailbox_owner_provider').on(t.ownerId,t.provider),uniqueIndex('crm_mailbox_account').on(t.provider,t.email)]);
export const mailOAuthStates = sqliteTable('crm_mail_oauth_states', {
  stateHash:text('state_hash').primaryKey(), ownerId:text('owner_id').notNull().references(()=>members.id), verifierCipher:text('verifier_cipher').notNull(),
  scopes:text('scopes').notNull(), expiresAt:integer('expires_at').notNull()
});
export const mailMessages = sqliteTable('crm_mail_messages', {
  id:text('id').primaryKey(), mailboxId:text('mailbox_id').notNull().references(()=>mailboxes.id,{onDelete:'cascade'}),
  creatorId:text('creator_id').notNull().references(()=>creators.id,{onDelete:'cascade'}), providerId:text('provider_id').notNull(),threadId:text('thread_id').notNull(),
  kind:text('kind').notNull(), payloadCipher:text('payload_cipher').notNull(), occurredAt:text('occurred_at').notNull(), handledAt:text('handled_at'), createdAt:text('created_at').notNull()
},t=>[uniqueIndex('crm_mail_message_unique').on(t.mailboxId,t.providerId,t.creatorId),index('crm_mail_message_time').on(t.mailboxId,t.occurredAt)]);
export const mailDrafts = sqliteTable('crm_mail_drafts', {
  id:text('id').primaryKey(), mailboxId:text('mailbox_id').notNull().references(()=>mailboxes.id,{onDelete:'cascade'}),
  creatorId:text('creator_id').notNull().references(()=>creators.id,{onDelete:'cascade'}), projectId:text('project_id').references(()=>projects.id),
  replyId:text('reply_id').references(()=>mailMessages.id,{onDelete:'set null'}), payloadCipher:text('payload_cipher').notNull(),status:text('status').notNull().default('draft'),
  externalId:text('external_id'),lastError:text('last_error').notNull().default(''),version:integer('version').notNull().default(1),createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull()
},t=>[index('crm_mail_draft_box').on(t.mailboxId,t.updatedAt)]);

export const screeningRuns = sqliteTable('screening_runs', {
  id:text('id').primaryKey(), projectId:text('project_id').notNull().references(()=>projects.id), ownerId:text('owner_id').notNull().references(()=>members.id),
  requestId:text('request_id').notNull(), mode:text('mode').notNull(), status:text('status').notNull(), brief:text('brief').notNull(),
  rubricJson:text('rubric_json'), rubricVersion:integer('rubric_version').notNull().default(1), settingsJson:text('settings_json').notNull().default('{}'),
  manifestJson:text('manifest_json').notNull(), inputErrorsJson:text('input_errors_json').notNull(), inputCount:integer('input_count').notNull(),
  activeUntil:integer('active_until').notNull().default(20), batchCalls:integer('batch_calls').notNull().default(0), reservedCalls:integer('reserved_calls').notNull().default(0), plannerCalls:integer('planner_calls').notNull().default(0),
  leaseToken:text('lease_token'), leaseUntil:integer('lease_until').notNull().default(0), leaseStage:text('lease_stage'), leaseModelReserved:integer('lease_model_reserved').notNull().default(0),
  version:integer('version').notNull().default(1), createdAt:text('created_at').notNull(), updatedAt:text('updated_at').notNull()
}, t=>[uniqueIndex('screening_request').on(t.ownerId,t.requestId),index('screening_run_project').on(t.projectId,t.createdAt)]);
export const screeningCandidates = sqliteTable('screening_candidates', {
  id:text('id').primaryKey(),runId:text('run_id').notNull().references(()=>screeningRuns.id),position:integer('position').notNull(),inputKey:text('input_key').notNull(),channelId:text('channel_id'),
  stage:text('stage').notNull(),bodyJson:text('body_json').notNull(),rework:integer('rework').notNull().default(0),modelCalls:integer('model_calls').notNull().default(0),
  version:integer('version').notNull().default(1),createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull()
},t=>[uniqueIndex('screening_input').on(t.runId,t.inputKey),uniqueIndex('screening_channel').on(t.runId,t.channelId).where(sql`${t.channelId} IS NOT NULL`),index('screening_position').on(t.runId,t.position)]);
export const screeningEvents = sqliteTable('screening_events', {
  id:text('id').primaryKey(),runId:text('run_id').notNull().references(()=>screeningRuns.id),candidateId:text('candidate_id'),actorId:text('actor_id').notNull(),kind:text('kind').notNull(),role:text('role'),summaryJson:text('summary_json').notNull(),createdAt:text('created_at').notNull()
},t=>[index('screening_event_time').on(t.runId,t.createdAt),index('screening_event_candidate').on(t.runId,t.candidateId,t.createdAt),index('screening_event_kind').on(t.runId,t.kind)]);

export const evaluatorCache = sqliteTable('evaluator_cache', {
  source: text('source').notNull(),
  channelId: text('channel_id').notNull(),
  snapshotJson: text('snapshot_json').notNull(),
  fetchedAt: integer('fetched_at').notNull(),
}, t => [primaryKey({ columns: [t.source, t.channelId] }), index('evaluator_cache_time').on(t.fetchedAt)]);

export const evaluatorAliases = sqliteTable('evaluator_aliases', {
  source: text('source').notNull(),
  aliasKey: text('alias_key').notNull(),
  channelId: text('channel_id').notNull(),
  verifiedAt: integer('verified_at').notNull(),
}, t => [
  primaryKey({ columns: [t.source, t.aliasKey] }),
  foreignKey({
    columns: [t.source, t.channelId],
    foreignColumns: [evaluatorCache.source, evaluatorCache.channelId],
  }).onDelete('cascade'),
  index('evaluator_alias_channel').on(t.source, t.channelId),
]);

export const providerConnections = sqliteTable('crm_provider_connections', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  credentialCipher: text('credential_cipher'),
  cipherKeyId: text('cipher_key_id'),
  modelId: text('model_id').notNull().default(''),
  keyHint: text('key_hint').notNull().default(''),
  status: text('status').notNull().default('disconnected'),
  credentialRevision: integer('credential_revision').notNull().default(0),
  version: integer('version').notNull().default(0),
  verifiedAt: text('verified_at'),
  verifiedForRevision: integer('verified_for_revision'),
  lastErrorCode: text('last_error_code').notNull().default(''),
  verificationJson: text('verification_json').notNull().default('{}'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, t => [uniqueIndex('crm_provider_owner_service').on(t.ownerId, t.provider)]);
