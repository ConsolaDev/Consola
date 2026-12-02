CREATE TABLE "connection_refresh" (
	"workspace_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"holder" text NOT NULL,
	"until" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "connection_refresh_pk" PRIMARY KEY("workspace_id","connection_id")
);
--> statement-breakpoint
CREATE TABLE "connection_sign_in" (
	"workspace_id" text NOT NULL,
	"sign_in_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"person_id" text NOT NULL,
	"auth_session_id" text NOT NULL,
	"url" text NOT NULL,
	"settings" text NOT NULL,
	"verifier" text NOT NULL,
	"client_secret" text,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "connection_sign_in_pk" PRIMARY KEY("workspace_id","sign_in_id")
);
--> statement-breakpoint
ALTER TABLE "connection" ADD COLUMN "reconnect_reason" text;--> statement-breakpoint
ALTER TABLE "connection_refresh" ADD CONSTRAINT "connection_refresh_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connection"("workspace_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_sign_in" ADD CONSTRAINT "connection_sign_in_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connection"("workspace_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connection_sign_in_id" ON "connection_sign_in" USING btree ("sign_in_id");--> statement-breakpoint
CREATE UNIQUE INDEX "connection_sign_in_person" ON "connection_sign_in" USING btree ("workspace_id","connection_id","person_id");--> statement-breakpoint
CREATE INDEX "connection_sign_in_expires_idx" ON "connection_sign_in" USING btree ("expires_at");