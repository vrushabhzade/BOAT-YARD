import type { RedditPort, RedisPort } from './ports';

// Everything the routes need from the platform, injected so that tests can
// build the Hono app with the fakes in tests/fakes. src/server/index.ts wires
// the real Devvit clients.

/** The request fields the routes read from the Devvit context. */
export type RequestContext = {
  postId: string | undefined;
  userId: string | undefined;
  subredditName: string | undefined;
  /**
   * `context.username`, set by the platform for the logged-in user. Read by
   * the settings route when a player opts in to showing their username
   * (task 6.7), and by the /api/diag diagnostics.
   */
  username?: string | undefined;
  // TEMPORARY (task 3.4): read only by the /api/diag playtest diagnostics.
  /** `context.postData` as the platform provides it. */
  postData?: unknown;
  /** `context.appVersion`. */
  appVersion?: string | undefined;
};

export type Logger = {
  info: (message: string, detail?: unknown) => void;
  error: (message: string, detail?: unknown) => void;
  /** Optional; `warnOf` falls back to `error` when a logger has no `warn`. */
  warn?: (message: string, detail?: unknown) => void;
};

/** Logs a warning through `warn`, or through `error` when the logger has no `warn`. */
export function logWarn(log: Logger, message: string, detail?: unknown): void {
  if (log.warn) log.warn(message, detail);
  else log.error(message, detail);
}

export type ServerDeps = {
  redis: RedisPort;
  reddit: RedditPort;
  /** Read once per request, inside the request. */
  context: () => RequestContext;
  /** Epoch milliseconds. */
  now: () => number;
  log: Logger;
  /**
   * Waits `ms` milliseconds. Optional: services fall back to `setTimeout`.
   * Tests inject an instant version.
   */
  sleep?: (ms: number) => Promise<void>;
};

export const consoleLogger: Logger = {
  info: (message, detail) => {
    if (detail === undefined) console.log(message);
    else console.log(message, detail);
  },
  error: (message, detail) => {
    if (detail === undefined) console.error(message);
    else console.error(message, detail);
  },
  warn: (message, detail) => {
    if (detail === undefined) console.warn(message);
    else console.warn(message, detail);
  },
};
