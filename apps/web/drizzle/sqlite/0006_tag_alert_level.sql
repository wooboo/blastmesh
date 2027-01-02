ALTER TABLE `tags` ADD `alert_level` text;--> statement-breakpoint
-- What alerted before tags had levels keeps alerting.
UPDATE `tags` SET `alert_level` = 'warning' WHERE `scope` = 'node' AND `slug` IN ('probe.status.down', 'probe-down', 'job.failing');
