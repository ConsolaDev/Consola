CREATE TABLE "plugin_content_file" (
	"workspace_id" text NOT NULL,
	"marketplace_id" text NOT NULL,
	"commit" text NOT NULL,
	"path" text NOT NULL,
	"file_path" text NOT NULL,
	"sha256" text,
	CONSTRAINT "plugin_content_file_pk" PRIMARY KEY("workspace_id","marketplace_id","commit","path","file_path")
);
--> statement-breakpoint
CREATE TABLE "plugin_content" (
	"workspace_id" text NOT NULL,
	"marketplace_id" text NOT NULL,
	"commit" text NOT NULL,
	"path" text NOT NULL,
	"state" text NOT NULL,
	"problem" text,
	"digest" text,
	"bytes" integer NOT NULL,
	"found_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "plugin_content_pk" PRIMARY KEY("workspace_id","marketplace_id","commit","path")
);
--> statement-breakpoint
CREATE TABLE "plugin_entry" (
	"workspace_id" text NOT NULL,
	"marketplace_id" text NOT NULL,
	"name" text NOT NULL,
	"state" text NOT NULL,
	"home" text,
	"repository" text,
	"repository_key" text,
	"commit" text,
	"path" text,
	"digest" text,
	"bytes" integer,
	"problem" text,
	"summary" text,
	"checked_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "plugin_entry_pk" PRIMARY KEY("workspace_id","marketplace_id","name")
);
--> statement-breakpoint
CREATE TABLE "plugin_install" (
	"workspace_id" text NOT NULL,
	"install_id" text NOT NULL,
	"marketplace_id" text NOT NULL,
	"name" text NOT NULL,
	"home" text NOT NULL,
	"repository" text NOT NULL,
	"repository_key" text NOT NULL,
	"commit" text NOT NULL,
	"path" text NOT NULL,
	"digest" text NOT NULL,
	"bytes" integer NOT NULL,
	"marketplace_repository" text NOT NULL,
	"for_run_digest" text NOT NULL,
	"carried" integer NOT NULL,
	"entry_digest" text NOT NULL,
	"facts" text NOT NULL,
	"entry" text NOT NULL,
	"plugin" text NOT NULL,
	"installed_by" text NOT NULL,
	"installed_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "plugin_install_pk" PRIMARY KEY("workspace_id","install_id")
);
--> statement-breakpoint
CREATE TABLE "plugin_listing" (
	"workspace_id" text NOT NULL,
	"marketplace_id" text NOT NULL,
	"commit" text NOT NULL,
	"read_at" timestamp (3) with time zone NOT NULL,
	"marketplace" text NOT NULL,
	"problems" text NOT NULL,
	"sync_state" text NOT NULL,
	"sync_problem" text,
	"synced_at" timestamp (3) with time zone,
	"synced_commit" text,
	"next_sync_at" timestamp (3) with time zone,
	"sync_started_at" timestamp (3) with time zone,
	"sync_round_at" timestamp (3) with time zone,
	"sync_wanted" boolean DEFAULT false NOT NULL,
	"installation_id" bigint NOT NULL,
	"access_lost" boolean DEFAULT false NOT NULL,
	CONSTRAINT "plugin_listing_pk" PRIMARY KEY("workspace_id","marketplace_id")
);
--> statement-breakpoint
CREATE TABLE "plugin_marketplace" (
	"workspace_id" text NOT NULL,
	"marketplace_id" text NOT NULL,
	"repository" text NOT NULL,
	"repository_id" bigint NOT NULL,
	"ref" text,
	"private" boolean NOT NULL,
	"added_by" text NOT NULL,
	"added_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "plugin_marketplace_pk" PRIMARY KEY("workspace_id","marketplace_id")
);
--> statement-breakpoint
CREATE TABLE "plugin_text" (
	"workspace_id" text NOT NULL,
	"marketplace_id" text NOT NULL,
	"sha256" text NOT NULL,
	"content" text NOT NULL,
	"bytes" integer NOT NULL,
	CONSTRAINT "plugin_text_pk" PRIMARY KEY("workspace_id","marketplace_id","sha256")
);
--> statement-breakpoint
CREATE TABLE "public_plugin_entry" (
	"repository_id" bigint NOT NULL,
	"ref_key" text NOT NULL,
	"name" text NOT NULL,
	"state" text NOT NULL,
	"repository" text,
	"repository_key" text,
	"commit" text,
	"path" text,
	"digest" text,
	"bytes" integer,
	"problem" text,
	"summary" text,
	"checked_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "public_plugin_entry_pk" PRIMARY KEY("repository_id","ref_key","name")
);
--> statement-breakpoint
CREATE TABLE "public_plugin_file_path" (
	"repository_key" text NOT NULL,
	"commit" text NOT NULL,
	"path" text NOT NULL,
	"file_path" text NOT NULL,
	"sha256" text,
	CONSTRAINT "public_plugin_file_path_pk" PRIMARY KEY("repository_key","commit","path","file_path")
);
--> statement-breakpoint
CREATE TABLE "public_plugin_file" (
	"sha256" text PRIMARY KEY NOT NULL,
	"content" text NOT NULL,
	"bytes" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "public_plugin_listing" (
	"repository_id" bigint NOT NULL,
	"ref_key" text NOT NULL,
	"ref" text,
	"repository" text NOT NULL,
	"commit" text NOT NULL,
	"read_at" timestamp (3) with time zone NOT NULL,
	"marketplace" text NOT NULL,
	"problems" text NOT NULL,
	"sync_state" text NOT NULL,
	"sync_problem" text,
	"synced_at" timestamp (3) with time zone,
	"synced_commit" text,
	"next_sync_at" timestamp (3) with time zone,
	"sync_started_at" timestamp (3) with time zone,
	"sync_round_at" timestamp (3) with time zone,
	"unused_since" timestamp (3) with time zone,
	CONSTRAINT "public_plugin_listing_pk" PRIMARY KEY("repository_id","ref_key")
);
--> statement-breakpoint
CREATE TABLE "public_plugin_repository" (
	"repository_key" text PRIMARY KEY NOT NULL,
	"repository_id" bigint,
	"public_at" timestamp (3) with time zone,
	"asked_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "public_plugin" (
	"repository_key" text NOT NULL,
	"commit" text NOT NULL,
	"path" text NOT NULL,
	"repository" text NOT NULL,
	"repository_id" bigint,
	"state" text NOT NULL,
	"problem" text,
	"digest" text,
	"bytes" integer NOT NULL,
	"read_at" timestamp (3) with time zone NOT NULL,
	"unused_since" timestamp (3) with time zone,
	CONSTRAINT "public_plugin_pk" PRIMARY KEY("repository_key","commit","path")
);
--> statement-breakpoint
ALTER TABLE "github_token_mint" DROP CONSTRAINT "github_token_mint_purpose_check";--> statement-breakpoint
ALTER TABLE "plugin_content_file" ADD CONSTRAINT "plugin_content_file_content_fk" FOREIGN KEY ("workspace_id","marketplace_id","commit","path") REFERENCES "public"."plugin_content"("workspace_id","marketplace_id","commit","path") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_content_file" ADD CONSTRAINT "plugin_content_file_text_fk" FOREIGN KEY ("workspace_id","marketplace_id","sha256") REFERENCES "public"."plugin_text"("workspace_id","marketplace_id","sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_content" ADD CONSTRAINT "plugin_content_marketplace_fk" FOREIGN KEY ("workspace_id","marketplace_id") REFERENCES "public"."plugin_marketplace"("workspace_id","marketplace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_entry" ADD CONSTRAINT "plugin_entry_listing_fk" FOREIGN KEY ("workspace_id","marketplace_id") REFERENCES "public"."plugin_listing"("workspace_id","marketplace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_install" ADD CONSTRAINT "plugin_install_marketplace_fk" FOREIGN KEY ("workspace_id","marketplace_id") REFERENCES "public"."plugin_marketplace"("workspace_id","marketplace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_listing" ADD CONSTRAINT "plugin_listing_marketplace_fk" FOREIGN KEY ("workspace_id","marketplace_id") REFERENCES "public"."plugin_marketplace"("workspace_id","marketplace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_text" ADD CONSTRAINT "plugin_text_marketplace_fk" FOREIGN KEY ("workspace_id","marketplace_id") REFERENCES "public"."plugin_marketplace"("workspace_id","marketplace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "public_plugin_entry" ADD CONSTRAINT "public_plugin_entry_listing_fk" FOREIGN KEY ("repository_id","ref_key") REFERENCES "public"."public_plugin_listing"("repository_id","ref_key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "public_plugin_file_path" ADD CONSTRAINT "public_plugin_file_path_plugin_fk" FOREIGN KEY ("repository_key","commit","path") REFERENCES "public"."public_plugin"("repository_key","commit","path") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "public_plugin_file_path" ADD CONSTRAINT "public_plugin_file_path_file_fk" FOREIGN KEY ("sha256") REFERENCES "public"."public_plugin_file"("sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "plugin_content_file_text" ON "plugin_content_file" USING btree ("workspace_id","marketplace_id","sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_install_name" ON "plugin_install" USING btree ("workspace_id","marketplace_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_marketplace_repository" ON "plugin_marketplace" USING btree ("workspace_id","repository_id");--> statement-breakpoint
CREATE INDEX "public_plugin_file_path_sha256" ON "public_plugin_file_path" USING btree ("sha256");--> statement-breakpoint
ALTER TABLE "github_token_mint" ADD CONSTRAINT "github_token_mint_purpose_check" CHECK ("github_token_mint"."purpose" in ('review-run', 'factory-pull', 'factory-save', 'plugin-read', 'session'));