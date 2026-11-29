-- One member row per person and workspace. Better Auth's generator cannot write a composite
-- index, and auth-schema.ts is never edited by hand, so the index is made here alone
-- (`ONLY_IN_THE_CHAIN` in src/persistence/database.test.ts). Any person a database holds twice
-- in one workspace keeps their earliest row (by created_at, then id), and the rest go first.
DELETE FROM "member" AS "later"
USING "member" AS "earlier"
WHERE "earlier"."organization_id" = "later"."organization_id"
  AND "earlier"."user_id" = "later"."user_id"
  AND ("earlier"."created_at", "earlier"."id") < ("later"."created_at", "later"."id");
--> statement-breakpoint
CREATE UNIQUE INDEX "member_organization_user_unique" ON "member" USING btree ("organization_id","user_id");
