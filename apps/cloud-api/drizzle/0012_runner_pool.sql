CREATE TABLE "pool_runner" (
	"runner_id" text PRIMARY KEY NOT NULL,
	"pool" text NOT NULL,
	"harnesses" text NOT NULL,
	"slots" integer NOT NULL,
	"takeovers" boolean NOT NULL,
	"asked_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runner_lease" (
	"workspace_id" text NOT NULL,
	"session_id" text PRIMARY KEY NOT NULL,
	"pool" text DEFAULT 'shared' NOT NULL,
	"harness" text NOT NULL,
	"number" integer DEFAULT 0 NOT NULL,
	"runner_id" text,
	"expires_at" bigint,
	"renewed_at" bigint,
	"takeover" boolean DEFAULT false NOT NULL,
	"queued_at" bigint NOT NULL,
	"offered_at" bigint,
	"stop_asked" boolean DEFAULT false NOT NULL,
	"stop_told_at" bigint,
	"sandbox_id" text,
	"git_installation_id" bigint,
	"git_repository_id" bigint,
	"git_token_expires_at" bigint,
	"agent_run" text,
	CONSTRAINT "runner_lease_number_check" CHECK ("runner_lease"."number" >= 0),
	CONSTRAINT "runner_lease_held_check" CHECK (("runner_lease"."runner_id" is null) = ("runner_lease"."expires_at" is null)),
	CONSTRAINT "runner_lease_git_pin_check" CHECK (("runner_lease"."git_installation_id" is null) = ("runner_lease"."git_repository_id" is null))
);
--> statement-breakpoint
ALTER TABLE "conversation_record" ADD COLUMN "events_held" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "conversation_record" ADD COLUMN "documents_held" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "runner_lease" ADD CONSTRAINT "runner_lease_session_fk" FOREIGN KEY ("session_id") REFERENCES "public"."cloud_session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pool_runner_pool_asked_idx" ON "pool_runner" USING btree ("pool","asked_at");--> statement-breakpoint
CREATE INDEX "runner_lease_waiting_idx" ON "runner_lease" USING btree ("pool","queued_at") WHERE "runner_lease"."runner_id" is null;--> statement-breakpoint
CREATE INDEX "runner_lease_runner_idx" ON "runner_lease" USING btree ("runner_id");--> statement-breakpoint
CREATE INDEX "runner_lease_workspace_idx" ON "runner_lease" USING btree ("workspace_id");