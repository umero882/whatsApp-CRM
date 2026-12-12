import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { endRunWithoutReply } from './agent';

/** Records, in order, every failure-log insert and every customer message. */
function harness(insertError: { message: string } | null = null) {
  const calls: Array<{ kind: 'log' | 'send'; table?: string; value: unknown }> =
    [];
  const sb = {
    from: (table: string) => ({
      insert: async (row: unknown) => {
        calls.push({ kind: 'log', table, value: row });
        return { error: insertError };
      },
    }),
  } as unknown as SupabaseClient;
  const send = async (text: string) => {
    calls.push({ kind: 'send', value: text });
  };
  return { calls, sb, send };
}

const base = {
  conv: { id: 'conv-1', user_id: 'owner-1' },
  stage: 'GREETING' as const,
  intent: 'sponsor' as const,
  lang: 'English' as const,
  reason: 'provider: OpenAI 402',
  turns: 1,
  toolsUsed: [],
};

describe('endRunWithoutReply', () => {
  it('logs the failure even when the app card is already on screen', async () => {
    // Regression: this branch used to return "replied" without a log row, so
    // an out-of-credit provider looked like an answered conversation.
    const { calls, sb, send } = harness();
    const result = await endRunWithoutReply({
      ...base,
      sb,
      send,
      preSentCard: true,
    });

    const logs = calls.filter((c) => c.kind === 'log');
    expect(logs).toHaveLength(1);
    expect(logs[0].table).toBe('ai_agent_failures');
    expect(logs[0].value).toEqual({
      user_id: 'owner-1',
      conversation_id: 'conv-1',
      stage: 'GREETING',
      intent: 'sponsor',
      reason: 'provider: OpenAI 402',
    });
    expect(result.kind).toBe('replied');
  });

  it('points at the card instead of sending the generic holding line', async () => {
    const { calls, sb, send } = harness();
    await endRunWithoutReply({ ...base, sb, send, preSentCard: true });
    const sent = calls.filter((c) => c.kind === 'send').map((c) => c.value);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toBe('Hello! How can I help you today?');
  });

  it('sends the holding line and reports failure when no card was sent', async () => {
    const { calls, sb, send } = harness();
    const result = await endRunWithoutReply({
      ...base,
      sb,
      send,
      preSentCard: false,
    });
    expect(calls.filter((c) => c.kind === 'send').map((c) => c.value)).toEqual([
      'Hello! How can I help you today?',
    ]);
    expect(calls.filter((c) => c.kind === 'log')).toHaveLength(1);
    expect(result).toEqual({ kind: 'failed', reason: 'provider: OpenAI 402' });
  });

  it('writes the log before the message, so a monitor never sees the message alone', async () => {
    const { calls, sb, send } = harness();
    await endRunWithoutReply({ ...base, sb, send, preSentCard: false });
    expect(calls.map((c) => c.kind)).toEqual(['log', 'send']);
  });

  it('still answers the customer when the log cannot be written', async () => {
    const { calls, sb, send } = harness({ message: 'relation does not exist' });
    const result = await endRunWithoutReply({
      ...base,
      sb,
      send,
      preSentCard: false,
    });
    expect(calls.filter((c) => c.kind === 'send')).toHaveLength(1);
    expect(result.kind).toBe('failed');
  });
});
