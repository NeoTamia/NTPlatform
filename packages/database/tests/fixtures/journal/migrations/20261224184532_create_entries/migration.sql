CREATE SCHEMA "plugin_journal";
--> statement-breakpoint
CREATE TABLE "plugin_journal"."entries" (
	"id" uuid PRIMARY KEY,
	"body" text NOT NULL
);
