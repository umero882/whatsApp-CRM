import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  type Answer = { data: unknown[] | null; error: { message: string } | null };
  const state = {
    tables: {} as Record<string, Answer>,
    asked: [] as string[],
    gte: [] as Array<[string, string]>,
  };
  function builder(table: string) {
    const b: Record<string, unknown> = {
      select: () => b,
      order: () => b,
      limit: () => b,
      gte: (col: string, value: string) => {
        state.gte.push([col, value]);
        return b;
      },
      then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
        Promise.resolve(state.tables[table] ?? { data: [], error: null }).then(
          onF,
          onR
        ),
    };
    return b;
  }
  return { state, builder };
});

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      h.state.asked.push(table);
      return h.builder(table);
    },
  }),
}));

import { GET } from './route';

const TOKEN = 'read-only-health-token';
const req = (token?: string, query = '') =>
  new Request(`https://crm.example/api/health/ai${query}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

beforeEach(() => {
  process.env.HEALTH_READ_TOKEN = TOKEN;
  h.state.tables = {};
  h.state.asked = [];
  h.state.gte = [];
});

describe('GET /api/health/ai', () => {
  it('503 when no token is configured, so it can never be open by accident', async () => {
    delete process.env.HEALTH_READ_TOKEN;
    const res = await GET(req(TOKEN));
    expect(res.status).toBe(503);
    expect(h.state.asked).toEqual([]);
  });

  it('401 without a token, and never touches the database', async () => {
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(h.state.asked).toEqual([]);
  });

  it('401 with the wrong token', async () => {
    const res = await GET(req('read-only-health-tokeX'));
    expect(res.status).toBe(401);
    expect(h.state.asked).toEqual([]);
  });

  it('does not accept the cron secret header in place of its own token', async () => {
    process.env.AUTOMATION_CRON_SECRET = 'cron-secret';
    const res = await GET(
      new Request('https://crm.example/api/health/ai', {
        headers: { 'x-cron-secret': 'cron-secret' },
      })
    );
    expect(res.status).toBe(401);
  });

  it('returns the counts for the last hour by default', async () => {
    const now = Date.now();
    const iso = (minAgo: number) =>
      new Date(now - minAgo * 60_000).toISOString();
    h.state.tables.ai_agent_failures = {
      data: [
        {
          conversation_id: 'a',
          reason: 'provider: OpenAI 402',
          created_at: iso(10),
        },
      ],
      error: null,
    };
    h.state.tables.messages = {
      data: [
        {
          conversation_id: 'b',
          sender_type: 'customer',
          agent_kind: 'human',
          created_at: iso(30),
        },
        {
          conversation_id: 'b',
          sender_type: 'agent',
          agent_kind: 'ai',
          created_at: iso(29),
        },
      ],
      error: null,
    };

    const res = await GET(req(TOKEN));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.window_min).toBe(60);
    expect(body.failures).toBe(1);
    expect(body.failed_conversations).toBe(1);
    expect(body.answered_conversations).toBe(1);
    expect(body.reasons).toEqual([{ reason: 'provider: OpenAI 402', n: 1 }]);
    expect(body.truncated).toBe(false);
    expect(h.state.asked.sort()).toEqual(['ai_agent_failures', 'messages']);

    // Both queries are limited to the window.
    const sinceMs = Date.parse(body.since);
    expect(Math.abs(now - 60 * 60_000 - sinceMs)).toBeLessThan(5_000);
    expect(h.state.gte).toEqual([
      ['created_at', body.since],
      ['created_at', body.since],
    ]);
  });

  it('keeps the window between 5 minutes and 24 hours', async () => {
    expect(
      (await (await GET(req(TOKEN, '?minutes=99999'))).json()).window_min
    ).toBe(1440);
    expect(
      (await (await GET(req(TOKEN, '?minutes=1'))).json()).window_min
    ).toBe(5);
    expect(
      (await (await GET(req(TOKEN, '?minutes=abc'))).json()).window_min
    ).toBe(60);
    expect(
      (await (await GET(req(TOKEN, '?minutes=180'))).json()).window_min
    ).toBe(180);
  });

  it('500 when the failure log cannot be read, instead of reporting "no failures"', async () => {
    h.state.tables.ai_agent_failures = {
      data: null,
      error: { message: 'relation does not exist' },
    };
    const res = await GET(req(TOKEN));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/failures query/);
  });

  it('500 when the messages cannot be read', async () => {
    h.state.tables.messages = { data: null, error: { message: 'timeout' } };
    const res = await GET(req(TOKEN));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/messages query/);
  });
});
