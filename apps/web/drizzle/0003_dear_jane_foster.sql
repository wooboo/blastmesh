CREATE TABLE `graphs` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`layout_mode` text DEFAULT 'dagre-lr' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `graphs_slug_unique` ON `graphs` (`slug`);--> statement-breakpoint
INSERT OR IGNORE INTO `graphs` (`id`, `slug`, `name`, `description`, `layout_mode`, `created_at`, `updated_at`) VALUES ('graph-default', 'default', 'Default Graph', 'Primary dependency and downtime impact map.', 'dagre-lr', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');--> statement-breakpoint
DROP INDEX `components_slug_unique`;--> statement-breakpoint
ALTER TABLE `components` ADD `graph_id` text DEFAULT 'graph-default' NOT NULL;--> statement-breakpoint
ALTER TABLE `components` ADD `pos_x` real;--> statement-breakpoint
ALTER TABLE `components` ADD `pos_y` real;--> statement-breakpoint
CREATE UNIQUE INDEX `components_graph_slug_idx` ON `components` (`graph_id`,`slug`);--> statement-breakpoint
DROP INDEX `custom_fields_scope_key_idx`;--> statement-breakpoint
ALTER TABLE `custom_fields` ADD `graph_id` text DEFAULT 'graph-default' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `custom_fields_graph_scope_key_idx` ON `custom_fields` (`graph_id`,`scope`,`key`);--> statement-breakpoint
DROP INDEX `tags_scope_slug_idx`;--> statement-breakpoint
ALTER TABLE `tags` ADD `graph_id` text DEFAULT 'graph-default' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `tags_graph_scope_slug_idx` ON `tags` (`graph_id`,`scope`,`slug`);--> statement-breakpoint
ALTER TABLE `dependencies` ADD `graph_id` text DEFAULT 'graph-default' NOT NULL;--> statement-breakpoint
CREATE INDEX `dependencies_graph_idx` ON `dependencies` (`graph_id`);