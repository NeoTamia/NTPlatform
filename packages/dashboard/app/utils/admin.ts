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
 * The API's base URL: an absolute URL with a scheme, or a path that is resolved against the page's
 * origin (empty for the origin itself). Eden prefixes `https://` to any URL without a scheme, so a
 * path would otherwise become `https:///api/...`. Never throws: a malformed value is returned as it
 * is, so that the requests fail (`NETWORK_ERROR`) instead of the dashboard's setup.
 */
export function absoluteBaseURL(baseURL: string, origin: string): string {
  try {
    const url = baseURL === "" || baseURL.startsWith("/") ? new URL(baseURL || "/", origin) : new URL(baseURL);
    return url.href.replace(/\/+$/, "");
  } catch {
    return baseURL;
  }
}
