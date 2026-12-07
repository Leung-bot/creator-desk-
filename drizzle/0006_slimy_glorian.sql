CREATE TABLE `crm_provider_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`provider` text NOT NULL,
	`credential_cipher` text,
	`cipher_key_id` text,
	`model_id` text DEFAULT '' NOT NULL,
	`key_hint` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'disconnected' NOT NULL,
	`credential_revision` integer DEFAULT 0 NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`verified_at` text,
	`verified_for_revision` integer,
	`last_error_code` text DEFAULT '' NOT NULL,
	`verification_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `crm_members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `crm_provider_owner_service` ON `crm_provider_connections` (`owner_id`,`provider`);--> statement-breakpoint
ALTER TABLE `crm_members` ADD `api_verification_after` integer DEFAULT 0 NOT NULL;