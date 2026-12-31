ALTER TABLE `alert_states` ADD `severity` text DEFAULT 'warning' NOT NULL;--> statement-breakpoint
-- The column keeps its name; it now holds the level of the message.
UPDATE `alert_notifications` SET `priority` = CASE `priority` WHEN 'high' THEN 'critical' WHEN 'default' THEN 'warning' WHEN 'low' THEN 'info' ELSE `priority` END;
