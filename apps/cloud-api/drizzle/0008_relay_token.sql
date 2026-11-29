CREATE TABLE "relay_token" (
	"workspace_id" text NOT NULL,
	"session_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"servers" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "relay_token_pk" PRIMARY KEY("workspace_id","session_id")
);
--> statement-breakpoint
ALTER TABLE "mcp_call" ALTER COLUMN "tool" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "relay_token" ADD CONSTRAINT "relay_token_session_fk" FOREIGN KEY ("session_id") REFERENCES "public"."cloud_session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "relay_token_hash" ON "relay_token" USING btree ("token_hash");