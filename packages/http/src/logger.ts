/** Scalar fields a log line may carry. */
export interface LogFields {
  requestId?: string | undefined;
  method?: string;
  route?: string;
  status?: number;
  durationMs?: number;
  host?: string;
  port?: number;
  plugin?: string;
  errorType?: string;
  /** The authentication backend the host runs (`token`, `better-auth`). */
  backend?: string;
  /** A role id, as the authentication backend stores it. */
  role?: string;
  /** How callers may authenticate, comma-separated (`session,token`), or `none`. */
  methods?: string;
}

export type Log = (level: "info" | "warn" | "error", event: string, fields?: LogFields) => void;

// Keep fields explicit: request bodies, headers, URLs and error messages can contain secrets.
export const log: Log = (level, event, fields = {}) => {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    service: "api",
    event,
    ...fields,
  });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
};
