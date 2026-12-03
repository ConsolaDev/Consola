ALTER TABLE "public_plugin_entry" DROP CONSTRAINT "public_plugin_entry_listing_fk";
--> statement-breakpoint
ALTER TABLE "public_plugin_entry" DROP CONSTRAINT "public_plugin_entry_pk";
--> statement-breakpoint
ALTER TABLE "public_plugin_listing" DROP CONSTRAINT "public_plugin_listing_pk";
--> statement-breakpoint
ALTER TABLE "public_plugin_entry" ADD COLUMN "list_path" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "public_plugin_listing" ADD COLUMN "list_path" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "public_plugin_listing" ADD CONSTRAINT "public_plugin_listing_pk" PRIMARY KEY("repository_id","ref_key","list_path");--> statement-breakpoint
ALTER TABLE "public_plugin_entry" ADD CONSTRAINT "public_plugin_entry_pk" PRIMARY KEY("repository_id","ref_key","list_path","name");--> statement-breakpoint
ALTER TABLE "public_plugin_entry" ADD CONSTRAINT "public_plugin_entry_listing_fk" FOREIGN KEY ("repository_id","ref_key","list_path") REFERENCES "public"."public_plugin_listing"("repository_id","ref_key","list_path") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_marketplace" ADD COLUMN "path" text DEFAULT '' NOT NULL;--> statement-breakpoint
DROP INDEX "plugin_marketplace_repository";--> statement-breakpoint
-- The marketplaces that are lists Consola keeps now: the same row under the list's own id, its
-- installs with it. Every other row stays as it is: a public one reads as a link from now on.
INSERT INTO "plugin_marketplace" ("workspace_id", "marketplace_id", "repository", "repository_id", "ref", "path", "private", "added_by", "added_at")
SELECT "workspace_id", CASE "repository_id" WHEN 1480281889 THEN 'consola' ELSE 'claude' END, "repository", "repository_id", "ref", "path", "private", "added_by", "added_at"
FROM "plugin_marketplace"
WHERE "private" = false AND "ref" IS NULL AND "repository_id" IN (1480281889, 1100776768) AND "marketplace_id" NOT IN ('consola', 'claude');--> statement-breakpoint
UPDATE "plugin_install" SET "marketplace_id" = CASE "was"."repository_id" WHEN 1480281889 THEN 'consola' ELSE 'claude' END
FROM "plugin_marketplace" AS "was"
WHERE "plugin_install"."workspace_id" = "was"."workspace_id" AND "plugin_install"."marketplace_id" = "was"."marketplace_id"
AND "was"."private" = false AND "was"."ref" IS NULL AND "was"."repository_id" IN (1480281889, 1100776768) AND "was"."marketplace_id" NOT IN ('consola', 'claude');--> statement-breakpoint
DELETE FROM "plugin_marketplace"
WHERE "private" = false AND "ref" IS NULL AND "repository_id" IN (1480281889, 1100776768) AND "marketplace_id" NOT IN ('consola', 'claude');--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_marketplace_repository" ON "plugin_marketplace" USING btree ("workspace_id","private","repository_id",coalesce("ref", ''),"path");
