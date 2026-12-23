CREATE TABLE "integration_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid,
	"token_id" uuid,
	"request_id" uuid NOT NULL,
	"transport" varchar(8) NOT NULL,
	"method" varchar(8) NOT NULL,
	"route" varchar(128) NOT NULL,
	"tool" varchar(64),
	"status" integer NOT NULL,
	"outcome" varchar(16) NOT NULL,
	"error_code" varchar(64),
	"error_message" varchar(500),
	"entity_type" varchar(32),
	"entity_id" uuid,
	"idempotency_key" varchar(255),
	"replayed" boolean DEFAULT false NOT NULL,
	"duration_ms" integer NOT NULL,
	"ip" varchar(64),
	"user_agent" varchar(255),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration_idempotency" (
	"token_id" uuid NOT NULL,
	"key" varchar(255) NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"status" integer NOT NULL,
	"response" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_idempotency_token_id_key_pk" PRIMARY KEY("token_id","key")
);
--> statement-breakpoint
CREATE TABLE "integration_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" varchar(120) NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"scopes" text[] NOT NULL,
	"project_ids" uuid[],
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "activity_log" ADD COLUMN "integration_token_id" uuid;--> statement-breakpoint
ALTER TABLE "activity_log" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "integration_audit_log" ADD CONSTRAINT "integration_audit_log_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_audit_log" ADD CONSTRAINT "integration_audit_log_token_id_integration_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."integration_tokens"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_idempotency" ADD CONSTRAINT "integration_idempotency_token_id_integration_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."integration_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_tokens" ADD CONSTRAINT "integration_tokens_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_tokens" ADD CONSTRAINT "integration_tokens_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "integration_audit_org_created_idx" ON "integration_audit_log" USING btree ("organization_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "integration_audit_token_created_idx" ON "integration_audit_log" USING btree ("token_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "integration_audit_issues_idx" ON "integration_audit_log" USING btree ("organization_id","created_at" DESC NULLS LAST) WHERE "integration_audit_log"."outcome" <> 'ok';--> statement-breakpoint
CREATE UNIQUE INDEX "integration_tokens_hash_uq" ON "integration_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "integration_tokens_org_idx" ON "integration_tokens" USING btree ("organization_id");--> statement-breakpoint
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_integration_token_id_integration_tokens_id_fk" FOREIGN KEY ("integration_token_id") REFERENCES "public"."integration_tokens"("id") ON DELETE set null ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "change_xid" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "tasks_org_change_xid_idx" ON "tasks" USING btree ("organization_id","change_xid","id");--> statement-breakpoint
-- Hand-written (drizzle-kit does not track triggers). Every insert/update stamps the
-- writing transaction's id, so the integration change feed can page in commit-safe order:
-- it only returns rows whose xid is below the oldest still-running transaction. Needs Postgres 13+.
CREATE OR REPLACE FUNCTION "tasks_stamp_change_xid"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.change_xid := pg_current_xact_id()::text::bigint;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "tasks_stamp_change_xid" BEFORE INSERT OR UPDATE ON "tasks" FOR EACH ROW EXECUTE FUNCTION "tasks_stamp_change_xid"();
