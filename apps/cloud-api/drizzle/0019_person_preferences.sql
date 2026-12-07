CREATE TABLE "person_preference" (
	"user_id" text PRIMARY KEY NOT NULL,
	"theme" text NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "person_preference" ADD CONSTRAINT "person_preference_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;