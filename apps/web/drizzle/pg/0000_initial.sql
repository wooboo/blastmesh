CREATE TABLE "alert_deliveries" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"notification_id" text COLLATE "C" NOT NULL,
	"channel" text COLLATE "C" NOT NULL,
	"status" text COLLATE "C" NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" text COLLATE "C" NOT NULL,
	"claimed_until" text COLLATE "C",
	"last_error" text COLLATE "C",
	"delivered_at" text COLLATE "C"
);
--> statement-breakpoint
CREATE TABLE "alert_incidents" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"started_at" text COLLATE "C" NOT NULL,
	"told" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alert_notifications" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"kind" text COLLATE "C" NOT NULL,
	"recipient_id" text COLLATE "C" NOT NULL,
	"recipient_name" text COLLATE "C" NOT NULL,
	"title" text COLLATE "C" NOT NULL,
	"body" text COLLATE "C" NOT NULL,
	"priority" text COLLATE "C" NOT NULL,
	"created_at" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alert_recipients" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"groups" jsonb NOT NULL,
	"enabled" boolean NOT NULL,
	"ntfy_topic" text COLLATE "C",
	"email" text COLLATE "C",
	"telegram_chat_id" text COLLATE "C",
	"created_at" text COLLATE "C" NOT NULL,
	"updated_at" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alert_states" (
	"key" text COLLATE "C" PRIMARY KEY NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"phase" text COLLATE "C" NOT NULL,
	"severity" text COLLATE "C" DEFAULT 'warning' NOT NULL,
	"reason" text COLLATE "C" NOT NULL,
	"since" text COLLATE "C" NOT NULL,
	"grace_since" text COLLATE "C" NOT NULL,
	"fired_at" text COLLATE "C",
	"recovering_since" text COLLATE "C",
	"suppressed_by" text COLLATE "C",
	"incident_id" text COLLATE "C",
	"root" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_settings" (
	"key" text COLLATE "C" PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "background_jobs" (
	"name" text COLLATE "C" PRIMARY KEY NOT NULL,
	"run" integer DEFAULT 0 NOT NULL,
	"started_at" text COLLATE "C",
	"finished" boolean DEFAULT true NOT NULL,
	"succeeded_at" text COLLATE "C"
);
--> statement-breakpoint
CREATE TABLE "check_averages" (
	"step" integer NOT NULL,
	"t" bigint NOT NULL,
	"series" integer NOT NULL,
	"n" integer NOT NULL,
	"sum" double precision NOT NULL,
	"min" double precision NOT NULL,
	"max" double precision NOT NULL,
	CONSTRAINT "check_averages_step_t_series_pk" PRIMARY KEY("step","t","series")
);
--> statement-breakpoint
CREATE TABLE "checks" (
	"t" bigint NOT NULL,
	"series" integer NOT NULL,
	"value" double precision,
	"status" integer,
	CONSTRAINT "checks_t_series_pk" PRIMARY KEY("t","series")
);
--> statement-breakpoint
CREATE TABLE "component_history" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"component_id" text COLLATE "C" NOT NULL,
	"kind" text COLLATE "C" NOT NULL,
	"actor" text COLLATE "C" NOT NULL,
	"tags_added_json" text COLLATE "C" DEFAULT '[]' NOT NULL,
	"tags_removed_json" text COLLATE "C" DEFAULT '[]' NOT NULL,
	"field_changes_json" text COLLATE "C" DEFAULT '[]' NOT NULL,
	"created_at" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "component_tags" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"component_id" text COLLATE "C" NOT NULL,
	"tag_id" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "components" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"graph_id" text COLLATE "C" DEFAULT 'graph-default' NOT NULL,
	"slug" text COLLATE "C" NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"team" text COLLATE "C" NOT NULL,
	"owner_group" text COLLATE "C",
	"description" text COLLATE "C" NOT NULL,
	"tier" double precision DEFAULT 1 NOT NULL,
	"custom_fields_json" text COLLATE "C" DEFAULT '{}' NOT NULL,
	"pos_x" double precision,
	"pos_y" double precision,
	"history_from" text COLLATE "C",
	"created_at" text COLLATE "C" NOT NULL,
	"updated_at" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "custom_fields" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"graph_id" text COLLATE "C" DEFAULT 'graph-default' NOT NULL,
	"scope" text COLLATE "C" NOT NULL,
	"key" text COLLATE "C" NOT NULL,
	"label" text COLLATE "C" NOT NULL,
	"field_type" text COLLATE "C" DEFAULT 'text' NOT NULL,
	"options_json" text COLLATE "C" DEFAULT '[]' NOT NULL,
	"show_on_graph" boolean DEFAULT false NOT NULL,
	"computed_rule_json" text COLLATE "C",
	"created_at" text COLLATE "C" NOT NULL,
	"updated_at" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dependencies" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"graph_id" text COLLATE "C" DEFAULT 'graph-default' NOT NULL,
	"source_id" text COLLATE "C" NOT NULL,
	"target_id" text COLLATE "C" NOT NULL,
	"type" text COLLATE "C" NOT NULL,
	"impact_description" text COLLATE "C" NOT NULL,
	"custom_fields_json" text COLLATE "C" DEFAULT '{}' NOT NULL,
	"created_at" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dependency_tags" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"dependency_id" text COLLATE "C" NOT NULL,
	"tag_id" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "downtime_events" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"component_id" text COLLATE "C" NOT NULL,
	"kind" text COLLATE "C" NOT NULL,
	"status" text COLLATE "C" NOT NULL,
	"title" text COLLATE "C" NOT NULL,
	"description" text COLLATE "C" NOT NULL,
	"starts_at" text COLLATE "C" NOT NULL,
	"ends_at" text COLLATE "C",
	"external_source" text COLLATE "C",
	"external_ref" text COLLATE "C",
	"created_by" text COLLATE "C" NOT NULL,
	"created_at" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "graphs" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"slug" text COLLATE "C" NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"description" text COLLATE "C" DEFAULT '' NOT NULL,
	"layout_mode" text COLLATE "C" DEFAULT 'dagre-lr' NOT NULL,
	"created_at" text COLLATE "C" NOT NULL,
	"updated_at" text COLLATE "C" NOT NULL,
	CONSTRAINT "graphs_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "history_series" (
	"id" integer PRIMARY KEY GENERATED BY DEFAULT AS IDENTITY (sequence name "history_series_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"component_id" text COLLATE "C" NOT NULL,
	"key" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "history_statuses" (
	"id" integer PRIMARY KEY GENERATED BY DEFAULT AS IDENTITY (sequence name "history_statuses_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"slug" text COLLATE "C" NOT NULL,
	CONSTRAINT "history_statuses_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"user_sub" text COLLATE "C" NOT NULL,
	"component_id" text COLLATE "C" NOT NULL,
	"notify_planned" boolean DEFAULT true NOT NULL,
	"notify_unplanned" boolean DEFAULT true NOT NULL,
	"created_at" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tag_schedules" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"component_id" text COLLATE "C" NOT NULL,
	"tag_id" text COLLATE "C" NOT NULL,
	"title" text COLLATE "C" NOT NULL,
	"description" text COLLATE "C" DEFAULT '' NOT NULL,
	"starts_at" text COLLATE "C" NOT NULL,
	"ends_at" text COLLATE "C" NOT NULL,
	"external_ref" text COLLATE "C",
	"cancelled_at" text COLLATE "C",
	"created_by" text COLLATE "C" NOT NULL,
	"created_at" text COLLATE "C" NOT NULL,
	"updated_at" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" text COLLATE "C" PRIMARY KEY NOT NULL,
	"graph_id" text COLLATE "C" DEFAULT 'graph-default' NOT NULL,
	"scope" text COLLATE "C" NOT NULL,
	"slug" text COLLATE "C" NOT NULL,
	"name" text COLLATE "C" NOT NULL,
	"description" text COLLATE "C" NOT NULL,
	"color" text COLLATE "C",
	"line_width" integer,
	"line_style" text COLLATE "C",
	"animation_type" text COLLATE "C",
	"computed_rule_json" text COLLATE "C",
	"alert_level" text COLLATE "C",
	"created_at" text COLLATE "C" NOT NULL,
	"updated_at" text COLLATE "C" NOT NULL
);
--> statement-breakpoint
ALTER TABLE "alert_deliveries" ADD CONSTRAINT "alert_deliveries_notification_id_alert_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."alert_notifications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "component_history" ADD CONSTRAINT "component_history_component_id_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."components"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "component_tags" ADD CONSTRAINT "component_tags_component_id_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."components"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "component_tags" ADD CONSTRAINT "component_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "components" ADD CONSTRAINT "components_graph_id_graphs_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."graphs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_graph_id_graphs_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."graphs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dependencies" ADD CONSTRAINT "dependencies_graph_id_graphs_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."graphs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dependencies" ADD CONSTRAINT "dependencies_source_id_components_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."components"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dependencies" ADD CONSTRAINT "dependencies_target_id_components_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."components"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dependency_tags" ADD CONSTRAINT "dependency_tags_dependency_id_dependencies_id_fk" FOREIGN KEY ("dependency_id") REFERENCES "public"."dependencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dependency_tags" ADD CONSTRAINT "dependency_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "downtime_events" ADD CONSTRAINT "downtime_events_component_id_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."components"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_component_id_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."components"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_schedules" ADD CONSTRAINT "tag_schedules_component_id_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."components"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_schedules" ADD CONSTRAINT "tag_schedules_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_graph_id_graphs_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."graphs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "alert_deliveries_notif_channel_idx" ON "alert_deliveries" USING btree ("notification_id","channel");--> statement-breakpoint
CREATE INDEX "alert_deliveries_due_idx" ON "alert_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "alert_notifications_created_idx" ON "alert_notifications" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "component_history_comp_created_idx" ON "component_history" USING btree ("component_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "component_tags_comp_tag_idx" ON "component_tags" USING btree ("component_id","tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "components_graph_slug_idx" ON "components" USING btree ("graph_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "custom_fields_graph_scope_key_idx" ON "custom_fields" USING btree ("graph_id","scope","key");--> statement-breakpoint
CREATE INDEX "dependencies_graph_idx" ON "dependencies" USING btree ("graph_id");--> statement-breakpoint
CREATE UNIQUE INDEX "dependency_tags_dep_tag_idx" ON "dependency_tags" USING btree ("dependency_id","tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "history_series_comp_key_idx" ON "history_series" USING btree ("component_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_user_component_idx" ON "subscriptions" USING btree ("user_sub","component_id");--> statement-breakpoint
CREATE INDEX "tag_schedules_comp_starts_idx" ON "tag_schedules" USING btree ("component_id","starts_at");--> statement-breakpoint
CREATE INDEX "tag_schedules_window_idx" ON "tag_schedules" USING btree ("starts_at","ends_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tags_graph_scope_slug_idx" ON "tags" USING btree ("graph_id","scope","slug");--> statement-breakpoint
-- Dependencies are listed in the order they were added. SQLite has this column in every table.
ALTER TABLE "dependencies" ADD COLUMN "rowid" bigint GENERATED ALWAYS AS IDENTITY;--> statement-breakpoint
INSERT INTO "graphs" ("id", "slug", "name", "description", "layout_mode", "created_at", "updated_at")
VALUES ('graph-default', 'default', 'Default Graph', 'Primary dependency and downtime impact map.', 'dagre-lr', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
ON CONFLICT DO NOTHING;