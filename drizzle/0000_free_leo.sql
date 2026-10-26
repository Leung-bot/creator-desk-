CREATE TABLE `crm_activities` (
	`id` text PRIMARY KEY NOT NULL,
	`creator_id` text NOT NULL,
	`project_id` text,
	`actor_id` text NOT NULL,
	`kind` text NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`body` text NOT NULL,
	`occurred_at` text NOT NULL,
	`created_at` text NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`external_id` text,
	FOREIGN KEY (`creator_id`) REFERENCES `crm_creators`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `crm_projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`actor_id`) REFERENCES `crm_members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `crm_activity_creator` ON `crm_activities` (`creator_id`,`occurred_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `crm_external_message` ON `crm_activities` (`source`,`external_id`);--> statement-breakpoint
CREATE TABLE `crm_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_id` text NOT NULL,
	`action` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`summary` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `crm_creators` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`platform` text NOT NULL,
	`handle` text DEFAULT '' NOT NULL,
	`profile_url` text DEFAULT '' NOT NULL,
	`email` text DEFAULT '' NOT NULL,
	`country` text DEFAULT '' NOT NULL,
	`niche` text DEFAULT '' NOT NULL,
	`followers` text DEFAULT '' NOT NULL,
	`source` text DEFAULT '' NOT NULL,
	`owner_id` text NOT NULL,
	`do_not_contact` integer DEFAULT 0 NOT NULL,
	`refusal_reason` text DEFAULT '' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `crm_members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `crm_creator_email` ON `crm_creators` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `crm_creator_account` ON `crm_creators` (`platform`,`handle`) WHERE "crm_creators"."handle" <> '';--> statement-breakpoint
CREATE UNIQUE INDEX `crm_creator_profile` ON `crm_creators` (`profile_url`) WHERE "crm_creators"."profile_url" <> '';--> statement-breakpoint
CREATE UNIQUE INDEX `crm_creator_unique_email` ON `crm_creators` (`email`) WHERE "crm_creators"."email" <> '';--> statement-breakpoint
CREATE TABLE `crm_links` (
	`id` text PRIMARY KEY NOT NULL,
	`creator_id` text NOT NULL,
	`project_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`status` text DEFAULT '待联系' NOT NULL,
	`quote` text DEFAULT '' NOT NULL,
	`currency` text DEFAULT 'USD' NOT NULL,
	`next_followup` text DEFAULT '' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`creator_id`) REFERENCES `crm_creators`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `crm_projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`) REFERENCES `crm_members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `crm_creator_project` ON `crm_links` (`creator_id`,`project_id`);--> statement-breakpoint
CREATE INDEX `crm_followup` ON `crm_links` (`next_followup`);--> statement-breakpoint
CREATE TABLE `crm_members` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`user_id` text,
	`name` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `crm_member_email` ON `crm_members` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `crm_member_user` ON `crm_members` (`user_id`);--> statement-breakpoint
CREATE TABLE `crm_projects` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`client` text DEFAULT '' NOT NULL,
	`brief` text DEFAULT '' NOT NULL,
	`owner_id` text NOT NULL,
	`status` text DEFAULT '进行中' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `crm_members`(`id`) ON UPDATE no action ON DELETE no action
);
