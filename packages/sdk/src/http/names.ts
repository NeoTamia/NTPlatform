/**
 * Problem names derived from an error tag: `UnknownApiVersion` gives the code
 * `UNKNOWN_API_VERSION`, the type `unknown-api-version` and the title "Unknown api version". An
 * acronym stays one word: `HTTPError` gives `HTTP_ERROR` and "HTTP error".
 *
 * Words start at an upper-case letter that follows a lower-case letter or a digit, or that starts a
 * capitalized word after an acronym (`HTTPError` splits before `Error`).
 *
 * @module
 */

type IsUpper<C extends string> = C extends Lowercase<C> ? false : true;
type IsLower<C extends string> = C extends Uppercase<C> ? false : true;
type FirstOf<S extends string> = S extends `${infer First}${string}` ? First : "";

/** Whether a word starts at `Char`, given the character before it and the ones after it. */
type StartsWord<Previous extends string, Char extends string, Rest extends string> = Previous extends ""
  ? false
  : IsUpper<Char> extends false
    ? false
    : IsUpper<Previous> extends false
      ? true
      : IsLower<FirstOf<Rest>>;

type Words<
  S extends string,
  Separator extends string,
  Previous extends string = "",
> = S extends `${infer Char}${infer Rest}`
  ? `${StartsWord<Previous, Char, Rest> extends true ? Separator : ""}${Lowercase<Char>}${Words<Rest, Separator, Char>}`
  : "";

/** `NotConfigured` → `NOT_CONFIGURED`: the stable token clients dispatch on (`code` extension). */
export type ProblemCode<Tag extends string> = Uppercase<Words<Tag, "_">>;
/** `NotConfigured` → `not-configured`: the problem type, a relative URI reference. */
export type ProblemType<Tag extends string> = Words<Tag, "-">;

const isUpper = (char: string) => char !== char.toLowerCase();
const isLower = (char: string) => char !== char.toUpperCase();

/** Runtime twin of `Words`: the tests check that both agree. */
function words(tag: string): string[] {
  const result: string[] = [];
  let current = "";
  for (let index = 0; index < tag.length; index++) {
    const char = tag.charAt(index);
    const previous = tag.charAt(index - 1);
    const startsWord = index > 0 && isUpper(char) && (!isUpper(previous) || isLower(tag.charAt(index + 1)));
    if (startsWord) {
      result.push(current);
      current = "";
    }
    current += char;
  }
  if (current) result.push(current);
  return result;
}

export interface ProblemNames<Tag extends string> {
  readonly type: ProblemType<Tag>;
  readonly code: ProblemCode<Tag>;
  readonly title: string;
}

export const problemNames = <Tag extends string>(tag: Tag): ProblemNames<Tag> => {
  const parts = words(tag);
  const lower = parts.map(part => part.toLowerCase());
  // Acronyms keep their case in the title; other words are lower-cased after the first.
  const title = parts
    .map((part, index) => (part.length > 1 && part === part.toUpperCase() ? part : index === 0 ? part : lower[index]))
    .join(" ");
  return {
    // String methods return `string`: the literals come from the types above.
    type: lower.join("-") as ProblemType<Tag>,
    code: lower.join("_").toUpperCase() as ProblemCode<Tag>,
    title,
  };
};
