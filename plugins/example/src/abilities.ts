/**
 * The plugin's own authorization subject. Augmenting the SDK's `Subjects` makes `Note` part of
 * every platform ability, so the host's rules and the dashboard can grant it.
 *
 * @module
 */
import type { ActionOf } from "@neotamia/ntplatform-sdk/abilities";
import type { Note } from "./domain/notes";

/** What the plugin lets callers do to notes. Importing it also brings the augmentation below. */
export type NoteAction = ActionOf<"Note">;

declare module "@neotamia/ntplatform-sdk/abilities" {
  interface Subjects {
    Note: { readonly actions: "read" | "create"; readonly instance: Note };
  }
}
