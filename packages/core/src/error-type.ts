/**
 * What the host may say about an error it did not write: its type, never its message or stack.
 *
 * A plugin's error can carry anything (a path, a secret read from a file, user data), in its
 * message and in its class name alike. Logs and the admin API only show a type from this module.
 *
 * @module
 */

/**
 * Class names shown as they are: the language's and the runtime's. Any other name is the code's
 * own choice, and could say anything.
 */
export const KNOWN_ERROR_NAMES: ReadonlySet<string> = new Set([
  "Error",
  "AggregateError",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
  "AbortError",
  "TimeoutError",
  "BuildMessage",
  "ResolveMessage",
]);

/** A tag reads as an identifier: anything else is shown as the generic type. */
const TAG = /^[A-Z][A-Za-z0-9]{0,63}$/u;

/** The type of an error that is not an `Error` and has no tag (a thrown string, a plain object). */
export const UNKNOWN_ERROR_TYPE = "UnknownError";

/**
 * The type of an error, safe to log and to serve: the `_tag` of a tagged error when it reads as an
 * identifier, the class name of an `Error` when it is a known one, `Error` for any other `Error`,
 * and {@link UNKNOWN_ERROR_TYPE} for anything else, or when reading the error throws. Never throws.
 */
export function errorType(error: unknown): string {
  // A getter that throws, or a proxy whose traps do: the type is then unknown, and the caller,
  // which is reporting a failure already, must not fail in turn.
  try {
    if (typeof error === "object" && error !== null && "_tag" in error) {
      const tag: unknown = error["_tag"];
      if (typeof tag === "string" && TAG.test(tag)) return tag;
    }
    if (error instanceof Error) {
      const name: unknown = error.name;
      return typeof name === "string" && KNOWN_ERROR_NAMES.has(name) ? name : "Error";
    }
  } catch {
    // Falls through to the unknown type.
  }
  return UNKNOWN_ERROR_TYPE;
}
