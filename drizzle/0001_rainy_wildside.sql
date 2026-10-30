CREATE TABLE `crm_mail_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`mailbox_id` text NOT NULL,
	`creator_id` text NOT NULL,
	`project_id` text,
	`reply_id` text,
	`payload_cipher` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`external_id` text,
	`last_error` text DEFAULT '' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`mailbox_id`) REFERENCES `crm_mailboxes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`creator_id`) REFERENCES `crm_creators`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `crm_projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reply_id`) REFERENCES `crm_mail_messages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `crm_mail_draft_box` ON `crm_mail_drafts` (`mailbox_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `crm_mail_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`mailbox_id` text NOT NULL,
	`creator_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`thread_id` text NOT NULL,
	`kind` text NOT NULL,
	`payload_cipher` text NOT NULL,
	`occurred_at` text NOT NULL,
	`handled_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`mailbox_id`) REFERENCES `crm_mailboxes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`creator_id`) REFERENCES `crm_creators`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `crm_mail_message_unique` ON `crm_mail_messages` (`mailbox_id`,`provider_id`,`creator_id`);--> statement-breakpoint
CREATE INDEX `crm_mail_message_time` ON `crm_mail_messages` (`mailbox_id`,`occurred_at`);--> statement-breakpoint
CREATE TABLE `crm_mail_oauth_states` (
	`state_hash` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`verifier_cipher` text NOT NULL,
	`scopes` text NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `crm_members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `crm_mailboxes` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`provider` text DEFAULT 'gmail' NOT NULL,
	`email` text NOT NULL,
	`token_cipher` text NOT NULL,
	`scopes` text NOT NULL,
	`status` text DEFAULT 'connected' NOT NULL,
	`last_sync` text,
	`sync_cursor` text,
	`sync_lock` text,
	`sync_lock_until` integer DEFAULT 0 NOT NULL,
	`last_error` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `crm_members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `crm_mailbox_owner_provider` ON `crm_mailboxes` (`owner_id`,`provider`);--> statement-breakpoint
CREATE UNIQUE INDEX `crm_mailbox_account` ON `crm_mailboxes` (`provider`,`email`);