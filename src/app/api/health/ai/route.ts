import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  summarizeAiHealth,
  type FailureRow,
  type MessageRow,
} from '@/lib/ai/health';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * AI-agent health for an outside monitor.
 *
 *   GET /api/health/ai?minutes=60
 *   Authorization: Bearer <HEALTH_READ_TOKEN>
 *
 * Answers "is the agent replying, or only sending the holding line?" with
 * counts for the last N minutes: failures, the conversations they hit, the
 * conversations the AI did answer, and failures by reason. See
 * src/lib/ai/health.ts.
 *
 * Auth: its own token, HEALTH_READ_TOKEN — deliberately NOT
 * AUTOMATION_CRON_SECRET. That secret also runs the cron routes, which send
 * messages to customers; a monitor must hold a key that can only read these
 * counts. Not public either: the counts leak message volume. Without the env
 * var the route answers 503, so it is never open by accident.
 *
 * Read-only: this route never writes. Safe to poll every few minutes.
 *
 * Like /api/health, the path is outside the middleware matcher
 * (src/middleware.ts excludes the `api/health` prefix), so a monitor needs no
 * session cookie.
 */

/** Rows scanned per query. Far above an hour of traffic; caps a runaway. */
const SCAN_LIMIT = 5000;

const DEFAULT_MINUTES = 60;
const MIN_MINUTES = 5;
const MAX_MINUTES = 24 * 60;

export async function GET(request: Request) {
  const expected = process.env.HEALTH_READ_TOKEN;
  if (!expected) {
    return NextResponse.json(
      { error: 'health token not configured' },
      { status: 503 }
    );
  }
  const header = request.headers.get('authorization') ?? '';
  const supplied = header.startsWith('Bearer ') ? header.slice(7) : '';
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const asked = Number(new URL(request.url).searchParams.get('minutes'));
  const windowMin = Math.min(
    Math.max(Math.round(asked) || DEFAULT_MINUTES, MIN_MINUTES),
    MAX_MINUTES
  );
  const since = new Date(Date.now() - windowMin * 60_000).toISOString();

  const admin = supabaseAdmin();
  const [failRes, msgRes] = await Promise.all([
    admin
      .from('ai_agent_failures')
      .select('conversation_id, reason, created_at')
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(SCAN_LIMIT),
    admin
      .from('messages')
      .select('conversation_id, sender_type, agent_kind, created_at')
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(SCAN_LIMIT),
  ]);

  // A failed read must never look like "no failures".
  if (failRes.error) {
    return NextResponse.json(
      { error: `failures query: ${failRes.error.message}` },
      { status: 500 }
    );
  }
  if (msgRes.error) {
    return NextResponse.json(
      { error: `messages query: ${msgRes.error.message}` },
      { status: 500 }
    );
  }

  const failures = (failRes.data ?? []) as FailureRow[];
  const messages = (msgRes.data ?? []) as MessageRow[];

  return NextResponse.json(
    summarizeAiHealth(failures, messages, {
      windowMin,
      since,
      truncated: failures.length >= SCAN_LIMIT || messages.length >= SCAN_LIMIT,
    })
  );
}
