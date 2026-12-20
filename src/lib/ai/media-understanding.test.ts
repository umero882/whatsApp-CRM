import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/whatsapp/meta-api', () => ({
  getMediaUrl: vi.fn(async () => ({ url: 'https://lookaside.fb/media', mimeType: 'audio/ogg' })),
  downloadMedia: vi.fn(async () => ({ buffer: Buffer.from('fake-ogg'), contentType: 'audio/ogg' })),
}));

import { understandMedia } from './media-understanding';
import { downloadMedia } from '@/lib/whatsapp/meta-api';

afterEach(() => vi.restoreAllMocks());

describe('understandMedia — voice', () => {
  it('transcribes an audio note via Whisper and returns kind=voice', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ text: 'እኔ አማርኛ እናገራለሁ', language: 'amharic' }), { status: 200 }),
    );
    const r = await understandMedia({
      mediaId: 'm1', contentType: 'audio', mimeType: 'audio/ogg',
      accessToken: 'tok', vision: { provider: 'openrouter', apiKey: 'or', model: 'openai/gpt-4o-mini' }, openaiKey: 'oa',
    });
    expect(r.kind).toBe('voice');
    expect(r.transcript).toContain('አማርኛ');
    expect(r.language?.toLowerCase()).toContain('amharic');
    expect(r.summary).toContain('አማርኛ');
    // Whisper endpoint was called
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/audio/transcriptions',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});

describe('understandMedia — vision', () => {
  it('classifies a passport image and extracts safe fields', async () => {
    const content = JSON.stringify({
      kind: 'passport',
      fields: { full_name: 'Almaz Tesfaye', first_name: 'Almaz', nationality: 'Ethiopian',
                passport_number: 'EP1234567', passport_expiry: '2028-04-15', date_of_birth: '1996-02-03' },
      summary: 'Ethiopian passport for Almaz Tesfaye, expires 2028-04-15',
      confidence: 0.94,
    });
    vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 }),
    );
    const r = await understandMedia({
      mediaId: 'm2', contentType: 'image', mimeType: 'image/jpeg',
      accessToken: 'tok', vision: { provider: 'openrouter', apiKey: 'or', model: 'openai/gpt-4o-mini' }, openaiKey: 'oa',
    });
    expect(r.kind).toBe('passport');
    expect(r.fields?.nationality).toBe('Ethiopian');
    expect(r.fields?.passport_number).toBe('EP1234567');
    expect(r.confidence).toBeGreaterThan(0.9);
  });

  it('falls back to kind=other on unparseable model output', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: 'not json' } }] }), { status: 200 }),
    );
    const r = await understandMedia({
      mediaId: 'm3', contentType: 'image', mimeType: 'image/jpeg',
      accessToken: 'tok', vision: { provider: 'openrouter', apiKey: 'or', model: 'openai/gpt-4o-mini' }, openaiKey: 'oa',
    });
    expect(r.kind).toBe('other');
    expect(r.confidence).toBeLessThan(0.6);
  });
});

describe('understandMedia — vision follows the configured provider', () => {
  const passport = JSON.stringify({ kind: 'passport', fields: { nationality: 'Ethiopian' }, summary: 'Ethiopian passport', confidence: 0.9 });

  it('reads the photo with Claude when the provider is anthropic (no OpenRouter, no temperature)', async () => {
    vi.mocked(downloadMedia).mockResolvedValueOnce({ buffer: Buffer.from('fake-jpg'), contentType: 'image/jpeg' });
    const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({
        content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: passport }],
        stop_reason: 'end_turn',
      }), { status: 200 }),
    );
    const r = await understandMedia({
      mediaId: 'm4', contentType: 'image', mimeType: 'image/jpeg',
      accessToken: 'tok', vision: { provider: 'anthropic', apiKey: 'sk-ant', model: 'claude-haiku-5-5' }, openaiKey: 'oa',
    });
    expect(r.kind).toBe('passport');
    expect(r.fields?.nationality).toBe('Ethiopian');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('sk-ant');
    const body = JSON.parse(String(init.body));
    expect(body).not.toHaveProperty('temperature');
    expect(body.model).toBe('claude-haiku-5-5');
    expect(body.messages[0].content[0]).toEqual({
      type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from('fake-jpg').toString('base64') },
    });
  });

  it("uses OpenAI's own address when the provider is openai (not OpenRouter's)", async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: passport } }] }), { status: 200 }),
    );
    await understandMedia({
      mediaId: 'm5', contentType: 'image', mimeType: 'image/jpeg',
      accessToken: 'tok', vision: { provider: 'openai', apiKey: 'sk-oa', model: 'gpt-4o-mini' }, openaiKey: 'oa',
    });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/chat/completions');
  });
});

// Only voice notes need OpenAI (Whisper). A missing OPENAI_API_KEY must not take photo
// reading down with it, and a voice note must fail clearly instead of calling Whisper keyless.
describe('understandMedia — no OpenAI key', () => {
  const claude = { provider: 'anthropic' as const, apiKey: 'sk-ant', model: 'claude-haiku-5-5' };

  it('refuses a voice note with a clear error, before downloading it', async () => {
    // Stubbed so a regression can never reach the real Whisper endpoint.
    const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValue(new Response('{}', { status: 500 }));
    vi.mocked(downloadMedia).mockClear();
    await expect(understandMedia({
      mediaId: 'm9', contentType: 'audio', mimeType: 'audio/ogg',
      accessToken: 'tok', vision: claude, openaiKey: null,
    })).rejects.toThrow(/OPENAI_API_KEY/);
    expect(downloadMedia).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still reads a photo with Claude', async () => {
    const answer = JSON.stringify({
      kind: 'passport', fields: { nationality: 'Ethiopian' }, summary: 'Ethiopian passport', confidence: 0.9,
    });
    const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ content: [{ type: 'text', text: answer }] }), { status: 200 }),
    );
    const r = await understandMedia({
      mediaId: 'm10', contentType: 'image', mimeType: 'image/jpeg',
      accessToken: 'tok', vision: claude, openaiKey: null,
    });
    expect(r.kind).toBe('passport');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.anthropic.com/v1/messages');
  });
});
