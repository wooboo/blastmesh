CREATE TABLE `app_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `check_averages` (
	`step` integer NOT NULL,
	`t` integer NOT NULL,
	`series` integer NOT NULL,
	`n` integer NOT NULL,
	`sum` real NOT NULL,
	`min` real NOT NULL,
	`max` real NOT NULL,
	PRIMARY KEY(`step`, `t`, `series`)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `checks` (
	`t` integer NOT NULL,
	`series` integer NOT NULL,
	`value` real,
	`status` integer,
	PRIMARY KEY(`t`, `series`)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `history_series` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`component_id` text NOT NULL,
	`key` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `history_series_comp_key_idx` ON `history_series` (`component_id`,`key`);--> statement-breakpoint
CREATE TABLE `history_statuses` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`slug` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `history_statuses_slug_unique` ON `history_statuses` (`slug`);--> statement-breakpoint
ALTER TABLE `components` ADD `history_from` text;--> statement-breakpoint
UPDATE `components` SET `history_from` = coalesce(
	(SELECT min(h.`created_at`) FROM `component_history` h WHERE h.`component_id` = `components`.`id`),
	strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
);--> statement-breakpoint
-- Latencies move from the history of changes to the checks.
INSERT OR IGNORE INTO `history_series` (`component_id`, `key`)
SELECT DISTINCT h.`component_id`, json_extract(j.value, '$.key')
FROM `component_history` h, json_each(h.`field_changes_json`) j
WHERE json_extract(j.value, '$.key') GLOB '*.latency_ms' OR json_extract(j.value, '$.key') = 'probe_latency_ms';--> statement-breakpoint
INSERT OR REPLACE INTO `checks` (`t`, `series`, `value`)
SELECT CAST(strftime('%s', h.`created_at`) AS INTEGER), s.`id`, json_extract(j.value, '$.after')
FROM `component_history` h, json_each(h.`field_changes_json`) j
JOIN `history_series` s ON s.`component_id` = h.`component_id` AND s.`key` = json_extract(j.value, '$.key')
WHERE json_type(j.value, '$.after') IN ('integer', 'real')
ORDER BY 1, 2;--> statement-breakpoint
-- What is left without a real change only says that a check took place.
DELETE FROM `component_history`
WHERE `kind` <> 'created' AND `tags_added_json` = '[]' AND `tags_removed_json` = '[]'
AND NOT EXISTS (
	SELECT 1 FROM json_each(`component_history`.`field_changes_json`) j
	WHERE NOT (
		json_extract(j.value, '$.key') IN ('probe_latency_ms', 'probe_checked_at')
		OR json_extract(j.value, '$.key') GLOB '*.latency_ms'
		OR json_extract(j.value, '$.key') GLOB '*.checked_at'
		OR json_extract(j.value, '$.key') GLOB 'checkin.*last_at'
	)
);
