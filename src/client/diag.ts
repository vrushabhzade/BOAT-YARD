import { context, type Context } from '@devvit/web/client';
import type { z } from 'zod';
import {
  diagInfoSchema,
  distinguishProbeSchema,
  errorText,
  execProbeSchema,
  type DiagInfo,
  type DistinguishProbe,
  type ExecProbe,
} from '../shared/diag';
import type { FetchLike } from './api';
import { browserLocalStorage, type BackingProvider } from './storage';

// TEMPORARY (task 3.4): Client side of the moderator-only playtest
// diagnostics. TODO: remove with src/server/routes/diag.ts in task 3.5 or 4.x.

export const DIAG_STORAGE_KEY = 'by:diag';

export type DiagCall<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

export type DiagClient = {
  info: () => Promise<DiagCall<DiagInfo>>;
  execProbe: () => Promise<DiagCall<ExecProbe>>;
  distinguish: () => Promise<DiagCall<DistinguishProbe>>;
};

const browserFetch: FetchLike = (input, init) => fetch(input, init);

async function call<S extends z.ZodType>(
  fetchFn: FetchLike,
  path: string,
  method: 'GET' | 'POST',
  schema: S
): Promise<DiagCall<z.infer<S>>> {
  let response: Response;
  try {
    response = await fetchFn(path, { method, headers: { Accept: 'application/json' } });
  } catch (error) {
    return { ok: false, status: 0, error: errorText(error) };
  }
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    json = undefined;
  }
  if (!response.ok) {
    return { ok: false, status: response.status, error: JSON.stringify(json) ?? 'no body' };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, status: response.status, error: 'bad_response' };
  }
  return { ok: true, data: parsed.data };
}

export function createDiagClient(fetchFn: FetchLike = browserFetch): DiagClient {
  return {
    info: () => call(fetchFn, '/api/diag', 'GET', diagInfoSchema),
    execProbe: () => call(fetchFn, '/api/diag/exec-probe', 'POST', execProbeSchema),
    distinguish: () => call(fetchFn, '/api/diag/distinguish', 'POST', distinguishProbeSchema),
  };
}

export type ClientContextView = {
  available: boolean;
  postId: string | null;
  userId: string | null;
  username: string | null;
  subredditName: string | null;
  appVersion: string | null;
  postDataPresent: boolean;
  postData: unknown;
  client: unknown;
};

/** The web view's `context` from @devvit/web/client (undefined outside Reddit). */
export function readClientContext(
  source: Context | undefined = context
): ClientContextView {
  if (source === undefined) {
    return {
      available: false,
      postId: null,
      userId: null,
      username: null,
      subredditName: null,
      appVersion: null,
      postDataPresent: false,
      postData: null,
      client: null,
    };
  }
  return {
    available: true,
    postId: source.postId ?? null,
    userId: source.userId ?? null,
    username: source.username ?? null,
    subredditName: source.subredditName ?? null,
    appVersion: source.appVersion,
    postDataPresent: source.postData !== undefined,
    postData: source.postData ?? null,
    client: source.client ?? null,
  };
}

export type StorageProbe = {
  /** Whether `localStorage` could be reached at all. */
  available: boolean;
  /** The value from the previous page load, or null on the first visit. */
  previous: string | null;
  /** The value written now, or null when the write failed. */
  wrote: string | null;
  /** The value read back right after writing. */
  readBack: string | null;
  error: string | null;
};

/**
 * Reads the timestamp a previous load left in `by:diag`, then writes a new
 * one. Uses the raw store, not GameStorage, so its in-memory fallback cannot
 * hide a failing localStorage. A reload shows whether the value persisted.
 */
export function runStorageProbe(
  nowMs: number,
  backing: BackingProvider = browserLocalStorage
): StorageProbe {
  const stamp = new Date(nowMs).toISOString();
  try {
    const store = backing();
    if (store === null) {
      return { available: false, previous: null, wrote: null, readBack: null, error: 'no localStorage' };
    }
    const previous = store.getItem(DIAG_STORAGE_KEY);
    store.setItem(DIAG_STORAGE_KEY, stamp);
    return {
      available: true,
      previous,
      wrote: stamp,
      readBack: store.getItem(DIAG_STORAGE_KEY),
      error: null,
    };
  } catch (error) {
    return { available: false, previous: null, wrote: null, readBack: null, error: errorText(error) };
  }
}

let probeThisLoad: StorageProbe | undefined;

/** Runs the storage probe once per page load (safe under StrictMode re-renders). */
export function storageProbeOnce(nowMs: number): StorageProbe {
  probeThisLoad ??= runStorageProbe(nowMs);
  return probeThisLoad;
}
