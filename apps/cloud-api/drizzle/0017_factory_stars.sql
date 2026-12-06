CREATE TABLE "factory_star" (
	"workspace_id" text NOT NULL,
	"person_id" text NOT NULL,
	"factory_id" text NOT NULL,
	"starred_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "factory_star_workspace_id_person_id_factory_id_pk" PRIMARY KEY("workspace_id","person_id","factory_id")
);
--> statement-breakpoint
ALTER TABLE "factory_star" ADD CONSTRAINT "factory_star_factory_fk" FOREIGN KEY ("workspace_id","factory_id") REFERENCES "public"."factory"("workspace_id","factory_id") ON DELETE cascade ON UPDATE no action;