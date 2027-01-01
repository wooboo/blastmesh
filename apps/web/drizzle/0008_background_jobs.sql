CREATE TABLE `background_jobs` (
	`name` text PRIMARY KEY NOT NULL,
	`run` integer DEFAULT 0 NOT NULL,
	`started_at` text,
	`finished` integer DEFAULT true NOT NULL,
	`succeeded_at` text
);
--> statement-breakpoint
ALTER TABLE `alert_deliveries` ADD `claimed_until` text;