export { default, makeExamplePlugin, type ExamplePluginOptions } from "./plugin";
export { CreateNoteSchema, notesApiV1, type NotesApiOptions, type NotesApiV1 } from "./adapters/http";
export { NoteStoreInMemory } from "./adapters/memory";
export { NoteNotFound, NoteStore, Notes, type Note } from "./domain/notes";
