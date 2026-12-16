CREATE TABLE `component_history` (
	`id` text PRIMARY KEY NOT NULL,
	`component_id` text NOT NULL,
	`kind` text NOT NULL,
	`actor` text NOT NULL,
	`tags_added_json` text DEFAULT '[]' NOT NULL,
	`tags_removed_json` text DEFAULT '[]' NOT NULL,
	`field_changes_json` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`component_id`) REFERENCES `components`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `component_history_comp_created_idx` ON `component_history` (`component_id`,`created_at`);