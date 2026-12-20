import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnthropicProvider } from './anthropic';
import { ProviderError, type AgentMessage, type ToolSpec } from './types';

/**
 * Claude Haiku 5.5 and newer models think before they answer (adaptive thinking is on by
 * default), reject `temperature`, and need their thinking blocks sent back unchanged inside
 * a tool loop. These tests pin the adapter to that contract.
 */

const provider = () => new AnthropicProvider({ model: 'claude-haiku-5-5', apiKey: 'test-key' });
const tools: ToolSpec[] = [
  { name: 'lookup_maid', description: 'Find a maid', parameters: { type: 'object', properties: { id: { type: 'string' } } } },
];

/** Stub fetch with Anthropic JSON answers, in order; returns the parsed request bodies. */
function answers(...bodies: unknown[]) {
  const sent: Record<string, unknown>[] = [];
  const queue = [...bodies];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(queue.shift()), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
  return sent;
}

const thinking = { type: 'thinking', thinking: '', signature: 'sig-abc' };

afterEach(() => vi.unstubAllGlobals());

describe('AnthropicProvider', () => {
  it('never sends temperature: Claude Haiku 5.5 and newer reject it', async () => {
    const sent = answers(
      { content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' },
      { content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' },
    );
    await provider().chat({ messages: [{ role: 'user', content: 'hello' }], temperature: 0.4 });
    await provider().chatWithTools({ messages: [{ role: 'user', content: 'hello' }], tools, temperature: 0.3 });
    expect(sent[0]).not.toHaveProperty('temperature');
    expect(sent[1]).not.toHaveProperty('temperature');
  });

  it('leaves room for thinking: max_tokens is never below 4096', async () => {
    const sent = answers(
      { content: [{ type: 'text', text: 'pong' }], stop_reason: 'end_turn' },
      { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' },
    );
    await provider().chat({ messages: [{ role: 'user', content: 'ping' }], maxTokens: 1 });
    await provider().chatWithTools({ messages: [{ role: 'user', content: 'x' }], tools, maxTokens: 1024 });
    expect(sent[0].max_tokens).toBe(4096);
    expect(sent[1].max_tokens).toBe(4096);
  });

  it('finds the answer after thinking blocks', async () => {
    answers({ content: [thinking, { type: 'text', text: 'Hello! How can I help?' }], stop_reason: 'end_turn' });
    await expect(provider().chat({ messages: [{ role: 'user', content: 'hi' }] })).resolves.toBe('Hello! How can I help?');
  });

  it('ping works on a thinking model', async () => {
    answers({ content: [thinking, { type: 'text', text: 'pong' }], stop_reason: 'end_turn' });
    await expect(provider().ping()).resolves.toEqual({ ok: true, model: 'claude-haiku-5-5' });
  });

  it('sends the thinking blocks back unchanged with the tool results', async () => {
    const turn1 = [thinking, { type: 'tool_use', id: 'tu_1', name: 'lookup_maid', input: { id: '42' } }];
    const sent = answers(
      { content: turn1, stop_reason: 'tool_use' },
      { content: [{ type: 'text', text: 'Found her.' }], stop_reason: 'end_turn' },
    );
    const p = provider();
    const messages: AgentMessage[] = [{ role: 'system', content: 'You help sponsors.' }, { role: 'user', content: 'Maid 42?' }];

    const r1 = await p.chatWithTools({ messages, tools });
    expect(r1.kind).toBe('tool_calls');
    if (r1.kind !== 'tool_calls') return;
    expect(r1.calls).toEqual([{ id: 'tu_1', name: 'lookup_maid', arguments: { id: '42' } }]);

    // What the agent loop does with a tool_calls result:
    messages.push({ role: 'assistant', content: r1.rawAssistantText ?? null, tool_calls: r1.calls, providerContent: r1.providerContent });
    messages.push({ role: 'tool', tool_call_id: 'tu_1', content: '{"name":"Almaz"}' });

    await expect(p.chatWithTools({ messages, tools })).resolves.toEqual({ kind: 'text', text: 'Found her.' });
    const replayed = (sent[1].messages as Array<{ role: string; content: unknown }>)[1];
    expect(replayed).toEqual({ role: 'assistant', content: turn1 });
  });

  it('a refusal is a ProviderError that says so', async () => {
    answers({ content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'general_harms', explanation: null } });
    const err = await provider().chat({ messages: [{ role: 'user', content: 'x' }] }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).toMatch(/declined.*general_harms/);
  });

  it('running out of max_tokens before any answer says so', async () => {
    answers({ content: [thinking], stop_reason: 'max_tokens' });
    const err = await provider().chatWithTools({ messages: [{ role: 'user', content: 'x' }], tools }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).toMatch(/max_tokens/);
  });
});
