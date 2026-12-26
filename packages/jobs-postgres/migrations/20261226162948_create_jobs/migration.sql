CREATE SCHEMA "ntplatform_jobs";
--> statement-breakpoint
CREATE TYPE "ntplatform_jobs"."job_state" AS ENUM('waiting', 'active', 'waiting-children', 'completed', 'failed');--> statement-breakpoint
CREATE TABLE "ntplatform_jobs"."jobs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ntplatform_jobs"."jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"plugin" text NOT NULL,
	"queue" text NOT NULL,
	"key" text,
	"state" "ntplatform_jobs"."job_state" NOT NULL,
	"payload" jsonb NOT NULL,
	"result" jsonb,
	"error_type" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer NOT NULL,
	"backoff_type" text NOT NULL,
	"backoff_ms" integer NOT NULL,
	"max_backoff_ms" integer NOT NULL,
	"stalls" integer DEFAULT 0 NOT NULL,
	"run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lock_token" uuid,
	"locked_until" timestamp with time zone,
	"parent_id" bigint,
	"pending_children" integer DEFAULT 0 NOT NULL,
	"on_child_failure" text DEFAULT 'fail' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ntplatform_jobs"."rate_limits" (
	"plugin" text,
	"limiter" text,
	"window_started_at" timestamp with time zone,
	"window_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limits_pkey" PRIMARY KEY("plugin","limiter")
);
--> statement-breakpoint
CREATE TABLE "ntplatform_jobs"."schedules" (
	"plugin" text,
	"queue" text,
	"name" text,
	"cron" text NOT NULL,
	"timezone" text NOT NULL,
	"payload" jsonb NOT NULL,
	"max_attempts" integer NOT NULL,
	"backoff_type" text NOT NULL,
	"backoff_ms" integer NOT NULL,
	"max_backoff_ms" integer NOT NULL,
	"next_run_at" timestamp with time zone NOT NULL,
	CONSTRAINT "schedules_pkey" PRIMARY KEY("plugin","queue","name")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_key_unique" ON "ntplatform_jobs"."jobs" ("plugin","queue","key") WHERE "key" is not null;--> statement-breakpoint
CREATE INDEX "jobs_ready_idx" ON "ntplatform_jobs"."jobs" ("plugin","queue","run_at","id") WHERE "state" = 'waiting';--> statement-breakpoint
CREATE INDEX "jobs_leases_idx" ON "ntplatform_jobs"."jobs" ("plugin","queue","locked_until") WHERE "state" = 'active';--> statement-breakpoint
CREATE INDEX "jobs_parent_idx" ON "ntplatform_jobs"."jobs" ("parent_id");--> statement-breakpoint
CREATE INDEX "jobs_finished_idx" ON "ntplatform_jobs"."jobs" ("finished_at") WHERE "parent_id" is null and "state" in ('completed', 'failed');--> statement-breakpoint
ALTER TABLE "ntplatform_jobs"."jobs" ADD CONSTRAINT "jobs_parent_id_jobs_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "ntplatform_jobs"."jobs"("id") ON DELETE CASCADE;