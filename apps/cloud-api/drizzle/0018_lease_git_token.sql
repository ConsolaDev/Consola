ALTER TABLE "runner_lease" ADD COLUMN "git_token_sealed" text;--> statement-breakpoint
ALTER TABLE "runner_lease" ADD COLUMN "git_token_number" integer;--> statement-breakpoint
ALTER TABLE "runner_lease" ADD CONSTRAINT "runner_lease_git_token_check" CHECK (("runner_lease"."git_token_sealed" is null) = ("runner_lease"."git_token_number" is null));