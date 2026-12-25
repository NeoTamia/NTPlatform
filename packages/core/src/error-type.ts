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
const TAG = /^[A-Z][A-Za-z0-9]{0,47}$/u;

/**
 * Runs that read as data rather than as a name: a number (an id, a timestamp) or an access key id
 * (`AKIA...`). A tag with one is shown as the generic type.
 */
const DATA_LIKE = /\d{8}|[A-Z]{12}/u;

/** The type of an error that is not an `Error` and has no tag (a thrown string, a plain object). */
export const UNKNOWN_ERROR_TYPE = "UnknownError";

/**
 * The type of an error, safe to log and to serve: the `_tag` of a tagged error when it reads as an
 * identifier (at most 48 letters and digits, with no run of 8 digits or 12 capitals), the class
 * name of an `Error` when it is a known one, `Error` for any other `Error`, and
 * {@link UNKNOWN_ERROR_TYPE} for anything else, or when reading the error throws. Never throws.
 */
export function errorType(error: unknown): string {
  // A getter that throws, or a proxy whose traps do: the type is then unknown, and the caller,
  // which is reporting a failure already, must not fail in turn.
  try {
    if (typeof error === "object" && error !== null && "_tag" in error) {
      const tag: unknown = error["_tag"];
      if (typeof tag === "string" && TAG.test(tag) && !DATA_LIKE.test(tag)) return tag;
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

/**
 * Log fields as the host's default loggers write them: an `Error` among them, tagged or not, at
 * any depth, becomes `{ errorType }`. Neither its message nor a tagged error's fields (which its
 * `toJSON` would write) leave the host. Objects are rebuilt from their own enumerable properties,
 * without their `toJSON`: an `Exit`, a `Cause`, an `Option` or a class instance that holds an
 * error would otherwise write it. A `Map` becomes its entries, a `Set` its values, a cycle
 * `"[Circular]"`. Fields that hold no object are returned as they are.
 */
export function withoutErrors<A>(value: A): A {
  if (typeof value !== "object" || value === null) return value;
  try {
    if (Object.getPrototypeOf(value) === Object.prototype && Object.values(value).every(isScalar)) return value;
  } catch {
    // A proxy or a getter: the full walk below handles it.
  }
  return strip(value, new Set()) as A;
}

/** A function is not one: a `toJSON` among the fields would be called. */
const isScalar = (value: unknown): boolean =>
  value === null || (typeof value !== "object" && typeof value !== "function");

/** `path` holds the objects from the root to `value`: a shared object is walked each time. */
function strip(value: unknown, path: Set<object>): unknown {
  if (typeof value !== "object" || value === null) return value;
  try {
    if (value instanceof Error) return { errorType: errorType(value) };
    if (value instanceof Date) return value;
    if (path.has(value)) return "[Circular]";
    path.add(value);
    try {
      if (Array.isArray(value)) return value.map(item => strip(item, path));
      if (value instanceof Map) return [...value].map(([key, item]) => [strip(key, path), strip(item, path)]);
      if (value instanceof Set) return [...value].map(item => strip(item, path));
      // Without its functions, which JSON does not write: a `toJSON` among them would be called.
      return Object.fromEntries(
        Object.entries(value)
          .filter(([, item]) => typeof item !== "function")
          .map(([key, item]) => [key, strip(item, path)])
      );
    } finally {
      path.delete(value);
    }
  } catch {
    return { errorType: UNKNOWN_ERROR_TYPE };
  }
}
