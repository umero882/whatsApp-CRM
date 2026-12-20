import type {
  ChatProvider,
  ChatCallOptions,
  ChatCallToolsOptions,
  ChatMessage,
  ChatToolsResult,
  ProviderInit,
  ToolCall,
} from './types';
import { ProviderError } from './types';
import { parseProviderJson, providerFetch, providerHttpError } from './http';

/**
 * Newer Claude models (Claude Haiku 5.5 and later) think before they answer, and the thinking
 * counts toward max_tokens. A cap sized for the answer alone can be used up before any text,
 * so every request gets at least this much room. Only tokens actually produced are billed.
 */
const MIN_MAX_TOKENS = 4096;

type Block = { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> };
type MessagesResponse = { content?: Block[]; stop_reason?: string; stop_details?: { category?: string | null } | null };

/**
 * Anthropic differs from OpenAI in ways the adapter normalizes:
 *   1. `system` is a top-level field, not a message role.
 *   2. The response is a list of typed blocks (`thinking`, `text`, `tool_use`), not `choices`.
 *      Read blocks by type: a response can start with thinking blocks.
 *   3. No `temperature`: Claude Haiku 5.5 and newer reject sampling parameters, so the
 *      caller's temperature is not sent. Reply style comes from the prompt.
 *   4. In a tool loop, the assistant turn (thinking blocks included) goes back unchanged.
 */
export class AnthropicProvider implements ChatProvider {
  readonly id = 'anthropic' as const;
  private readonly model: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(init: ProviderInit) {
    if (!init.apiKey) throw new ProviderError('Anthropic requires an API key');
    this.model = init.model;
    this.apiKey = init.apiKey;
    this.baseUrl = (init.baseUrl || 'https://api.anthropic.com/v1').replace(/\/$/, '');
  }

  private async send(body: Record<string, unknown>): Promise<{ json: MessagesResponse; blocks: Block[]; status: number; raw: string }> {
    const { res, raw } = await providerFetch('Anthropic', `${this.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw providerHttpError('Anthropic', res.status, raw);
    const json = parseProviderJson('Anthropic', raw, res.status) as MessagesResponse;
    if (json?.stop_reason === 'refusal') {
      const category = json.stop_details?.category;
      throw new ProviderError(`Anthropic declined to answer (refusal${category ? `: ${category}` : ''})`, res.status, raw);
    }
    const blocks = Array.isArray(json?.content) ? json.content : [];
    return { json, blocks, status: res.status, raw };
  }

  private noAnswer(json: MessagesResponse, what: string, status: number, raw: string): ProviderError {
    return json?.stop_reason === 'max_tokens'
      ? new ProviderError('Anthropic stopped at max_tokens before answering', status, raw)
      : new ProviderError(`Anthropic returned no ${what}`, status, raw);
  }

  async chat(opts: ChatCallOptions): Promise<string> {
    const system = opts.messages.find((m) => m.role === 'system')?.content;
    const turns: ChatMessage[] = opts.messages.filter((m) => m.role !== 'system');

    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: Math.max(opts.maxTokens ?? 1024, MIN_MAX_TOKENS),
      messages: turns,
    };
    if (system) body.system = system;

    const { json, blocks, status, raw } = await this.send(body);
    const block = blocks.find((b) => b.type === 'text');
    if (!block?.text) throw this.noAnswer(json, 'text block', status, raw);
    return block.text;
  }

  async chatWithTools(opts: ChatCallToolsOptions): Promise<ChatToolsResult> {
    const systemContent = opts.messages
      .filter((m) => m.role === 'system')
      .map((m) => (m as { content: string }).content)
      .join('\n\n');

    // Translate AgentMessage[] → Anthropic wire messages.
    const turns: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];
    for (const m of opts.messages) {
      if (m.role === 'system') continue;
      if (m.role === 'user') {
        turns.push({ role: 'user', content: m.content });
      } else if (m.role === 'tool') {
        // Anthropic delivers tool results as a user-turn block array.
        turns.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: m.tool_call_id,
              content: m.content,
            },
          ],
        });
      } else if (m.role === 'assistant') {
        if (m.providerContent?.length) {
          // Our own earlier answer, exactly as the API returned it (thinking blocks included).
          turns.push({ role: 'assistant', content: m.providerContent });
        } else if (m.tool_calls?.length) {
          const blocks: Array<Record<string, unknown>> = [];
          if (m.content) blocks.push({ type: 'text', text: m.content });
          for (const tc of m.tool_calls) {
            blocks.push({
              type: 'tool_use',
              id: tc.id,
              name: tc.name,
              input: tc.arguments,
            });
          }
          turns.push({ role: 'assistant', content: blocks });
        } else {
          turns.push({ role: 'assistant', content: m.content ?? '' });
        }
      }
    }

    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: Math.max(opts.maxTokens ?? 1024, MIN_MAX_TOKENS),
      messages: turns,
      tools: opts.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      })),
      tool_choice: opts.forceToolUse ? { type: 'any' } : { type: 'auto' },
    };
    if (systemContent) body.system = systemContent;

    const { json, blocks, status, raw } = await this.send(body);

    const calls: ToolCall[] = blocks
      .filter((b) => b.type === 'tool_use')
      .map((b) => ({
        id: b.id as string,
        name: b.name as string,
        arguments: b.input ?? {},
      }));

    if (calls.length > 0) {
      const text = blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      return { kind: 'tool_calls', calls, rawAssistantText: text || undefined, providerContent: blocks };
    }

    const textBlock = blocks.find((b) => b.type === 'text');
    if (textBlock?.text) return { kind: 'text', text: textBlock.text };

    throw this.noAnswer(json, 'text or tool_use', status, raw);
  }

  async ping(): Promise<{ ok: true; model: string } | { ok: false; error: string }> {
    try {
      await this.chat({
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: 1,
      });
      return { ok: true, model: this.model };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
}
