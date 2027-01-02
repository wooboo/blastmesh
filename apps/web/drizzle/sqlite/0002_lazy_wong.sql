CREATE TABLE `tag_schedules` (
	`id` text PRIMARY KEY NOT NULL,
	`component_id` text NOT NULL,
	`tag_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`starts_at` text NOT NULL,
	`ends_at` text NOT NULL,
	`external_ref` text,
	`cancelled_at` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`component_id`) REFERENCES `components`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tag_id`) REFERENCES `tags`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `tag_schedules_comp_starts_idx` ON `tag_schedules` (`component_id`,`starts_at`);--> statement-breakpoint
CREATE INDEX `tag_schedules_window_idx` ON `tag_schedules` (`starts_at`,`ends_at`);