CREATE SCHEMA "plugin_slow";
--> statement-breakpoint
SELECT pg_sleep(0.4);
--> statement-breakpoint
CREATE TABLE "plugin_slow"."entries" (
	"id" uuid PRIMARY KEY,
	"body" text NOT NULL
);
