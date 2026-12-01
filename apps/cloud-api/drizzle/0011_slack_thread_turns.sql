ALTER TABLE "slack_app" ADD COLUMN "scopes" text[];--> statement-breakpoint
ALTER TABLE "slack_request" ADD COLUMN "turn" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "slack_request" ADD COLUMN "taken" text[] DEFAULT '{}'::text[] NOT NULL;