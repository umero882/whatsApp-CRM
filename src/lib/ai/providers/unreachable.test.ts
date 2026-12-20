import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeProvider, ProviderError, type ProviderId } from './index';

/**
 * A provider that cannot be reached, or answers with something that is not
 * JSON, must fail as a ProviderError like any HTTP error does. The agent only
 * sends the holding line and writes ai_agent_failures for ProviderError; any
 * other error used to leave the customer with no reply and no log row.
 */

const ids: ProviderId[] = ['openai', 'anthropic', 'openrouter', 'ollama'];
const make = (id: ProviderId) =>
  makeProvider(id, { model: 'test-model', apiKey: 'test-key' });
const messages = [{ role: 'user' as const, content: 'hello' }];

const networkDown = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new TypeError('fetch failed');
    })
  );
const htmlAnswer = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response('<html>502 Bad Gateway</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        })
    )
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(ids)('%s provider — chat()', (id) => {
  it('fails as a ProviderError when the provider cannot be reached', async () => {
    networkDown();
    const err = await make(id)
      .chat({ messages })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).message).toMatch(/unreachable$/);
    expect((err as ProviderError).providerBody).toBe('fetch failed');
  });

  it('fails as a ProviderError when the answer is not JSON', async () => {
    htmlAnswer();
    const err = await make(id)
      .chat({ messages })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).message).toMatch(/returned invalid JSON$/);
    expect((err as ProviderError).status).toBe(200);
  });
});

describe.each(['openai', 'anthropic', 'openrouter'] as ProviderId[])(
  '%s provider — chatWithTools() (the agent path)',
  (id) => {
    it('fails as a ProviderError when the provider cannot be reached', async () => {
      networkDown();
      const err = await make(id)
        .chatWithTools({ messages, tools: [] })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderError);
      expect((err as ProviderError).message).toMatch(/unreachable$/);
    });

    it('fails as a ProviderError when the answer is not JSON', async () => {
      htmlAnswer();
      const err = await make(id)
        .chatWithTools({ messages, tools: [] })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderError);
      expect((err as ProviderError).message).toMatch(/returned invalid JSON$/);
    });
  }
);

describe('an HTTP error keeps its existing wording', () => {
  it('still reports the status code, which the monitor reads', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"no credit"}', { status: 402 }))
    );
    const err = await make('openrouter')
      .chatWithTools({ messages, tools: [] })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    // The status code stays first (the monitor reads it); the provider's name and reason follow.
    expect((err as ProviderError).message).toBe('OpenRouter 402 (no credit)');
    expect((err as ProviderError).status).toBe(402);
  });
});
