import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const { send, getRefreshToken } = vi.hoisted(() => ({
  send: vi.fn(),
  getRefreshToken: vi.fn(),
}));
vi.mock('@/lib/email/oauth', () => ({ getRefreshToken }));
vi.mock('@/lib/email/gmail-client', () => ({ makeGmailClient: () => ({ send }) }));

import {
  buildEscalationEmail,
  buildRawNote,
  emailOperatorOfEscalation,
  maskLongNumbers,
} from './escalation-email';
import { escalateToHuman } from './tools/ethiopian-maids';

const BASE = {
  conversationId: '11111111-1111-1111-1111-111111111111',
  channel: 'whatsapp' as const,
  reason: 'Visa question',
  issueSummary: 'Overstayed in the past, asks if returning is possible.',
  urgent: false,
};
const sb = {} as SupabaseClient;
const decode = (raw: string) => Buffer.from(raw, 'base64url').toString('utf8');

describe('buildEscalationEmail', () => {
  it('says why, what is needed and where to open it', () => {
    const m = buildEscalationEmail(BASE, 'https://crm.example.com/');
    expect(m.subject).toBe('[CRM handover] Visa question');
    expect(m.text).toContain('Customer needs: Overstayed in the past');
    expect(m.text).toContain(`https://crm.example.com/inbox?c=${BASE.conversationId}`);
    expect(m.text).toContain('24 hours');
  });

  it('marks urgent ones, and leaves the WhatsApp window out for email', () => {
    const m = buildEscalationEmail({ ...BASE, urgent: true, channel: 'email', issueSummary: null });
    expect(m.subject).toContain('URGENT');
    expect(m.text).toContain('handed an email conversation');
    expect(m.text).not.toContain('24 hours');
    expect(m.text).not.toContain('Customer needs');
  });

  it('masks phone numbers but keeps years and amounts', () => {
    expect(maskLongNumbers('call +251 900 000 000 or 0500000000')).toBe(
      'call [number in CRM] or [number in CRM]',
    );
    expect(maskLongNumbers('paid 2000 AED in 2020')).toBe('paid 2000 AED in 2020');
  });
});

describe('buildRawNote', () => {
  it('goes from the mailbox to itself, marked as automatic', () => {
    const raw = decode(buildRawNote('ops@example.com', { subject: 'Hi', text: 'Body' }));
    expect(raw).toContain('To: ops@example.com\r\n');
    expect(raw).toContain('Auto-Submitted: auto-generated');
    expect(raw).toContain('Subject: Hi\r\n');
    expect(raw.endsWith(Buffer.from('Body').toString('base64'))).toBe(true);
  });

  it('cannot be made to add a header, and survives Amharic', () => {
    const { subject, text } = buildEscalationEmail({
      ...BASE,
      reason: 'የአገልግሎት ክፍያ ጥያቄ ስለ ሰራተኛ ቅጥር\r\nBcc: someone@example.com',
    });
    const raw = decode(buildRawNote('ops@example.com', { subject, text }));
    expect(raw).not.toMatch(/^Bcc:/m);
    const encoded = [...raw.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)];
    expect(encoded.map((m) => Buffer.from(m[1], 'base64').toString('utf8')).join('')).toBe(subject);
    expect(encoded.every((m) => m[0].length <= 75)).toBe(true);
  });
});

describe('emailOperatorOfEscalation', () => {
  beforeEach(() => {
    send.mockResolvedValue({ id: 'sent-1' });
    getRefreshToken.mockResolvedValue('token');
  });

  it('sends one note to the configured mailbox', async () => {
    await expect(emailOperatorOfEscalation(sb, BASE)).resolves.toBe(true);
    expect(getRefreshToken).toHaveBeenCalledWith(sb, process.env.EMAIL_MAILBOX);
    expect(send).toHaveBeenCalledTimes(1);
    expect(decode(send.mock.calls[0][0].raw)).toContain(`To: ${process.env.EMAIL_MAILBOX}\r\n`);
  });

  it('does nothing without a mailbox', async () => {
    vi.stubEnv('EMAIL_MAILBOX', '');
    await expect(emailOperatorOfEscalation(sb, BASE)).resolves.toBe(false);
    expect(send).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});

describe('escalateToHuman and the email note', () => {
  function makeSupabase() {
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'update', 'insert', 'upsert']) chain[m] = () => chain;
    chain.maybeSingle = async () => ({ data: null });
    chain.single = async () => ({ data: null });
    return { from: () => chain } as unknown as SupabaseClient;
  }
  const ctx = {
    supabase: makeSupabase(),
    userId: 'u1',
    conversationId: BASE.conversationId,
    channel: 'whatsapp' as const,
    contactPhone: '251900000000',
    contactName: 'Alem',
    escalationPhone: null,
    hasuraUrl: null,
    hasuraAdminSecret: null,
    whatsapp: null,
  };

  it('sends the note without the customer name or number', async () => {
    getRefreshToken.mockResolvedValue('token');
    send.mockResolvedValue({ id: 'sent-1' });
    const r = await escalateToHuman.handler({ reason: 'Visa question' }, ctx);
    expect(r).toMatchObject({ ok: true, email_notified: true });
    const [, body] = decode(send.mock.calls[0][0].raw).split('\r\n\r\n');
    const text = Buffer.from(body, 'base64').toString('utf8');
    expect(text).toContain(BASE.conversationId);
    expect(text).not.toContain('Alem');
    expect(text).not.toContain('251900000000');
  });

  it('still hands over when Gmail refuses', async () => {
    getRefreshToken.mockRejectedValue(new Error('no email_oauth row'));
    const r = await escalateToHuman.handler({ reason: 'Visa question' }, ctx);
    expect(r).toMatchObject({ ok: true, email_notified: false });
  });
});
