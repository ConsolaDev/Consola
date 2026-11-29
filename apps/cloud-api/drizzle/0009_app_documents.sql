CREATE TABLE "conversation_record_app_document" (
	"workspace_id" text NOT NULL,
	"session_id" text NOT NULL,
	"attachment_id" text NOT NULL,
	"sha256" text NOT NULL,
	"bytes" integer NOT NULL,
	"csp" text,
	"content" "bytea" NOT NULL,
	CONSTRAINT "conversation_record_app_document_session_id_attachment_id_pk" PRIMARY KEY("session_id","attachment_id"),
	CONSTRAINT "conversation_record_app_document_bytes_check" CHECK ("conversation_record_app_document"."bytes" = octet_length("conversation_record_app_document"."content") and "conversation_record_app_document"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "conversation_record_app_document" ADD CONSTRAINT "conversation_record_app_document_record_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."conversation_record"("workspace_id","session_id") ON DELETE cascade ON UPDATE no action;