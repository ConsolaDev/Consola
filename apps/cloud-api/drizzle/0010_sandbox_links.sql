CREATE TABLE "cloud_session_link" (
	"workspace_id" text NOT NULL,
	"session_id" text NOT NULL,
	"port" integer NOT NULL,
	"url" text NOT NULL,
	"host_headers" text,
	"ends_by" bigint NOT NULL,
	"scope" text DEFAULT 'person' NOT NULL,
	"created_at" bigint NOT NULL,
	"scope_changed_at" bigint,
	"scope_changed_by" text,
	CONSTRAINT "cloud_session_link_pk" PRIMARY KEY("session_id","port"),
	CONSTRAINT "cloud_session_link_port_check" CHECK ("cloud_session_link"."port" between 1 and 65535),
	CONSTRAINT "cloud_session_link_scope_check" CHECK ("cloud_session_link"."scope" in ('person', 'workspace')),
	CONSTRAINT "cloud_session_link_scope_change_check" CHECK (("cloud_session_link"."scope_changed_at" is null) = ("cloud_session_link"."scope_changed_by" is null))
);
--> statement-breakpoint
ALTER TABLE "cloud_session_link" ADD CONSTRAINT "cloud_session_link_session_fk" FOREIGN KEY ("session_id") REFERENCES "public"."cloud_session"("id") ON DELETE cascade ON UPDATE no action;