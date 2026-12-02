-- Nothing before this made a token, and one lasts 12 hours at most: a row without its agent is dropped.
DELETE FROM "relay_token";--> statement-breakpoint
ALTER TABLE "relay_token" ADD COLUMN "agent" text NOT NULL;--> statement-breakpoint
ALTER TABLE "relay_token" DROP CONSTRAINT "relay_token_pk";
--> statement-breakpoint
ALTER TABLE "relay_token" ADD CONSTRAINT "relay_token_pk" PRIMARY KEY("workspace_id","session_id","agent");