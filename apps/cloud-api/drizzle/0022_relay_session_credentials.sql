ALTER TABLE "runner_lease" ADD COLUMN "relay_token_sealed" text;--> statement-breakpoint
ALTER TABLE "relay_token" ADD COLUMN "git_installation_id" bigint;--> statement-breakpoint
ALTER TABLE "relay_token" ADD COLUMN "git_repository_id" bigint;--> statement-breakpoint
ALTER TABLE "relay_token" ADD COLUMN "git_token_sealed" text;--> statement-breakpoint
ALTER TABLE "relay_token" ADD COLUMN "git_token_expires_at" bigint;--> statement-breakpoint
ALTER TABLE "relay_token" ADD CONSTRAINT "relay_token_git_pin_check" CHECK (("relay_token"."git_installation_id" is null) = ("relay_token"."git_repository_id" is null));--> statement-breakpoint
ALTER TABLE "relay_token" ADD CONSTRAINT "relay_token_git_token_check" CHECK (("relay_token"."git_token_sealed" is null) = ("relay_token"."git_token_expires_at" is null));