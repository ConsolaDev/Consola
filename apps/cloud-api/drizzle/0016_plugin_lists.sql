CREATE TABLE "public_plugin_listed" (
	"repository_id" bigint NOT NULL,
	"ref_key" text NOT NULL,
	"list_path" text DEFAULT '' NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"entry" text NOT NULL,
	CONSTRAINT "public_plugin_listed_pk" PRIMARY KEY("repository_id","ref_key","list_path","name")
);
--> statement-breakpoint
ALTER TABLE "public_plugin_listing" ADD COLUMN "plugin_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "public_plugin_listed" ADD CONSTRAINT "public_plugin_listed_listing_fk" FOREIGN KEY ("repository_id","ref_key","list_path") REFERENCES "public"."public_plugin_listing"("repository_id","ref_key","list_path") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Each stored list's plugins become rows of their own, word for word. A list Postgres does not read as
-- JSON (a null character, or half of a surrogate pair, escaped in it) is emptied instead, and read
-- again by its next sync, which is due at once.
INSERT INTO "public_plugin_listed" ("repository_id", "ref_key", "list_path", "name", "position", "entry")
SELECT "list"."repository_id", "list"."ref_key", "list"."list_path", "each"."entry" ->> 'name', "each"."position" - 1, "each"."entry"::text
FROM "public_plugin_listing" AS "list", LATERAL json_array_elements("list"."marketplace"::json -> 'plugins') WITH ORDINALITY AS "each"("entry", "position")
WHERE "list"."marketplace" !~ '\\u(0000|d[89a-f])';--> statement-breakpoint
UPDATE "public_plugin_listing" SET
	"plugin_count" = coalesce(json_array_length("marketplace"::json -> 'plugins'), 0),
	"marketplace" = json_strip_nulls(json_build_object(
		'name', "marketplace"::json -> 'name',
		'description', "marketplace"::json -> 'description',
		'owner', "marketplace"::json -> 'owner'
	))::text
WHERE "marketplace" !~ '\\u(0000|d[89a-f])';--> statement-breakpoint
UPDATE "public_plugin_listing" SET
	"marketplace" = json_build_object('name', "repository", 'description', '')::text,
	"commit" = '', "sync_state" = 'syncing', "sync_problem" = NULL, "sync_started_at" = NULL, "next_sync_at" = NULL
WHERE "marketplace" ~ '\\u(0000|d[89a-f])';--> statement-breakpoint
-- What GitHub did not answer for was kept as refused: it is not read. A refusal about a repository was
-- kept as one about its files: it names no files now, so it is asked again.
DELETE FROM "public_plugin_entry" WHERE "state" = 'refused' AND "problem" LIKE 'GitHub did not answer for it%';--> statement-breakpoint
DELETE FROM "plugin_entry" WHERE "state" = 'refused' AND "problem" LIKE 'GitHub did not answer for it%';--> statement-breakpoint
UPDATE "public_plugin_entry" SET "repository" = NULL, "repository_key" = NULL, "commit" = NULL, "path" = NULL, "bytes" = 0
WHERE "state" = 'refused' AND "problem" LIKE 'This plugin is in a private repository of its own.%';--> statement-breakpoint
UPDATE "plugin_entry" SET "repository" = NULL, "repository_key" = NULL, "commit" = NULL, "path" = NULL, "bytes" = 0
WHERE "state" = 'refused' AND "problem" LIKE 'This plugin is in a private repository of its own.%';
