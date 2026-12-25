// Headers of the admin API client. Kept free of Nuxt globals so it can be unit tested on its own.

/**
 * Headers of an admin request. In development, a configured token is sent as a bearer token, so
 * the dashboard works against a playground host; a production build never sends one.
 * TODO(auth): replace with the signed-in user's session.
 */
export function adminRequestHeaders(token: string, development: boolean): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json, application/problem+json" };
  if (development && token) headers.authorization = `Bearer ${token}`;
  return headers;
}

/**
 * The API's base URL, made absolute against the page's origin. Eden prefixes `https://` to any URL
 * without a scheme, so an empty or relative value (an API served by the same origin, behind the
 * same proxy) would become `https:///api/...`.
 */
export function absoluteBaseURL(baseURL: string, origin: string): string {
  return new URL(baseURL === "" ? "/" : baseURL, origin).href.replace(/\/+$/, "");
}
