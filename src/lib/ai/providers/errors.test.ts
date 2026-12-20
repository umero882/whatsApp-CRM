import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeProvider, ProviderError, type ProviderId } from './index';

/**
 * An HTTP error from a provider names the cause the provider gave, in brackets after the status:
 * "Anthropic 404 (model: …)". The status stays first, so the AI health report still groups by the
 * text before "(" and the clone's monitor still reads 401/402/403.
 */

const make = (id: ProviderId, model = 'test-model') => makeProvider(id, { model, apiKey: 'test-key' });
const messages = [{ role: 'user' as const, content: 'hello' }];
const answer = (status: number, body: string) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
const fail = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as ProviderError);

afterEach(() => vi.unstubAllGlobals());

describe('provider HTTP errors say why', () => {
  it("Anthropic: names the model it couldn't find", async () => {
    answer(404, JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'model: anthropic/claude-haiku-4.5' } }));
    const err = await fail(make('anthropic', 'anthropic/claude-haiku-4.5').chat({ messages }));
    expect(err).toBeInstanceOf(ProviderError);
    expect(err?.message).toBe('Anthropic 404 (model: anthropic/claude-haiku-4.5)');
    expect(err?.status).toBe(404);
  });

  it('OpenRouter: the tool-calling path says OpenRouter, not OpenAI', async () => {
    answer(402, JSON.stringify({ error: { message: 'Insufficient credits', code: 402 } }));
    const err = await fail(make('openrouter').chatWithTools({ messages, tools: [] }));
    expect(err?.message).toBe('OpenRouter 402 (Insufficient credits)');
  });

  it('OpenAI: a key quoted in the error is masked', async () => {
    answer(401, JSON.stringify({ error: { message: 'Incorrect API key provided: sk-proj-AbCdEf1234567890xyz. You can find your API key at https://platform.openai.com.' } }));
    const err = await fail(make('openai').chat({ messages }));
    expect(err?.message).toMatch(/^OpenAI 401 \(Incorrect API key provided: sk-…/);
    expect(err?.message).not.toContain('AbCdEf1234567890');
  });

  it('Ollama: a plain string error is kept', async () => {
    answer(404, JSON.stringify({ error: "model 'llama9' not found" }));
    const err = await fail(make('ollama').chat({ messages }));
    expect(err?.message).toBe("Ollama 404 (model 'llama9' not found)");
  });

  it('an error page with no JSON keeps the bare status', async () => {
    answer(502, '<html>502 Bad Gateway</html>');
    const err = await fail(make('anthropic').chat({ messages }));
    expect(err?.message).toBe('Anthropic 502');
  });

  it('a very long explanation is cut short', async () => {
    answer(400, JSON.stringify({ error: { message: 'x '.repeat(500) } }));
    const err = await fail(make('anthropic').chat({ messages }));
    expect(err!.message.length).toBeLessThan(200);
  });
});
