-- Components, dependencies, tags and custom fields belong to the whole installation now. A graph
-- only chooses which components it shows and where.
CREATE TABLE "component_graphs" (
	"component_id" text COLLATE "C" NOT NULL,
	"graph_id" text COLLATE "C" NOT NULL,
	"pos_x" double precision,
	"pos_y" double precision,
	"created_at" text COLLATE "C" NOT NULL,
	CONSTRAINT "component_graphs_component_id_graph_id_pk" PRIMARY KEY("component_id","graph_id")
);
--> statement-breakpoint
INSERT INTO "component_graphs" ("component_id", "graph_id", "pos_x", "pos_y", "created_at")
SELECT "id", "graph_id", "pos_x", "pos_y", "created_at" FROM "components";
--> statement-breakpoint
-- The oldest graph keeps its slugs and its definitions of tags and custom fields.
CREATE TABLE "_graph_order" AS
SELECT "id", "slug", row_number() OVER (ORDER BY "created_at", "id") AS "n" FROM "graphs";
--> statement-breakpoint
-- Any other component with the same slug gets the slug of its graph added to it.
CREATE TABLE "_renamed" AS
SELECT c."id", c."graph_id", c."slug" AS "old_slug", c."slug" || '-' || g."slug" AS "new_slug",
  row_number() OVER (PARTITION BY c."graph_id" ORDER BY c."slug") AS "n"
FROM "components" c
JOIN "_graph_order" g ON g."id" = c."graph_id"
WHERE EXISTS (
  SELECT 1 FROM "components" o
  JOIN "_graph_order" og ON og."id" = o."graph_id"
  WHERE o."slug" = c."slug" AND og."n" < g."n"
);
--> statement-breakpoint
UPDATE "_renamed" SET "new_slug" = "new_slug" || '-' || "id"
WHERE "new_slug" IN (SELECT "slug" FROM "components")
  OR "new_slug" IN (SELECT "new_slug" FROM "_renamed" GROUP BY "new_slug" HAVING count(*) > 1);
--> statement-breakpoint
-- Jobs name the job they wait for as `"checkin.<job>.upstream":"<slug>#<job>"`, in their own graph.
WITH RECURSIVE "step" ("id", "graph_id", "n", "json") AS (
  SELECT "id", "graph_id", CAST(0 AS bigint), "custom_fields_json" FROM "components"
  WHERE "graph_id" IN (SELECT "graph_id" FROM "_renamed")
  UNION ALL
  SELECT s."id", s."graph_id", r."n",
    replace(s."json", '.upstream":"' || r."old_slug" || '#', '.upstream":"' || r."new_slug" || '#')
  FROM "step" s
  JOIN "_renamed" r ON r."graph_id" = s."graph_id" AND r."n" = s."n" + 1
)
UPDATE "components" SET "custom_fields_json" = (
  SELECT s."json" FROM "step" s WHERE s."id" = "components"."id" ORDER BY s."n" DESC LIMIT 1
)
WHERE "graph_id" IN (SELECT "graph_id" FROM "_renamed");
--> statement-breakpoint
UPDATE "components" SET "slug" = (SELECT r."new_slug" FROM "_renamed" r WHERE r."id" = "components"."id")
WHERE "id" IN (SELECT "id" FROM "_renamed");
--> statement-breakpoint
CREATE TABLE "_tag_map" AS
SELECT t."id", first_value(t."id") OVER (PARTITION BY t."scope", t."slug" ORDER BY g."n") AS "keep_id"
FROM "tags" t
JOIN "_graph_order" g ON g."id" = t."graph_id";
--> statement-breakpoint
-- Of the alert levels, the most serious one stays, so that no alert goes missing.
UPDATE "tags" SET "alert_level" = (
  SELECT CASE min(CASE o."alert_level" WHEN 'critical' THEN 1 WHEN 'warning' THEN 2 WHEN 'info' THEN 3 END)
    WHEN 1 THEN 'critical' WHEN 2 THEN 'warning' WHEN 3 THEN 'info' END
  FROM "tags" o
  JOIN "_tag_map" m ON m."id" = o."id"
  WHERE m."keep_id" = "tags"."id"
)
WHERE "id" IN (SELECT "keep_id" FROM "_tag_map" WHERE "keep_id" <> "id");
--> statement-breakpoint
DELETE FROM "component_tags" WHERE "id" NOT IN (
  SELECT min(ct."id") FROM "component_tags" ct
  JOIN "_tag_map" m ON m."id" = ct."tag_id"
  GROUP BY ct."component_id", m."keep_id"
);
--> statement-breakpoint
UPDATE "component_tags"
SET "tag_id" = (SELECT m."keep_id" FROM "_tag_map" m WHERE m."id" = "component_tags"."tag_id");
--> statement-breakpoint
DELETE FROM "dependency_tags" WHERE "id" NOT IN (
  SELECT min(dt."id") FROM "dependency_tags" dt
  JOIN "_tag_map" m ON m."id" = dt."tag_id"
  GROUP BY dt."dependency_id", m."keep_id"
);
--> statement-breakpoint
UPDATE "dependency_tags"
SET "tag_id" = (SELECT m."keep_id" FROM "_tag_map" m WHERE m."id" = "dependency_tags"."tag_id");
--> statement-breakpoint
UPDATE "tag_schedules"
SET "tag_id" = (SELECT m."keep_id" FROM "_tag_map" m WHERE m."id" = "tag_schedules"."tag_id");
--> statement-breakpoint
DELETE FROM "tags" WHERE "id" NOT IN (SELECT "keep_id" FROM "_tag_map");
--> statement-breakpoint
DELETE FROM "custom_fields" WHERE "id" IN (
  SELECT x."id" FROM (
    SELECT f."id", row_number() OVER (PARTITION BY f."scope", f."key" ORDER BY g."n") AS "k"
    FROM "custom_fields" f
    JOIN "_graph_order" g ON g."id" = f."graph_id"
  ) x
  WHERE x."k" > 1
);
--> statement-breakpoint
DROP TABLE "_graph_order";--> statement-breakpoint
DROP TABLE "_renamed";--> statement-breakpoint
DROP TABLE "_tag_map";--> statement-breakpoint
ALTER TABLE "components" DROP CONSTRAINT "components_graph_id_graphs_id_fk";
--> statement-breakpoint
ALTER TABLE "custom_fields" DROP CONSTRAINT "custom_fields_graph_id_graphs_id_fk";
--> statement-breakpoint
ALTER TABLE "dependencies" DROP CONSTRAINT "dependencies_graph_id_graphs_id_fk";
--> statement-breakpoint
ALTER TABLE "tags" DROP CONSTRAINT "tags_graph_id_graphs_id_fk";
--> statement-breakpoint
DROP INDEX "components_graph_slug_idx";--> statement-breakpoint
DROP INDEX "custom_fields_graph_scope_key_idx";--> statement-breakpoint
DROP INDEX "dependencies_graph_idx";--> statement-breakpoint
DROP INDEX "tags_graph_scope_slug_idx";--> statement-breakpoint
ALTER TABLE "component_graphs" ADD CONSTRAINT "component_graphs_component_id_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."components"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "component_graphs" ADD CONSTRAINT "component_graphs_graph_id_graphs_id_fk" FOREIGN KEY ("graph_id") REFERENCES "public"."graphs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "component_graphs_graph_idx" ON "component_graphs" USING btree ("graph_id");--> statement-breakpoint
CREATE UNIQUE INDEX "components_slug_idx" ON "components" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "custom_fields_scope_key_idx" ON "custom_fields" USING btree ("scope","key");--> statement-breakpoint
CREATE UNIQUE INDEX "tags_scope_slug_idx" ON "tags" USING btree ("scope","slug");--> statement-breakpoint
ALTER TABLE "components" DROP COLUMN "graph_id";--> statement-breakpoint
ALTER TABLE "components" DROP COLUMN "pos_x";--> statement-breakpoint
ALTER TABLE "components" DROP COLUMN "pos_y";--> statement-breakpoint
ALTER TABLE "custom_fields" DROP COLUMN "graph_id";--> statement-breakpoint
ALTER TABLE "dependencies" DROP COLUMN "graph_id";--> statement-breakpoint
ALTER TABLE "tags" DROP COLUMN "graph_id";
