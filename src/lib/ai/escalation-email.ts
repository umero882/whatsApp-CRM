/**
 * Emails the operator's own mailbox when the AI agent hands a conversation to
 * a human.
 *
 * The WhatsApp forward and the admin app push only reach the operator's phone.
 * This note is the one copy that a mailbox search or a daily check can read,
 * so a handover is noticed when nobody has the phone in hand.
 *
 * Sent from EMAIL_MAILBOX to itself with the Gmail connection that already
 * sends customer replies. The inbound email pipeline drops mail from its own
 * address (`loop_self` in lib/email/filters.ts), so the note never comes back
 * as a customer conversation.
 *
 * The customer's name is not included and long numbers are masked: the link
 * opens the conversation, where both are.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Channel } from '@/lib/channels/router';

const DEFAULT_CRM_URL = 'https://crm.ethiopianmaids.com';

export interface EscalationEmailInput {
  conversationId: string;
  channel: Channel;
  reason: string;
  issueSummary: string | null;
  urgent: boolean;
}

/** Masks phone, passport-length and account numbers. Keeps amounts and years. */
export function maskLongNumbers(text: string): string {
  return text.replace(/\+?\d(?:[\s().-]?\d){6,}/g, '[number in CRM]');
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Pure — exported for tests. */
export function buildEscalationEmail(
  input: EscalationEmailInput,
  crmUrl: string = process.env.CRM_PUBLIC_URL || DEFAULT_CRM_URL,
): { subject: string; text: string } {
  const reason = maskLongNumbers(oneLine(input.reason));
  const where = input.channel === 'email' ? 'an email' : 'a WhatsApp';
  const lines = [
    `The AI handed ${where} conversation to a person.`,
    '',
    `Why: ${reason}`,
  ];
  if (input.issueSummary?.trim()) {
    lines.push(`Customer needs: ${maskLongNumbers(oneLine(input.issueSummary))}`);
  }
  const base = crmUrl.replace(/\/+$/, '');
  lines.push('', `Open it: ${base}/inbox?c=${encodeURIComponent(input.conversationId)}`);
  if (input.channel === 'whatsapp') {
    lines.push(
      '',
      'WhatsApp takes a free-form reply for 24 hours after the customer\'s last message. After that only an approved template can be sent.',
    );
  }
  return {
    subject: `${input.urgent ? '[CRM handover] URGENT: ' : '[CRM handover] '}${reason}`.slice(0, 180),
    text: lines.join('\n'),
  };
}

/** RFC 2047 — the reason can be in Arabic or Amharic. */
function encodeHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  const words: string[] = [];
  let chunk = '';
  for (const char of value) {
    // An encoded word may not pass 75 characters: 45 bytes → 60 in base64.
    if (Buffer.byteLength(chunk + char, 'utf8') > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += char;
  }
  if (chunk) words.push(chunk);
  return words
    .map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`)
    .join('\r\n ');
}

/** Pure — exported for tests. Returns the base64url message Gmail expects. */
export function buildRawNote(mailbox: string, mail: { subject: string; text: string }): string {
  const message = [
    `From: "Ethiopian Maids CRM" <${mailbox}>`,
    `To: ${mailbox}`,
    `Subject: ${encodeHeader(mail.subject)}`,
    'Auto-Submitted: auto-generated',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(mail.text, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'),
  ].join('\r\n');
  return Buffer.from(message, 'utf8').toString('base64url');
}

/**
 * Returns false when no mailbox is configured. Throws when Gmail refuses: the
 * caller treats that as non-fatal, like the other two notices.
 */
export async function emailOperatorOfEscalation(
  sb: SupabaseClient,
  input: EscalationEmailInput,
): Promise<boolean> {
  const mailbox = process.env.EMAIL_MAILBOX?.trim();
  if (!mailbox) return false;
  // Loaded on use: googleapis is heavy and most agent runs never escalate.
  const [{ getRefreshToken }, { makeGmailClient }] = await Promise.all([
    import('@/lib/email/oauth'),
    import('@/lib/email/gmail-client'),
  ]);
  const client = makeGmailClient(await getRefreshToken(sb, mailbox));
  await client.send({ raw: buildRawNote(mailbox, buildEscalationEmail(input)) });
  return true;
}
