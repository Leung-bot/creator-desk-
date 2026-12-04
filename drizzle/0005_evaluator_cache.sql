CREATE TABLE `evaluator_aliases` (
	`source` text NOT NULL,
	`alias_key` text NOT NULL,
	`channel_id` text NOT NULL,
	`verified_at` integer NOT NULL,
	PRIMARY KEY(`source`, `alias_key`),
	FOREIGN KEY (`source`,`channel_id`) REFERENCES `evaluator_cache`(`source`,`channel_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `evaluator_alias_channel` ON `evaluator_aliases` (`source`,`channel_id`);--> statement-breakpoint
CREATE TABLE `evaluator_cache` (
	`source` text NOT NULL,
	`channel_id` text NOT NULL,
	`snapshot_json` text NOT NULL,
	`fetched_at` integer NOT NULL,
	PRIMARY KEY(`source`, `channel_id`)
);
--> statement-breakpoint
CREATE INDEX `evaluator_cache_time` ON `evaluator_cache` (`fetched_at`);