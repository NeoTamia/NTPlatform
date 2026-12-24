CREATE SCHEMA "plugin_broken";
--> statement-breakpoint
CREATE TABLE "plugin_broken"."entries" (
	"id" uuid PRIMARY KEY,
	"body" no_such_type NOT NULL
);
