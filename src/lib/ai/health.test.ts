import { describe, expect, it } from 'vitest';
import { summarizeAiHealth, type FailureRow, type MessageRow } from './health';

const SINCE = '2026-12-12T05:00:00.000Z';
const opts = { windowMin: 60, since: SINCE, truncated: false };
const at = (min: number) =>
  new Date(Date.parse(SINCE) + min * 60_000).toISOString();

const customer = (conversation_id: string, min: number): MessageRow => ({
  conversation_id,
  sender_type: 'customer',
  agent_kind: 'human',
  created_at: at(min),
});
const ai = (conversation_id: string, min: number): MessageRow => ({
  conversation_id,
  sender_type: 'agent',
  agent_kind: 'ai',
  created_at: at(min),
});
const failure = (
  conversation_id: string,
  min: number,
  reason = 'provider: OpenAI 402'
): FailureRow => ({ conversation_id, reason, created_at: at(min) });

describe('summarizeAiHealth', () => {
  it('reports a quiet hour as all zeros', () => {
    expect(summarizeAiHealth([], [], opts)).toEqual({
      window_min: 60,
      since: SINCE,
      failures: 0,
      failed_conversations: 0,
      answered_conversations: 0,
      last_failure_at: null,
      reasons: [],
      truncated: false,
    });
  });

  it('counts failures, the conversations they hit, and the latest one', () => {
    const out = summarizeAiHealth(
      [failure('a', 10), failure('a', 12), failure('b', 40)],
      [],
      opts
    );
    expect(out.failures).toBe(3);
    expect(out.failed_conversations).toBe(2);
    expect(out.last_failure_at).toBe(at(40));
  });

  it('groups provider errors by status and sorts the most frequent first', () => {
    const out = summarizeAiHealth(
      [
        failure('a', 1, 'max_turns_exceeded'),
        failure('b', 2, 'provider: OpenAI 402 (Insufficient credits)'),
        failure('c', 3, 'provider: OpenAI 402 (Insufficient credits, again)'),
      ],
      [],
      opts
    );
    expect(out.reasons).toEqual([
      { reason: 'provider: OpenAI 402', n: 2 },
      { reason: 'max_turns_exceeded', n: 1 },
    ]);
  });

  it('counts a conversation as answered when the AI replied after the customer', () => {
    const out = summarizeAiHealth(
      [],
      [customer('a', 5), ai('a', 6), customer('b', 7), ai('b', 8), ai('b', 9)],
      opts
    );
    expect(out.answered_conversations).toBe(2);
  });

  it('does not count the holding reply of a failed run as an answer', () => {
    // The run failed, then the canned holding line went out labelled as AI.
    const out = summarizeAiHealth(
      [failure('a', 6)],
      [customer('a', 5), ai('a', 6)],
      opts
    );
    expect(out.answered_conversations).toBe(0);
  });

  it('does not count a reminder nobody asked for as an answer', () => {
    // Reminder and engagement crons also write agent_kind = 'ai'.
    const out = summarizeAiHealth([], [ai('a', 5), customer('a', 30)], opts);
    expect(out.answered_conversations).toBe(0);
  });

  it('does not count a human agent replying as an AI answer', () => {
    const human: MessageRow = {
      conversation_id: 'a',
      sender_type: 'agent',
      agent_kind: 'human',
      created_at: at(6),
    };
    const out = summarizeAiHealth([], [customer('a', 5), human], opts);
    expect(out.answered_conversations).toBe(0);
  });

  it('passes the truncated flag through', () => {
    expect(
      summarizeAiHealth([], [], { ...opts, truncated: true }).truncated
    ).toBe(true);
  });
});
