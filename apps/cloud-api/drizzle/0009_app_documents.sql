CREATE TABLE "conversation_record_app_document_content" (
	"workspace_id" text NOT NULL,
	"session_id" text NOT NULL,
	"sha256" text NOT NULL,
	"bytes" integer NOT NULL,
	"content" "bytea" NOT NULL,
	CONSTRAINT "conversation_record_app_document_content_session_id_sha256_pk" PRIMARY KEY("session_id","sha256"),
	CONSTRAINT "conversation_record_app_document_content_workspace_unique" UNIQUE("workspace_id","session_id","sha256"),
	CONSTRAINT "conversation_record_app_document_content_bytes_check" CHECK ("conversation_record_app_document_content"."bytes" = octet_length("conversation_record_app_document_content"."content") and "conversation_record_app_document_content"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "conversation_record_app_document" (
	"workspace_id" text NOT NULL,
	"session_id" text NOT NULL,
	"attachment_id" text NOT NULL,
	"sha256" text NOT NULL,
	"csp" text,
	CONSTRAINT "conversation_record_app_document_session_id_attachment_id_pk" PRIMARY KEY("session_id","attachment_id")
);
--> statement-breakpoint
ALTER TABLE "conversation_record_app_document_content" ADD CONSTRAINT "conversation_record_app_document_content_record_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."conversation_record"("workspace_id","session_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_record_app_document" ADD CONSTRAINT "conversation_record_app_document_content_fk" FOREIGN KEY ("workspace_id","session_id","sha256") REFERENCES "public"."conversation_record_app_document_content"("workspace_id","session_id","sha256") ON DELETE cascade ON UPDATE no action;