CREATE TABLE `crm_creator_identities` (
	`identity_key` text NOT NULL,
	`creator_id` text NOT NULL,
	PRIMARY KEY(`identity_key`, `creator_id`),
	FOREIGN KEY (`creator_id`) REFERENCES `crm_creators`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `crm_creator_identity_creator` ON `crm_creator_identities` (`creator_id`);--> statement-breakpoint
CREATE INDEX `crm_activity_project` ON `crm_activities` (`project_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `crm_audit_time` ON `crm_audit` (`created_at`);--> statement-breakpoint
CREATE INDEX `crm_link_project` ON `crm_links` (`project_id`,`archived_at`);--> statement-breakpoint
CREATE INDEX `screening_event_candidate` ON `screening_events` (`run_id`,`candidate_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `screening_event_kind` ON `screening_events` (`run_id`,`kind`);--> statement-breakpoint
CREATE INDEX `screening_run_project` ON `screening_runs` (`project_id`,`created_at`);--> statement-breakpoint
WITH normalized AS (
	SELECT
		`id`,
		`platform`,
		CASE
			WHEN lower(trim(`profile_url`)) LIKE 'https://www.youtube.com/%' THEN substr(trim(`profile_url`), 24)
			WHEN lower(trim(`profile_url`)) LIKE 'http://www.youtube.com/%' THEN substr(trim(`profile_url`), 23)
			WHEN lower(trim(`profile_url`)) LIKE 'https://m.youtube.com/%' THEN substr(trim(`profile_url`), 22)
			WHEN lower(trim(`profile_url`)) LIKE 'http://m.youtube.com/%' THEN substr(trim(`profile_url`), 21)
			WHEN lower(trim(`profile_url`)) LIKE 'https://youtube.com/%' THEN substr(trim(`profile_url`), 20)
			WHEN lower(trim(`profile_url`)) LIKE 'http://youtube.com/%' THEN substr(trim(`profile_url`), 19)
			ELSE ''
		END AS `raw_path`
	FROM `crm_creators`
	WHERE `profile_url` <> '' AND instr(trim(`profile_url`), ' ') = 0 AND instr(`profile_url`, '%') = 0
),
stripped_q AS (
	SELECT
		`id`,
		`platform`,
		CASE WHEN instr(`raw_path`, '?') > 0 THEN substr(`raw_path`, 1, instr(`raw_path`, '?') - 1) ELSE `raw_path` END AS `p1`
	FROM normalized
	WHERE `raw_path` <> ''
),
clean_path AS (
	SELECT
		`id`,
		`platform`,
		rtrim(CASE WHEN instr(`p1`, '#') > 0 THEN substr(`p1`, 1, instr(`p1`, '#') - 1) ELSE `p1` END, '/') AS `path`
	FROM stripped_q
),
channel_keys AS (
	SELECT
		`id` AS `creator_id`,
		CASE
			WHEN substr(`path`, 1, 11) = '/channel/UC' AND length(`path`) = 33 THEN substr(`path`, 10, 24)
			WHEN substr(`path`, 1, 11) = '/channel/UC' AND length(`path`) = 40 AND substr(`path`, 34) = '/videos' THEN substr(`path`, 10, 24)
			ELSE ''
		END AS `cid`
	FROM clean_path
)
INSERT OR IGNORE INTO `crm_creator_identities` (`identity_key`, `creator_id`)
SELECT 'channel:' || `cid`, `creator_id`
FROM channel_keys
WHERE length(`cid`) = 24
  AND `cid` GLOB 'UC[A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-][A-Za-z0-9_-]';--> statement-breakpoint
WITH normalized AS (
	SELECT
		`id`,
		CASE
			WHEN lower(trim(`profile_url`)) LIKE 'https://www.youtube.com/%' THEN substr(trim(`profile_url`), 24)
			WHEN lower(trim(`profile_url`)) LIKE 'http://www.youtube.com/%' THEN substr(trim(`profile_url`), 23)
			WHEN lower(trim(`profile_url`)) LIKE 'https://m.youtube.com/%' THEN substr(trim(`profile_url`), 22)
			WHEN lower(trim(`profile_url`)) LIKE 'http://m.youtube.com/%' THEN substr(trim(`profile_url`), 21)
			WHEN lower(trim(`profile_url`)) LIKE 'https://youtube.com/%' THEN substr(trim(`profile_url`), 20)
			WHEN lower(trim(`profile_url`)) LIKE 'http://youtube.com/%' THEN substr(trim(`profile_url`), 19)
			ELSE ''
		END AS `raw_path`
	FROM `crm_creators`
	WHERE `platform` = 'YouTube' AND `profile_url` <> '' AND instr(trim(`profile_url`), ' ') = 0 AND instr(`profile_url`, '%') = 0
),
stripped_q AS (
	SELECT
		`id`,
		CASE WHEN instr(`raw_path`, '?') > 0 THEN substr(`raw_path`, 1, instr(`raw_path`, '?') - 1) ELSE `raw_path` END AS `p1`
	FROM normalized
	WHERE `raw_path` <> ''
),
clean_path AS (
	SELECT
		`id`,
		rtrim(CASE WHEN instr(`p1`, '#') > 0 THEN substr(`p1`, 1, instr(`p1`, '#') - 1) ELSE `p1` END, '/') AS `path`
	FROM stripped_q
),
handle_keys AS (
	SELECT
		`id` AS `creator_id`,
		CASE
			WHEN substr(`path`, 1, 2) = '/@' AND length(`path`) > 9 AND substr(`path`, length(`path`) - 6) = '/videos' AND instr(substr(`path`, 3, length(`path`) - 9), '/') = 0 THEN substr(`path`, 3, length(`path`) - 9)
			WHEN substr(`path`, 1, 2) = '/@' AND instr(substr(`path`, 3), '/') = 0 THEN substr(`path`, 3)
			ELSE ''
		END AS `h`
	FROM clean_path
)
INSERT OR IGNORE INTO `crm_creator_identities` (`identity_key`, `creator_id`)
SELECT 'handle:' || lower(`h`), `creator_id`
FROM handle_keys
WHERE length(`h`) BETWEEN 1 AND 160 AND instr(`h`, '\') = 0;--> statement-breakpoint
WITH clean_handles AS (
	SELECT
		`id` AS `creator_id`,
		CASE WHEN substr(trim(`handle`), 1, 1) = '@' THEN substr(trim(`handle`), 2) ELSE trim(`handle`) END AS `h`
	FROM `crm_creators`
	WHERE `platform` = 'YouTube' AND trim(`handle`) <> '' AND instr(`handle`, '%') = 0
)
INSERT OR IGNORE INTO `crm_creator_identities` (`identity_key`, `creator_id`)
SELECT 'handle:' || lower(`h`), `creator_id`
FROM clean_handles
WHERE length(`h`) BETWEEN 1 AND 160
  AND instr(`h`, ' ') = 0 AND instr(`h`, '/') = 0 AND instr(`h`, '\') = 0 AND instr(`h`, '?') = 0 AND instr(`h`, '#') = 0;
