-- The steps engine went on 2026-11-28. Every run is now an agent run: a request handed to an agent
-- of a factory's team, whose conversation is a cloud session. This drops what only the steps
-- engine wrote (approvals, a request's runs, steps, a request's budget, spend and question) and
-- deletes the runs no agent run is: an automation run, a request no session holds, one in a status
-- or on a trigger only the steps engine had, waiting on a run, or about an issue. Only the old demo
-- seed ever wrote those. Every agent run stays, and keeps the agent that takes its first turn,
-- which its one step named. Its phase is its status's (an agent run has no runs to roll up).
ALTER TABLE "run_approval" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "run_approval" CASCADE;--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_parent_fk";
--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_factory_run_unique";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_kind_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_waiting_on_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_request_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_parent_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_conversation_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_status_check";--> statement-breakpoint
ALTER TABLE "run" DROP CONSTRAINT "run_trigger_check";--> statement-breakpoint
DELETE FROM "run"
WHERE "kind" <> 'request'
  OR "conversation_session_id" IS NULL
  OR "request_text" IS NULL
  OR "status" NOT IN ('queued', 'running', 'waiting', 'completed', 'failed', 'cancelled')
  OR "trigger" NOT IN ('event', 'manual')
  OR "waiting_on" IS DISTINCT FROM (CASE WHEN "status" = 'waiting' THEN 'person' END)
  OR "item"->>'kind' = 'issue'
  OR "steps"->0->>'agent' IS NULL;--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "agent" text;--> statement-breakpoint
UPDATE "run"
SET "agent" = "steps"->0->>'agent',
  "phase" = CASE "status"
    WHEN 'waiting' THEN 'needs-you'
    WHEN 'completed' THEN 'completed'
    WHEN 'failed' THEN 'failed'
    WHEN 'cancelled' THEN 'stopped'
    ELSE 'active'
  END;--> statement-breakpoint
ALTER TABLE "run" ALTER COLUMN "agent" SET NOT NULL;--> statement-breakpoint
DROP INDEX "run_children_idx";--> statement-breakpoint
DROP INDEX "run_list_idx";--> statement-breakpoint
ALTER TABLE "run" ALTER COLUMN "request_text" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "run" ALTER COLUMN "conversation_session_id" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "run_list_idx" ON "run" USING btree ("workspace_id","created_at" DESC NULLS LAST,"run_id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "run" DROP COLUMN "parent_run_id";--> statement-breakpoint
ALTER TABLE "run" DROP COLUMN "parent_move";--> statement-breakpoint
ALTER TABLE "run" DROP COLUMN "kind";--> statement-breakpoint
ALTER TABLE "run" DROP COLUMN "automation";--> statement-breakpoint
ALTER TABLE "run" DROP COLUMN "waiting_on";--> statement-breakpoint
ALTER TABLE "run" DROP COLUMN "steps";--> statement-breakpoint
ALTER TABLE "run" DROP COLUMN "request";--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_status_check" CHECK ("run"."status" in ('queued', 'running', 'waiting', 'completed', 'failed', 'cancelled'));--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_trigger_check" CHECK ("run"."trigger" in ('event', 'manual'));
