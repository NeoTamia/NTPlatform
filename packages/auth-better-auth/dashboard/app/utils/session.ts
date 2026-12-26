// What the API answers about the signed-in user. Kept free of Nuxt globals so it can be unit tested.

/** A CASL rule as the API sends it; the dashboard's ability reads it. */
export type SessionRule = Readonly<Record<string, unknown>>;

/** The signed-in person, as `GET /api/v1/me` describes them (the SDK's `Principal`). */
export interface SessionPrincipal {
  readonly id: string;
  readonly displayName: string;
  readonly email?: string;
}

export interface SessionAnswer {
  readonly principal: SessionPrincipal | null;
  readonly rules: SessionRule[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** Whether a body is the answer of `GET /api/v1/me`. */
export function isSessionAnswer(body: unknown): body is SessionAnswer {
  if (!isRecord(body) || !Array.isArray(body.rules) || !body.rules.every(isRecord)) return false;
  const { principal } = body;
  if (principal === null) return true;
  return (
    isRecord(principal) &&
    typeof principal.id === "string" &&
    typeof principal.displayName === "string" &&
    (principal.email === undefined || typeof principal.email === "string")
  );
}

/**
 * Where to go once signed in: the page the user asked for, if it is a path of this dashboard. A
 * full URL or a protocol-relative path (`//evil.example`) would send the user to another site.
 */
export function redirectTarget(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return "/plugins";
  }
  return value.startsWith("/login") ? "/plugins" : value;
}
