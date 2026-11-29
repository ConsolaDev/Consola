CREATE TABLE "invitation_send" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"invitation_id" text NOT NULL,
	"sender_id" text NOT NULL,
	"sent_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invitation_team" (
	"workspace_id" text NOT NULL,
	"invitation_id" text NOT NULL,
	"team_id" text NOT NULL,
	"held_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitation_team_invitation_id_team_id_pk" PRIMARY KEY("invitation_id","team_id")
);
--> statement-breakpoint
ALTER TABLE "invitation" ADD COLUMN "token_hash" text NOT NULL;--> statement-breakpoint
ALTER TABLE "invitation" ADD COLUMN "email_status" text DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "invitation" ADD COLUMN "email_sent_at" timestamp;--> statement-breakpoint
ALTER TABLE "invitation_send" ADD CONSTRAINT "invitation_send_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation_send" ADD CONSTRAINT "invitation_send_invitation_id_invitation_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."invitation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation_send" ADD CONSTRAINT "invitation_send_sender_id_user_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation_team" ADD CONSTRAINT "invitation_team_team_fk" FOREIGN KEY ("workspace_id","team_id") REFERENCES "public"."team"("workspace_id","team_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invitation_send_sender_idx" ON "invitation_send" USING btree ("sender_id","sent_at");--> statement-breakpoint
CREATE INDEX "invitation_send_organization_idx" ON "invitation_send" USING btree ("organization_id","sent_at");--> statement-breakpoint
CREATE INDEX "invitation_send_invitation_idx" ON "invitation_send" USING btree ("invitation_id","sent_at");--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_token_hash_unique" UNIQUE("token_hash");--> statement-breakpoint
-- One pending invitation per workspace and email, whatever the email's case. A partial index
-- Better Auth's generator cannot write (`ONLY_IN_THE_CHAIN` in src/persistence/database.test.ts).
CREATE UNIQUE INDEX "invitation_pending_email_unique" ON "invitation" USING btree ("organization_id", lower("email")) WHERE "status" = 'pending';
