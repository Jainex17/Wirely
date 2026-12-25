CREATE TABLE "project_agent_waits" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"wait_id" uuid,
	"request_id" text,
	"listening_until" timestamp with time zone,
	"quiet_waits" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_comment_sends" (
	"comment_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "project_agent_waits" ADD CONSTRAINT "project_agent_waits_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_comment_sends" ADD CONSTRAINT "project_comment_sends_comment_id_project_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."project_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_comment_sends" ADD CONSTRAINT "project_comment_sends_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_comment_sends_project_id_idx" ON "project_comment_sends" USING btree ("project_id");