CREATE SCHEMA "plugin_stuck";
--> statement-breakpoint
CREATE TABLE "plugin_stuck"."entries" (
	"id" uuid PRIMARY KEY,
	"body" text NOT NULL
);
--> statement-breakpoint
SELECT pg_advisory_xact_lock(424242);
--> statement-breakpoint
CREATE TABLE "plugin_stuck"."labels" (
	"id" uuid PRIMARY KEY,
	"name" text NOT NULL
);
