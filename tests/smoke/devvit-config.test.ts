import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAppConfigJson } from '@devvit/shared-types/schemas/config-file.v1.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

// Requirements 17.8, 23.3 and 23.4: devvit.json requests Redis and the Reddit
// API, the SUBMIT_COMMENT user action only, and no HTTP fetch to any external
// domain. Also enforces the AGENTS.md rule that every endpoint declared in
// devvit.json is mapped to a server route.

const root = fileURLToPath(new URL('../../', import.meta.url));
const configText = readFileSync(join(root, 'devvit.json'), 'utf8');
const rawConfig: unknown = JSON.parse(configText);

// The same validator the Devvit CLI runs on upload and playtest: the published
// JSON schema (bundled in @devvit/shared-types) plus the CLI's extra checks.
// It throws on an invalid config and returns the config with defaults applied.
const config = parseAppConfigJson(JSON.parse(configText), false);

const RawConfig = z.object({
  $schema: z.string(),
  name: z.string(),
  permissions: z.object({
    reddit: z.object({
      enable: z.boolean().optional(),
      asUser: z.array(z.string()),
    }),
  }),
  scheduler: z
    .object({
      tasks: z.record(
        z.string(),
        z.object({ endpoint: z.string(), cron: z.string().optional() })
      ),
    })
    .optional(),
  menu: z
    .object({
      items: z.array(
        z.object({
          label: z.string(),
          location: z.unknown(),
          forUserType: z.string().optional(),
          endpoint: z.string(),
        })
      ),
    })
    .optional(),
  triggers: z.record(z.string(), z.string()).optional(),
});
const raw = RawConfig.parse(rawConfig);

/** Every string value in the config that names an `/internal/` endpoint. */
function collectInternalEndpoints(
  value: unknown,
  out: string[] = []
): string[] {
  if (typeof value === 'string') {
    if (value.startsWith('/internal/')) out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectInternalEndpoints(item, out);
  } else if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value))
      collectInternalEndpoints(item, out);
  }
  return out;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => join(dir, file));
}

/**
 * Reconstructs the full paths of the Hono server's routes from source text.
 * `parent.route('/prefix', child)` mounts a router and `router.post('/path', …)`
 * declares a handler. Router variable names are assumed unique across files.
 */
function serverRoutePaths(): Set<string> {
  const files = sourceFiles(join(root, 'src', 'server'));
  const mounts = new Map<string, Array<{ prefix: string; child: string }>>();
  const handlers = new Map<string, string[]>();
  const mountRe = /(\w+)\.route\(\s*(['"`])([^'"`]+)\2\s*,\s*(\w+)\s*\)/g;
  const handlerRe =
    /(\w+)\.(?:post|get|put|patch|delete|all)\(\s*(['"`])([^'"`]+)\2/g;

  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(mountRe)) {
      const [, parent = '', , prefix = '', child = ''] = m;
      mounts.set(parent, [...(mounts.get(parent) ?? []), { prefix, child }]);
    }
    for (const m of text.matchAll(handlerRe)) {
      const [, router = '', , path = ''] = m;
      handlers.set(router, [...(handlers.get(router) ?? []), path]);
    }
  }

  const entry = readFileSync(join(root, 'src', 'server', 'index.ts'), 'utf8');
  const rootRouter = /fetch:\s*(\w+)\.fetch/.exec(entry)?.[1] ?? 'app';

  const paths = new Set<string>();
  const visit = (router: string, prefix: string, seen: Set<string>): void => {
    if (seen.has(router)) return;
    const nextSeen = new Set(seen).add(router);
    for (const path of handlers.get(router) ?? []) {
      paths.add(`${prefix}${path}`.replace(/\/{2,}/g, '/'));
    }
    for (const mount of mounts.get(router) ?? []) {
      visit(mount.child, `${prefix}${mount.prefix}`, nextSeen);
    }
  };
  visit(rootRouter, '', new Set());
  return paths;
}

describe('devvit.json', () => {
  it('declares the published schema and the app name', () => {
    expect(raw.$schema).toBe(
      'https://developers.reddit.com/schema/config-file.v1.json'
    );
    expect(config.name).toBe('boat-yard');
  });

  it('enables Redis and the Reddit API', () => {
    expect(config.permissions.redis).toBe(true);
    expect(config.permissions.reddit.enable).toBe(true);
  });

  it('requests only the SUBMIT_COMMENT user action', () => {
    expect(raw.permissions.reddit.asUser).toEqual(['SUBMIT_COMMENT']);
    expect(config.permissions.reddit.asUser).toHaveLength(1);
  });

  it('disables HTTP fetch and lists no external domains', () => {
    expect(config.permissions.http.enable).toBe(false);
    expect(config.permissions.http.domains).toEqual([]);
    expect(configText).not.toMatch(/"domains"/);
    expect(config.permissions.canBypassLinkInterstitial).toBe(false);
  });

  it('leaves unused plugins disabled', () => {
    expect(config.permissions.payments).toBe(false);
    expect(config.permissions.realtime).toBe(false);
    expect(config.permissions.media).toBe(false);
    expect(config.permissions.blob).toBe(false);
    expect(config.payments).toBeUndefined();
  });

  it('points post and server at the paths the Devvit Vite plugin builds', () => {
    // @devvit/start/vite always writes dist/client/<entry>.html and
    // dist/server/index.cjs, taking client inputs from src/client.
    expect(config.server?.dir).toBe('dist/server');
    expect(config.server?.entry).toBe('index.cjs');
    expect(existsSync(join(root, 'src', 'server', 'index.ts'))).toBe(true);

    expect(config.post?.dir).toBe('dist/client');
    const entrypoints = Object.values(config.post?.entrypoints ?? {});
    expect(entrypoints.length).toBeGreaterThan(0);
    expect(config.post?.entrypoints.default.entry).toBe('splash.html');
    for (const entrypoint of entrypoints) {
      expect(existsSync(join(root, 'src', 'client', entrypoint.entry))).toBe(
        true
      );
    }
  });

  it('schedules the daily-post task at 00:00 UTC on an /internal/ endpoint', () => {
    // Req 11.1.
    expect(raw.scheduler?.tasks['daily-post']).toEqual({
      endpoint: '/internal/scheduler/daily-post',
      cron: '0 0 * * *',
    });
  });

  it('registers the moderator-only "Create today\'s Boat Yard post" menu item', () => {
    // Req 11.7. The temporary task 3.3 test-post item is gone.
    expect(raw.menu?.items).toEqual([
      expect.objectContaining({
        label: "Create today's Boat Yard post",
        location: 'subreddit',
        forUserType: 'moderator',
        endpoint: '/internal/menu/create-post',
      }),
    ]);
    expect(raw.triggers?.onAppInstall).toBe(
      '/internal/triggers/on-app-install'
    );
  });

  it('sets a dev subreddit placeholder', () => {
    expect(config.dev?.subreddit).toMatch(/^[a-zA-Z0-9][a-zA-Z0-9_]{2,20}$/);
  });

  it('maps every /internal/ endpoint to a server route', () => {
    const endpoints = collectInternalEndpoints(rawConfig);
    expect(endpoints.length).toBeGreaterThan(0);

    const routes = serverRoutePaths();
    expect(routes.size).toBeGreaterThan(0);

    const unmapped = endpoints
      .map((endpoint) => endpoint.split('?')[0] ?? endpoint)
      .filter((endpoint) => !routes.has(endpoint));
    expect(unmapped).toEqual([]);
  });
});

describe('source code', () => {
  it('does not fetch absolute external URLs', () => {
    const offending = sourceFiles(join(root, 'src'))
      .filter((file) =>
        /\bfetch\(\s*['"`]https?:/.test(readFileSync(file, 'utf8'))
      )
      .map((file) => relative(root, file));
    expect(offending).toEqual([]);
  });
});
