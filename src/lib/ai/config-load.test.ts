import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => `dec(${s})` }));
vi.mock('./tools/hasura', () => ({ makeHasuraClient: vi.fn(() => ({ query: vi.fn() })) }));

import { loadMediaConfig } from './config-load';

const PROVIDER = { provider: 'anthropic', model: 'claude-haiku-5-5', base_url: null, encrypted_api_key: 'k' };
const AGENT = { hasura_url: 'https://hasura.example/v1/graphql', encrypted_hasura_admin_secret: 's' };

function fakeSupabase(rows: { provider: unknown; agent: unknown }): SupabaseClient {
  return {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: table === 'ai_provider_config' ? rows.provider : rows.agent }),
        }),
      }),
    }),
  } as unknown as SupabaseClient;
}

afterEach(() => vi.unstubAllEnvs());

describe('loadMediaConfig', () => {
  it('still returns the photo config when OPENAI_API_KEY is unset (only voice notes need it)', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    const cfg = await loadMediaConfig(fakeSupabase({ provider: PROVIDER, agent: AGENT }), 'u1');
    expect(cfg).not.toBeNull();
    expect(cfg!.openaiKey).toBeNull();
    expect(cfg!.vision).toEqual({
      provider: 'anthropic', apiKey: 'dec(k)', baseUrl: undefined, model: 'claude-haiku-5-5',
    });
  });

  it('passes the OpenAI key through for voice notes when it is set', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-oa');
    const cfg = await loadMediaConfig(fakeSupabase({ provider: PROVIDER, agent: AGENT }), 'u1');
    expect(cfg!.openaiKey).toBe('sk-oa');
  });

  it('returns null when the workspace has no AI provider configured', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-oa');
    expect(await loadMediaConfig(fakeSupabase({ provider: null, agent: AGENT }), 'u1')).toBeNull();
  });
});
