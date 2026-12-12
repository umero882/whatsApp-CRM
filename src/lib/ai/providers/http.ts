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
