import { ProviderError } from './types';

/**
 * Send a request to a provider and read the body.
 *
 * A request that never gets an HTTP answer (DNS, TLS, connection reset) is a
 * provider failure like a 5xx is, so it is raised as a ProviderError. The
 * agent sends the holding line and writes ai_agent_failures only for
 * ProviderError; a plain TypeError from fetch used to leave the customer with
 * no reply at all and nothing in the failure log.
 *
 * The message is stable ("<Name> unreachable") so failures group by cause;
 * the underlying detail goes in `providerBody`.
 */
export async function providerFetch(
  name: string,
  url: string,
  init: RequestInit
): Promise<{ res: Response; raw: string }> {
  try {
    const res = await fetch(url, init);
    return { res, raw: await res.text() };
  } catch (e) {
    throw new ProviderError(
      `${name} unreachable`,
      undefined,
      e instanceof Error ? e.message : String(e)
    );
  }
}

/**
 * A provider answered with an HTTP error. The message is "<Name> <status>" followed by the cause the
 * provider gave, in brackets: "Anthropic 404 (model: anthropic/claude-haiku-4.5)". The status comes
 * first because the AI health report groups failures by the text before "(" and the owner's monitor
 * reads 401/402/403 from it. Anything that looks like a key is masked; long causes are cut short.
 */
export function providerHttpError(name: string, status: number, raw: string): ProviderError {
  const detail = errorDetail(raw);
  return new ProviderError(detail ? `${name} ${status} (${detail})` : `${name} ${status}`, status, raw);
}

function errorDetail(raw: string): string | null {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return null; // an HTML error page says nothing useful
  }
  const b = body as { error?: unknown; message?: unknown } | null;
  const e = b?.error as { message?: unknown } | string | undefined;
  const msg =
    typeof e === 'string' ? e
      : typeof e?.message === 'string' ? e.message
        : typeof b?.message === 'string' ? b.message
          : null;
  if (!msg) return null;
  const clean = msg
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_\-*.]{6,}/g, '$1-…')
    .replace(/\b[A-Za-z0-9_\-]{32,}\b/g, '…')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return null;
  return clean.length > 140 ? `${clean.slice(0, 139)}…` : clean;
}

/** A gateway's HTML error page with status 200 is a provider failure too. */
export function parseProviderJson(name: string, raw: string, status: number) {
  try {
    return JSON.parse(raw);
  } catch {
    throw new ProviderError(
      `${name} returned invalid JSON`,
      status,
      raw.slice(0, 500)
    );
  }
}
