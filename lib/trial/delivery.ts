import { emailAddress, type TrialInput } from './input';
import { ServiceError } from '../services/http';

export type DeliveryConfig = { apiKey: string; from: string; recipients: string[] };

export function trialDeliveryConfig(env: Record<string, string | undefined>): DeliveryConfig | null {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.TRIAL_FROM_EMAIL?.trim() ?? '';
  const configured = env.TRIAL_NOTIFY_EMAILS?.trim() ? env.TRIAL_NOTIFY_EMAILS.split(',').map(value => value.trim()) : [];
  const primary = env.TRIAL_PRIMARY_NOTIFY_EMAIL?.trim();
  const recipients = primary ? [primary, ...configured.filter(value => value.toLowerCase() !== primary.toLowerCase())] : configured;
  if (!apiKey || !emailAddress.safeParse(from).success || recipients.length === 0
    || new Set(recipients.map(value => value.toLowerCase())).size !== recipients.length
    || recipients.some(value => !emailAddress.safeParse(value).success)) return null;
  return { apiKey, from, recipients };
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[character]!);

export function trialConfirmation(input: TrialInput) {
  const firstName = input.name.trim().split(/\s+/u)[0];
  const paragraphs = [
    `Hi ${firstName},`,
    'Thank you for your interest in CARIOX! We’ve received your free trial request, and someone from our team will contact you to coordinate your first class and answer any questions.',
    'If you selected a preferred date and time, we’ll confirm availability when we reach out.',
    'Have a question in the meantime? Simply reply to this email.',
    'We look forward to welcoming you to the academy!',
  ];
  return {
    subject: 'We received your CARIOX free trial request',
    text: [...paragraphs, 'The CARIOX Team\nhello@carioxgym.com\n(801) 602-4485'].join('\n\n'),
    html: '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>'
      + '<body style="margin:0;background:#f5f4f0;color:#18251f;font-family:Arial,sans-serif"><main style="max-width:560px;margin:32px auto;padding:32px;background:#ffffff;border-top:4px solid #c99c39">'
      + '<p style="font-size:22px;font-weight:bold;letter-spacing:2px;color:#123b2d">CARIOX</p>'
      + paragraphs.map(paragraph => `<p style="font-size:16px;line-height:1.7">${escapeHtml(paragraph)}</p>`).join('')
      + '<p style="font-size:16px;line-height:1.7"><strong>The CARIOX Team</strong><br><a style="color:#123b2d" href="mailto:hello@carioxgym.com">hello@carioxgym.com</a><br><a style="color:#123b2d" href="tel:+18016024485">(801) 602-4485</a></p></main></body></html>',
  };
}

export async function sendTrialConfirmation(settings: DeliveryConfig, eventId: string, input: TrialInput, send: typeof fetch) {
  const response = await send('https://api.resend.com/emails', {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Bearer ${settings.apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `cariox-trial-confirmation/${eventId}` },
    body: JSON.stringify({ from: `CARIOX <${settings.from}>`, to: [input.email], reply_to: 'hello@carioxgym.com', ...trialConfirmation(input) }),
  });
  return resendIdentifier(response);
}

export async function resendIdentifier(response: Response) {
  if (!response.ok) throw new ServiceError(response.status, 'EMAIL_REJECTED', 'Resend did not accept the request');
  const result: unknown = await response.json();
  const id = result && typeof result === 'object' && 'id' in result ? result.id : undefined;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('Resend did not return a valid identifier');
  }
  return id;
}

export async function sendTrialNotification(settings: DeliveryConfig, eventId: string, input: TrialInput, send: typeof fetch) {
  const preference = input.preferredTime;
  const response = await send('https://api.resend.com/emails', {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Bearer ${settings.apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `cariox-trial/${eventId}` },
    body: JSON.stringify({
      from: settings.from, to: settings.recipients, reply_to: input.email,
      subject: 'New CARIOX free trial request',
      text: [
        'A visitor requested a free trial class. Please contact them to coordinate their first class.',
        '', `Full name: ${input.name}`, `Email: ${input.email}`, `Phone: ${input.phone}`,
        '', 'Areas of interest:', ...input.interests.map(value => `- ${value}`),
        ...(preference ? ['', `Preferred class: ${preference.className}`, `Preferred date: ${preference.date}`,
          `Preferred time: ${preference.time} (academy local time)`, 'Please confirm the date and time with the visitor.'] : []),
        '', `Request reference: ${eventId}`,
      ].join('\n'),
    }),
  });
  return resendIdentifier(response);
}
