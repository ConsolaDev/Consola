CREATE TABLE "plugin_file" (
	"workspace_id" text NOT NULL,
	"install_id" text NOT NULL,
	"path" text NOT NULL,
	"content" text,
	CONSTRAINT "plugin_file_pk" PRIMARY KEY("workspace_id","install_id","path")
);
--> statement-breakpoint
CREATE TABLE "plugin_install" (
	"workspace_id" text NOT NULL,
	"install_id" text NOT NULL,
	"marketplace_id" text NOT NULL,
	"name" text NOT NULL,
	"repository" text NOT NULL,
	"commit" text NOT NULL,
	"path" text NOT NULL,
	"digest" text NOT NULL,
	"plugin" text NOT NULL,
	"installed_by" text NOT NULL,
	"installed_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "plugin_install_pk" PRIMARY KEY("workspace_id","install_id")
);
--> statement-breakpoint
CREATE TABLE "plugin_marketplace" (
	"workspace_id" text NOT NULL,
	"marketplace_id" text NOT NULL,
	"repository" text NOT NULL,
	"repository_key" text NOT NULL,
	"repository_id" bigint NOT NULL,
	"ref" text,
	"private" boolean NOT NULL,
	"commit" text NOT NULL,
	"read_at" timestamp (3) with time zone NOT NULL,
	"marketplace" text NOT NULL,
	"problems" text NOT NULL,
	"latest" text NOT NULL,
	"added_by" text NOT NULL,
	"added_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "plugin_marketplace_pk" PRIMARY KEY("workspace_id","marketplace_id")
);
--> statement-breakpoint
ALTER TABLE "github_token_mint" DROP CONSTRAINT "github_token_mint_purpose_check";--> statement-breakpoint
ALTER TABLE "plugin_file" ADD CONSTRAINT "plugin_file_install_fk" FOREIGN KEY ("workspace_id","install_id") REFERENCES "public"."plugin_install"("workspace_id","install_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_install" ADD CONSTRAINT "plugin_install_marketplace_fk" FOREIGN KEY ("workspace_id","marketplace_id") REFERENCES "public"."plugin_marketplace"("workspace_id","marketplace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_install_name" ON "plugin_install" USING btree ("workspace_id","marketplace_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_marketplace_repository" ON "plugin_marketplace" USING btree ("workspace_id","repository_key");--> statement-breakpoint
ALTER TABLE "github_token_mint" ADD CONSTRAINT "github_token_mint_purpose_check" CHECK ("github_token_mint"."purpose" in ('review-run', 'factory-pull', 'factory-save', 'plugin-read'));