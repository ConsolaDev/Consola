CREATE TABLE "workspace_model_key" (
	"workspace_id" text NOT NULL,
	"harness" text NOT NULL,
	"sealed" text NOT NULL,
	"set_by" text NOT NULL,
	"set_at" bigint NOT NULL,
	CONSTRAINT "workspace_model_key_workspace_id_harness_pk" PRIMARY KEY("workspace_id","harness"),
	CONSTRAINT "workspace_model_key_harness_check" CHECK ("workspace_model_key"."harness" in ('claude', 'codex'))
);
