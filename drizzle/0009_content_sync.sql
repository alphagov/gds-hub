-- The content sync's own records (Phase 16c): one row for each manifest the
-- endpoint is given, and the token IDs it has already accepted. Hand-written,
-- like 0008_search_kind.sql. Additive only: two new tables, nothing the
-- running code reads is changed.
--
-- Statuses and modes are checked text rather than enums, so a later value can
-- be added without changing a type the running code depends on.

CREATE TABLE "content_sync_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "content_sync_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"environment" varchar(16) NOT NULL,
	"commit_sha" varchar(40) NOT NULL,
	"manifest_key" varchar(255) NOT NULL,
	"manifest_sha256" varchar(64) NOT NULL,
	"mode" varchar(8),
	"claimed_pr" integer,
	"claimed_subject" varchar(200),
	"sequence" bigint,
	"status" varchar(16) DEFAULT 'queued' NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"pages_created" integer DEFAULT 0 NOT NULL,
	"pages_updated" integer DEFAULT 0 NOT NULL,
	"pages_moved" integer DEFAULT 0 NOT NULL,
	"pages_removed" integer DEFAULT 0 NOT NULL,
	"pages_unchanged" integer DEFAULT 0 NOT NULL,
	"redirects_written" integer DEFAULT 0 NOT NULL,
	"error_summary" varchar(500),
	"applied_files" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "content_sync_runs_environment" CHECK ("content_sync_runs"."environment" IN ('development', 'production')),
	CONSTRAINT "content_sync_runs_commit_format" CHECK ("content_sync_runs"."commit_sha" ~ '^[0-9a-f]{40}$'),
	CONSTRAINT "content_sync_runs_manifest_sha256_format" CHECK ("content_sync_runs"."manifest_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "content_sync_runs_mode" CHECK ("content_sync_runs"."mode" IS NULL OR "content_sync_runs"."mode" IN ('apply', 'reset')),
	CONSTRAINT "content_sync_runs_status" CHECK ("content_sync_runs"."status" IN ('queued', 'running', 'succeeded', 'failed', 'refused'))
);
--> statement-breakpoint
CREATE TABLE "content_sync_seen_jtis" (
	"jti" varchar(128) PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "content_sync_runs_one_queued" ON "content_sync_runs" USING btree ("environment") WHERE "content_sync_runs"."status" = 'queued';--> statement-breakpoint
CREATE UNIQUE INDEX "content_sync_runs_one_running" ON "content_sync_runs" USING btree ("environment") WHERE "content_sync_runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "content_sync_runs_environment_status_idx" ON "content_sync_runs" USING btree ("environment","status","sequence");--> statement-breakpoint
CREATE INDEX "content_sync_seen_jtis_expires_at_idx" ON "content_sync_seen_jtis" USING btree ("expires_at");
