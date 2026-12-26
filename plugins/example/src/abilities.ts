/**
 * The plugin's own authorization subject. Augmenting the SDK's `Subjects` makes `Note` part of
 * every platform ability, so the host's rules and the dashboard can grant it.
 *
 * @module
 */
import { defineRoles, type ActionOf } from "@neotamia/ntplatform-sdk/abilities";
import type { Note } from "./domain/notes";

/** What the plugin lets callers do to notes. Importing it also brings the augmentation below. */
export type NoteAction = ActionOf<"Note">;

declare module "@neotamia/ntplatform-sdk/abilities" {
  interface Subjects {
    Note: { readonly actions: "read" | "create"; readonly instance: Note };
  }
}

/** Roles the plugin offers to the host's authentication backend, stored as `example:<id>`. */
export const exampleRoles = defineRoles([
  { id: "reader", name: "Note reader", rules: [{ action: "read", subject: "Note" }] },
  {
    id: "editor",
    name: "Note editor",
    description: "Reads and writes notes, and sees the plugin.",
    rules: [
      { action: ["read", "create"], subject: "Note" },
      { action: "read", subject: "Plugin", conditions: { id: "example" } },
    ],
  },
]);
