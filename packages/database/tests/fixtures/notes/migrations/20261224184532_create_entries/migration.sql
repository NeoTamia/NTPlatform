CREATE SCHEMA "plugin_notes";
--> statement-breakpoint
CREATE TABLE "plugin_notes"."entries" (
	"id" uuid PRIMARY KEY,
	"body" text NOT NULL
);
