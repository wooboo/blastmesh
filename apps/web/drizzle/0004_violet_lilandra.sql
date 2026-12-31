CREATE TABLE `alert_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`notification_id` text NOT NULL,
	`channel` text NOT NULL,
	`status` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text NOT NULL,
	`last_error` text,
	`delivered_at` text,
	FOREIGN KEY (`notification_id`) REFERENCES `alert_notifications`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `alert_deliveries_notif_channel_idx` ON `alert_deliveries` (`notification_id`,`channel`);--> statement-breakpoint
CREATE INDEX `alert_deliveries_due_idx` ON `alert_deliveries` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE TABLE `alert_incidents` (
	`id` text PRIMARY KEY NOT NULL,
	`started_at` text NOT NULL,
	`told` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `alert_notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`recipient_id` text NOT NULL,
	`recipient_name` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`priority` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `alert_notifications_created_idx` ON `alert_notifications` (`created_at`);--> statement-breakpoint
CREATE TABLE `alert_recipients` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`groups` text NOT NULL,
	`enabled` integer NOT NULL,
	`ntfy_topic` text,
	`email` text,
	`telegram_chat_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `alert_states` (
	`key` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`phase` text NOT NULL,
	`reason` text NOT NULL,
	`since` text NOT NULL,
	`grace_since` text NOT NULL,
	`fired_at` text,
	`recovering_since` text,
	`suppressed_by` text,
	`incident_id` text,
	`root` integer NOT NULL
);
