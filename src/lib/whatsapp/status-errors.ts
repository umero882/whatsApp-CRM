/**
 * Meta's failure reasons on message status webhooks.
 *
 * When a message fails, Meta sends `statuses[].errors[]` alongside
 * `status: "failed"` — e.g. code 131026 "Message undeliverable" or
 * 131047 "Re-engagement message". The webhook used to drop this array,
 * so a failed delivery showed a red ✗ with no way to tell why.
 */

export interface MetaStatusError {
  code?: number
  title?: string
  message?: string
  error_data?: { details?: string }
  href?: string
}

export interface StatusFailure {
  /** Meta's numeric error code, or null if none was sent. */
  code: number | null
  /** One human-readable line, capped for storage. */
  message: string
}

const MAX_LEN = 500

/**
 * Collapse Meta's `errors` array into one code + one readable line.
 * Returns null when there is nothing usable (no array, or empty).
 *
 * Shape: "131026 Message undeliverable: <details>". When several
 * errors arrive they are joined with " | "; the code is the first one's.
 */
export function describeStatusErrors(
  errors: MetaStatusError[] | undefined | null,
): StatusFailure | null {
  if (!Array.isArray(errors) || errors.length === 0) return null

  const parts: string[] = []
  let code: number | null = null

  for (const e of errors) {
    if (!e || typeof e !== 'object') continue
    const c = typeof e.code === 'number' && Number.isFinite(e.code) ? e.code : null
    if (code === null && c !== null) code = c
    const title = (e.title || e.message || '').trim()
    const details = (e.error_data?.details || '').trim()
    let line = [c !== null ? String(c) : '', title].filter(Boolean).join(' ')
    if (details && details !== title) line = line ? `${line}: ${details}` : details
    if (line) parts.push(line)
  }

  if (parts.length === 0 && code === null) return null
  const message = (parts.join(' | ') || `Error ${code}`).slice(0, MAX_LEN)
  return { code, message }
}
