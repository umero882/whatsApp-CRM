/**
 * AI-agent health, as plain counts for a time window.
 *
 * Built for an outside monitor. When the provider refuses every request (an
 * exhausted credit balance, a revoked key) customers only get the canned
 * holding line, and the failure log is the only place that shows it. This
 * turns that log into numbers a monitor can poll. It reports facts only —
 * whether the numbers are worth an alert is the monitor's decision, so
 * thresholds can change without a deploy of the CRM.
 */

export interface FailureRow {
  conversation_id: string;
  reason: string | null;
  created_at: string;
}

export interface MessageRow {
  conversation_id: string;
  sender_type: string;
  agent_kind: string | null;
  created_at: string;
}

export interface AiHealth {
  window_min: number;
  since: string;
  /** Agent runs that produced no model reply (rows in ai_agent_failures). */
  failures: number;
  failed_conversations: number;
  /**
   * Conversations where a customer wrote, the AI replied afterwards, and no
   * failure was logged. The only proof that the agent works: an hour with no
   * customers has neither failures nor answers.
   */
  answered_conversations: number;
  last_failure_at: string | null;
  reasons: Array<{ reason: string; n: number }>;
  /** True when a query hit its row cap, so the counts are a lower bound. */
  truncated: boolean;
}

/**
 * "provider: OpenAI 402 (Insufficient credits…)" x40 is one row, not forty:
 * the status code is the signal, not the text. Same rule as
 * /api/ai/stats/card-coverage.
 */
function reasonKey(raw: string | null): string {
  const reason = String(raw ?? 'unknown');
  return reason.startsWith('provider:')
    ? reason.split('(')[0].trim().slice(0, 60)
    : reason.slice(0, 80);
}

/** Pure. `messages` may be in any order. */
export function summarizeAiHealth(
  failures: FailureRow[],
  messages: MessageRow[],
  opts: { windowMin: number; since: string; truncated: boolean }
): AiHealth {
  const failedConversations = new Set(failures.map((f) => f.conversation_id));

  const byReason = new Map<string, number>();
  let lastFailureAt: string | null = null;
  for (const f of failures) {
    const key = reasonKey(f.reason);
    byReason.set(key, (byReason.get(key) ?? 0) + 1);
    if (!lastFailureAt || f.created_at > lastFailureAt) {
      lastFailureAt = f.created_at;
    }
  }

  // A conversation counts as answered when an AI message follows a customer
  // message. Two things also carry agent_kind = 'ai' without being answers:
  //   - the holding line of a failed run → excluded with its conversation;
  //   - reminder / engagement cron messages → they do not follow a customer
  //     message inside the window.
  const customerWroteAt = new Map<string, string>();
  const answered = new Set<string>();
  const ordered = [...messages].sort((a, b) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0
  );
  for (const m of ordered) {
    if (failedConversations.has(m.conversation_id)) continue;
    if (m.sender_type === 'customer') {
      if (!customerWroteAt.has(m.conversation_id)) {
        customerWroteAt.set(m.conversation_id, m.created_at);
      }
    } else if (
      m.sender_type === 'agent' &&
      m.agent_kind === 'ai' &&
      customerWroteAt.has(m.conversation_id)
    ) {
      answered.add(m.conversation_id);
    }
  }

  return {
    window_min: opts.windowMin,
    since: opts.since,
    failures: failures.length,
    failed_conversations: failedConversations.size,
    answered_conversations: answered.size,
    last_failure_at: lastFailureAt,
    reasons: [...byReason.entries()]
      .map(([reason, n]) => ({ reason, n }))
      .sort((x, y) => y.n - x.n),
    truncated: opts.truncated,
  };
}
