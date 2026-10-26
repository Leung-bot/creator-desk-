import { sql } from 'drizzle-orm';
import { integer, sqliteTable, text, uniqueIndex, index } from 'drizzle-orm/sqlite-core';
export const members = sqliteTable('crm_members', {
  id: text('id').primaryKey(), email: text('email').notNull(), userId: text('user_id'), name: text('name').notNull(),
  role: text('role').notNull().default('member'), active: integer('active').notNull().default(1), createdAt: text('created_at').notNull()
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
export const links = sqliteTable('crm_links', {
  id:text('id').primaryKey(),creatorId:text('creator_id').notNull().references(()=>creators.id),projectId:text('project_id').notNull().references(()=>projects.id),
  ownerId:text('owner_id').notNull().references(()=>members.id),status:text('status').notNull().default('待联系'),quote:text('quote').notNull().default(''),currency:text('currency').notNull().default('USD'),
  nextFollowup:text('next_followup').notNull().default(''),note:text('note').notNull().default(''),createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull(),version:integer('version').notNull().default(1)
},t=>[uniqueIndex('crm_creator_project').on(t.creatorId,t.projectId),index('crm_followup').on(t.nextFollowup)]);
export const activities = sqliteTable('crm_activities', {
  id:text('id').primaryKey(),creatorId:text('creator_id').notNull().references(()=>creators.id),projectId:text('project_id').references(()=>projects.id),
  actorId:text('actor_id').notNull().references(()=>members.id),kind:text('kind').notNull(),subject:text('subject').notNull().default(''),body:text('body').notNull(),occurredAt:text('occurred_at').notNull(),createdAt:text('created_at').notNull(),
  source:text('source').notNull().default('manual'),externalId:text('external_id')
},t=>[index('crm_activity_creator').on(t.creatorId,t.occurredAt),uniqueIndex('crm_external_message').on(t.source,t.externalId)]);
export const audit = sqliteTable('crm_audit', {
  id:text('id').primaryKey(),actorId:text('actor_id').notNull(),action:text('action').notNull(),entityType:text('entity_type').notNull(),entityId:text('entity_id').notNull(),summary:text('summary').notNull(),createdAt:text('created_at').notNull()
});
