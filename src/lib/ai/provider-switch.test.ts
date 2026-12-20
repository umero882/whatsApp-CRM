import { describe, expect, it } from 'vitest';
import { fieldsForProvider, providerChangeNeedsKey } from './provider-switch';

const saved = { provider: 'openrouter', model: 'anthropic/claude-haiku-4.5', baseUrl: '', apiKey: '••••' };

describe('switching provider in Settings → AI provider', () => {
  it("a different provider starts from its own default model, no address and no key (the old ones belong to the old provider)", () => {
    expect(fieldsForProvider('anthropic', saved, 'claude-haiku-5-5')).toEqual({
      model: 'claude-haiku-5-5', baseUrl: '', apiKey: '', keyRequired: true,
    });
  });

  it('switching back to the saved provider restores what was saved', () => {
    expect(fieldsForProvider('openrouter', saved, 'openai/gpt-4o-mini')).toEqual({
      model: 'anthropic/claude-haiku-4.5', baseUrl: '', apiKey: '••••', keyRequired: false,
    });
  });

  it('with nothing saved yet, every provider starts from its default and needs a key', () => {
    expect(fieldsForProvider('openai', null, 'gpt-4o-mini')).toEqual({
      model: 'gpt-4o-mini', baseUrl: '', apiKey: '', keyRequired: true,
    });
  });
});

describe('the server refuses a provider change without a new key', () => {
  it('a new provider needs a new key', () => {
    expect(providerChangeNeedsKey('openrouter', 'anthropic', false)).toBe(true);
    expect(providerChangeNeedsKey('openrouter', 'anthropic', true)).toBe(false);
  });
  it('the same provider can keep its stored key', () => {
    expect(providerChangeNeedsKey('anthropic', 'anthropic', false)).toBe(false);
  });
  it('Ollama never needs a key; a first save is handled elsewhere', () => {
    expect(providerChangeNeedsKey('openai', 'ollama', false)).toBe(false);
    expect(providerChangeNeedsKey(null, 'anthropic', false)).toBe(false);
  });
});
