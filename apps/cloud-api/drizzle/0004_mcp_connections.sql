CREATE TABLE "connection_grant" (
	"workspace_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"factory_id" text NOT NULL,
	"access" text NOT NULL,
	"resources" text,
	"granted_by" text NOT NULL,
	"granted_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "connection_grant_pk" PRIMARY KEY("workspace_id","connection_id","factory_id")
);
--> statement-breakpoint
CREATE TABLE "connection_secret" (
	"workspace_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"role" text NOT NULL,
	"purpose" text NOT NULL,
	"sealed" text NOT NULL,
	"key_id" text NOT NULL,
	"expires_at" timestamp (3) with time zone,
	"granted_by" text NOT NULL,
	CONSTRAINT "connection_secret_pk" PRIMARY KEY("workspace_id","connection_id","role","purpose")
);
--> statement-breakpoint
CREATE TABLE "connection_tools" (
	"workspace_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"tools" text NOT NULL,
	"tools_hash" text NOT NULL,
	"read_at" timestamp (3) with time zone NOT NULL,
	"live_hash" text,
	"live_seen_at" timestamp (3) with time zone,
	CONSTRAINT "connection_tools_pk" PRIMARY KEY("workspace_id","connection_id")
);
--> statement-breakpoint
CREATE TABLE "connection" (
	"workspace_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"provider" text NOT NULL,
	"factory_id" text,
	"name" text NOT NULL,
	"display_name" text NOT NULL,
	"host" text,
	"external_id" text,
	"tenant_ref" text,
	"endpoint_id" text,
	"settings" text NOT NULL,
	"health" text DEFAULT 'unchecked' NOT NULL,
	"connected_by" text NOT NULL,
	"connected_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "connection_workspace_id_connection_id_pk" PRIMARY KEY("workspace_id","connection_id")
);
--> statement-breakpoint
CREATE TABLE "mcp_call" (
	"workspace_id" text NOT NULL,
	"call_id" text NOT NULL,
	"session_id" text NOT NULL,
	"factory_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"server" text NOT NULL,
	"tool" text NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"duration_ms" integer NOT NULL,
	"outcome" text NOT NULL,
	"refusal" text,
	"response_bytes" integer,
	CONSTRAINT "mcp_call_pk" PRIMARY KEY("workspace_id","call_id")
);
--> statement-breakpoint
ALTER TABLE "connection_grant" ADD CONSTRAINT "connection_grant_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connection"("workspace_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_grant" ADD CONSTRAINT "connection_grant_factory_fk" FOREIGN KEY ("workspace_id","factory_id") REFERENCES "public"."factory"("workspace_id","factory_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_secret" ADD CONSTRAINT "connection_secret_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connection"("workspace_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_tools" ADD CONSTRAINT "connection_tools_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connection"("workspace_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection" ADD CONSTRAINT "connection_factory_fk" FOREIGN KEY ("workspace_id","factory_id") REFERENCES "public"."factory"("workspace_id","factory_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_call" ADD CONSTRAINT "mcp_call_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connection"("workspace_id","connection_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connection_grant_factory_idx" ON "connection_grant" USING btree ("workspace_id","factory_id");--> statement-breakpoint
CREATE UNIQUE INDEX "connection_workspace_name" ON "connection" USING btree ("workspace_id","provider","name") WHERE "connection"."factory_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "connection_factory_name" ON "connection" USING btree ("workspace_id","factory_id","provider","name") WHERE "connection"."factory_id" is not null;--> statement-breakpoint
CREATE INDEX "mcp_call_connection_idx" ON "mcp_call" USING btree ("workspace_id","connection_id","started_at");