/**
 * Switching provider in Settings → AI provider.
 *
 * A model name, a custom address and an API key all belong to one provider: OpenRouter calls Claude
 * "anthropic/claude-haiku-4.5", Anthropic calls it "claude-haiku-5-5", and an OpenRouter key means
 * nothing to Anthropic. Carrying them over to another provider made its connection check fail with a
 * bare "404" (2026-12-20). So a different provider starts from its own defaults and needs its own
 * key; switching back to the saved provider restores what was saved.
 */

export interface SavedProviderConfig {
  provider: string;
  model: string;
  baseUrl: string;
  /** The masked key the settings API returns for a stored key. */
  apiKey: string;
}

export interface ProviderFields {
  model: string;
  baseUrl: string;
  apiKey: string;
  /** A new key must be pasted before saving. */
  keyRequired: boolean;
}

export function fieldsForProvider(
  next: string,
  saved: SavedProviderConfig | null,
  defaultModel: string,
): ProviderFields {
  if (saved && saved.provider === next) {
    return { model: saved.model, baseUrl: saved.baseUrl, apiKey: saved.apiKey, keyRequired: false };
  }
  return { model: defaultModel, baseUrl: '', apiKey: '', keyRequired: true };
}

/**
 * Server side of the same rule: changing to another provider without sending a new key would test
 * (and store) the old provider's key against the new one. Ollama needs no key; a first save, with
 * nothing stored yet, is checked by the route itself.
 */
export function providerChangeNeedsKey(
  storedProvider: string | null | undefined,
  nextProvider: string,
  hasNewKey: boolean,
): boolean {
  if (!storedProvider || nextProvider === 'ollama' || hasNewKey) return false;
  return storedProvider !== nextProvider;
}
