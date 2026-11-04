CREATE TABLE `screening_candidates` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`position` integer NOT NULL,
	`input_key` text NOT NULL,
	`channel_id` text,
	`stage` text NOT NULL,
	`body_json` text NOT NULL,
	`rework` integer DEFAULT 0 NOT NULL,
	`model_calls` integer DEFAULT 0 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `screening_runs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `screening_input` ON `screening_candidates` (`run_id`,`input_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `screening_channel` ON `screening_candidates` (`run_id`,`channel_id`) WHERE "screening_candidates"."channel_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `screening_position` ON `screening_candidates` (`run_id`,`position`);--> statement-breakpoint
CREATE TABLE `screening_events` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`candidate_id` text,
	`actor_id` text NOT NULL,
	`kind` text NOT NULL,
	`role` text,
	`summary_json` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `screening_runs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `screening_event_time` ON `screening_events` (`run_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `screening_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`request_id` text NOT NULL,
	`mode` text NOT NULL,
	`status` text NOT NULL,
	`brief` text NOT NULL,
	`rubric_json` text,
	`rubric_version` integer DEFAULT 1 NOT NULL,
	`settings_json` text DEFAULT '{}' NOT NULL,
	`manifest_json` text NOT NULL,
	`input_errors_json` text NOT NULL,
	`input_count` integer NOT NULL,
	`active_until` integer DEFAULT 20 NOT NULL,
	`batch_calls` integer DEFAULT 0 NOT NULL,
	`reserved_calls` integer DEFAULT 0 NOT NULL,
	`planner_calls` integer DEFAULT 0 NOT NULL,
	`lease_token` text,
	`lease_until` integer DEFAULT 0 NOT NULL,
	`lease_stage` text,
	`lease_model_reserved` integer DEFAULT 0 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `crm_projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`) REFERENCES `crm_members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `screening_request` ON `screening_runs` (`owner_id`,`request_id`);