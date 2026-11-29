CREATE TABLE "conversation_record_batch" (
	"workspace_id" text NOT NULL,
	"session_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"part" text NOT NULL,
	CONSTRAINT "conversation_record_batch_session_id_sequence_pk" PRIMARY KEY("session_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "conversation_record" (
	"workspace_id" text NOT NULL,
	"session_id" text PRIMARY KEY NOT NULL,
	"held" integer NOT NULL,
	"bytes" integer NOT NULL,
	"sealed" boolean DEFAULT false NOT NULL,
	"sealed_by" text,
	"refusal" text,
	"record" text,
	"dropped_app_documents" text,
	"unreadable" text,
	CONSTRAINT "conversation_record_workspace_session_unique" UNIQUE("workspace_id","session_id"),
	CONSTRAINT "conversation_record_copy_check" CHECK ("conversation_record"."held" >= 1 and "conversation_record"."bytes" >= 0),
	CONSTRAINT "conversation_record_sealed_by_check" CHECK ("conversation_record"."sealed" = ("conversation_record"."sealed_by" is not null) and ("conversation_record"."sealed_by" is null or "conversation_record"."sealed_by" in ('runner', 'consola')) and ("conversation_record"."refusal" is null or "conversation_record"."sealed_by" = 'consola')),
	CONSTRAINT "conversation_record_outcome_check" CHECK (("conversation_record"."sealed" or ("conversation_record"."record" is null and "conversation_record"."unreadable" is null)) and (not "conversation_record"."sealed" or (("conversation_record"."record" is null) <> ("conversation_record"."unreadable" is null))) and (("conversation_record"."record" is null) = ("conversation_record"."dropped_app_documents" is null)))
);
--> statement-breakpoint
ALTER TABLE "conversation_record_batch" ADD CONSTRAINT "conversation_record_batch_record_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."conversation_record"("workspace_id","session_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_record" ADD CONSTRAINT "conversation_record_session_fk" FOREIGN KEY ("session_id") REFERENCES "public"."cloud_session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_record_unsealed_idx" ON "conversation_record" USING btree ("workspace_id") WHERE not "conversation_record"."sealed";