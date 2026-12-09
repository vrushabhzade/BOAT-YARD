import { describe, expect, it } from 'vitest';
import { fetchInit, submitRun, type FetchLike } from '../../src/client/api';
import type { SubmitRequest, SubmitResponse } from '../../src/shared/api';
import type { RaftDesign, RunSummary } from '../../src/shared/sim/types';
import { localInitResponse } from '../fixtures/localPuzzle';

// Client side of GET /api/init (task 3.3): the response is parsed with the
// shared zod schema and every failure becomes an error result.

function respond(status: number, body: unknown): FetchLike {
  return async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
}

describe('fetchInit', () => {
  it('requests /api/init and returns the parsed response', async () => {
    const requested: string[] = [];
    const init = localInitResponse();
    const result = await fetchInit(async (input) => {
      requested.push(input);
      return respond(200, init)(input);
    });
    expect(requested).toEqual(['/api/init']);
    expect(result).toEqual({ ok: true, init });
  });

  it('returns the server error code for a non-2xx response', async () => {
    expect(await fetchInit(respond(404, { code: 'config_missing' }))).toEqual({
      ok: false,
      code: 'config_missing',
      status: 404,
    });
  });

  it('rejects a body that does not match the schema', async () => {
    const { loggedIn: _omitted, ...withoutLoggedIn } = localInitResponse();
    expect(await fetchInit(respond(200, withoutLoggedIn))).toEqual({
      ok: false,
      code: 'bad_response',
      status: 200,
    });
    expect(
      await fetchInit(respond(200, { ...localInitResponse(), config: { v: 2 } }))
    ).toMatchObject({ ok: false, code: 'bad_response' });
  });

  it('handles network errors and non-JSON bodies', async () => {
    expect(
      await fetchInit(() => Promise.reject(new TypeError('offline')))
    ).toEqual({ ok: false, code: 'network_error', status: 0 });
    expect(
      await fetchInit(async () => new Response('<html>', { status: 502 }))
    ).toEqual({ ok: false, code: 'http_error', status: 502 });
  });
});

// Client side of POST /api/submit (task 4.9).

const summary: RunSummary = {
  outcome: 'success',
  endTick: 900,
  delivered: 2,
  cost: 33,
  moneySaved: 27,
  partCount: 6,
  bonusAchieved: false,
};
const design: RaftDesign = {
  v: 1,
  parts: [{ type: 'plank', col: 3, row: 0 }],
  passengers: [{ id: 'bunny-1', col: 3, row: 1 }],
};
const request: SubmitRequest = { design, clientSummary: summary };
const response: SubmitResponse = {
  summary,
  best: { design, summary, submittedAt: 1_000, onDay: true },
  improved: true,
  streak: { current: 1, longest: 3 },
  rank: null,
};

describe('submitRun', () => {
  it('POSTs the JSON body to /api/submit and returns the parsed response', async () => {
    const calls: Array<{ input: string; init: RequestInit | undefined }> = [];
    const result = await submitRun(request, async (input, init) => {
      calls.push({ input, init });
      return respond(200, response)(input);
    });
    expect(result).toEqual({ ok: true, data: response });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toBe('/api/submit');
    expect(calls[0]?.init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual(request);
  });

  it('returns the code, retryAfter and cells of an error response', async () => {
    expect(
      await submitRun(request, respond(429, { code: 'rate_limited', retryAfter: 12 }))
    ).toEqual({ ok: false, code: 'rate_limited', status: 429, retryAfter: 12 });
    expect(
      await submitRun(
        request,
        respond(400, { code: 'disconnected', cells: [{ col: 1, row: 0 }] })
      )
    ).toEqual({
      ok: false,
      code: 'disconnected',
      status: 400,
      cells: [{ col: 1, row: 0 }],
    });
    expect(
      await submitRun(request, respond(503, { code: 'storage_unavailable' }))
    ).toEqual({ ok: false, code: 'storage_unavailable', status: 503 });
  });

  it('maps network errors, unparseable errors and bad bodies', async () => {
    expect(
      await submitRun(request, () => Promise.reject(new TypeError('offline')))
    ).toEqual({ ok: false, code: 'network_error', status: 0 });
    expect(
      await submitRun(request, async () => new Response('<html>', { status: 502 }))
    ).toEqual({ ok: false, code: 'http_error', status: 502 });
    expect(
      await submitRun(request, respond(200, { ...response, improved: 'yes' }))
    ).toEqual({ ok: false, code: 'bad_response', status: 200 });
  });
});
