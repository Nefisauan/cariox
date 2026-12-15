import { handle, idempotencyKey, json, readInput, ServiceError } from '../../lib/services/http';
import { trialInput, type TrialInput } from '../../lib/trial/input';
import { sendTrialConfirmation, sendTrialNotification, trialDeliveryConfig, type DeliveryConfig } from '../../lib/trial/delivery';
import { createTrialContactSync, pacedResendFetch } from '../../lib/trial/contacts';

export interface TrialStatement {
  bind(...params: (string | number | null)[]): TrialStatement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[]; success: boolean }>;
  run(): Promise<{ success: boolean }>;
}
export interface TrialDatabase { prepare(sql: string): TrialStatement }
type Env = {
  LEADS_DB: TrialDatabase;
  TRIAL_WORKER_SECRET?: string;
  RESEND_API_KEY?: string;
  TRIAL_FROM_EMAIL?: string;
  TRIAL_NOTIFY_EMAILS?: string;
  TRIAL_PRIMARY_NOTIFY_EMAIL?: string;
  TRIAL_CONFIRMATION_ENABLED?: string;
  TRIAL_CONTACTS_ENABLED?: string;
  RESEND_CONTACTS_API_KEY?: string;
};
type Context = { waitUntil(work: Promise<unknown>): void };
type Row = { submission_key: string; event_id: string; name: string; email: string; phone: string; interests: string; preferred_time: string | null };
const leadColumns = 'submission_key,event_id,name,email,phone,interests,preferred_time';
const currentTime = () => Math.floor(Date.now() / 1000);
const retryWindow = 23 * 60 * 60;
const due = 'notification_id IS NULL AND next_attempt_at <= ? AND attempts < 8 AND (first_attempt_at IS NULL OR first_attempt_at > ?)';
const followupDue = 'completed_at IS NULL AND next_attempt_at <= ? AND attempts < 8 AND created_at > ?';
type Followup = Row & {kind:'confirmation'|'contact'};
const delivery = (env: Env) => trialDeliveryConfig({
  RESEND_API_KEY:env.RESEND_API_KEY, TRIAL_FROM_EMAIL:env.TRIAL_FROM_EMAIL,
  TRIAL_NOTIFY_EMAILS:env.TRIAL_NOTIFY_EMAILS, TRIAL_PRIMARY_NOTIFY_EMAIL:env.TRIAL_PRIMARY_NOTIFY_EMAIL,
});
const leadInput = (row: Row) => trialInput.parse({
  name:row.name, email:row.email, phone:row.phone, interests:JSON.parse(row.interests),
  preferredTime:row.preferred_time === null ? undefined : JSON.parse(row.preferred_time),
});

async function rateBucket(secret: string, ip: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(ip)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function rateLimit(db: TrialDatabase, bucket: string, now: number) {
  const rate = await db.prepare(`INSERT INTO trial_rate_limits(bucket,expires_at,hits) VALUES (?, ?, 1)
    ON CONFLICT(bucket) DO UPDATE SET hits = CASE WHEN expires_at <= ? THEN 1 ELSE min(hits + 1, 7) END,
    expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END RETURNING hits`)
    .bind(bucket, now + 600, now, now).first<{hits:number}>();
  if (!rate || rate.hits > 6) throw new ServiceError(429,'TRY_LATER','Please try again in a few minutes.');
}

function matches(row: Row, input: TrialInput, preference: string | null) {
  return row.name === input.name && row.email === input.email && row.phone === input.phone
    && row.interests === JSON.stringify(input.interests) && row.preferred_time === preference;
}

export function createTrialWorker({ send = pacedResendFetch(fetch.bind(globalThis)), now = currentTime } = {}) {
  const syncContact = createTrialContactSync(send);
  async function notify(env: Env, settings: DeliveryConfig, row: Row) {
    try {
      const time = now();
      // Claim atomically so a visitor retry and the scheduled job do not send twice.
      const claim = await env.LEADS_DB.prepare(`UPDATE trial_leads SET
        first_attempt_at = coalesce(first_attempt_at, ?), attempts = attempts + 1,
        next_attempt_at = ? + min(3600, 60 << attempts)
        WHERE submission_key = ? AND ${due} RETURNING event_id`)
        .bind(time, time, row.submission_key, time, time - retryWindow).first();
      if (!claim) return;
      const input = leadInput(row);
      const notificationId = await sendTrialNotification(settings, row.event_id, input, send);
      const marked = await env.LEADS_DB.prepare('UPDATE trial_leads SET notification_id = ?, notified_at = ? WHERE submission_key = ?')
        .bind(notificationId, now(), row.submission_key).run();
      if (!marked.success) throw new Error('Could not mark the notification');
    } catch (error) {
      // No lead data, credentials, or provider response bodies in logs. D1 retains the pending row.
      const reason = error instanceof ServiceError && error.code === 'EMAIL_REJECTED'
        ? `email provider HTTP ${error.status}`
        : error instanceof TypeError ? 'request error' : 'notification error';
      console.warn(`Trial notification pending retry (${reason}).`);
    }
  }

  async function followup(env: Env, settings: DeliveryConfig, row: Followup) {
    const enabled = row.kind === 'confirmation' ? env.TRIAL_CONFIRMATION_ENABLED : env.TRIAL_CONTACTS_ENABLED;
    if (enabled !== 'true') return;
    const contactsKey = env.RESEND_CONTACTS_API_KEY?.trim();
    if (row.kind === 'contact' && !contactsKey) {
      console.warn('Trial contact sync requires RESEND_CONTACTS_API_KEY. The saved task remains pending.');
      return;
    }
    try {
      const time = now();
      const claim = await env.LEADS_DB.prepare(`UPDATE trial_followups SET
        first_attempt_at = coalesce(first_attempt_at, ?), attempts = attempts + 1,
        next_attempt_at = ? + max(180, min(3600, 60 << attempts))
        WHERE submission_key = ? AND kind = ? AND ${followupDue} RETURNING attempts`)
        .bind(time, time, row.submission_key, row.kind, time, time - retryWindow).first<{attempts:number}>();
      if (!claim) return;
      const input = leadInput(row);
      const providerId = row.kind === 'confirmation'
        ? await sendTrialConfirmation(settings, row.event_id, input, send)
        : await syncContact(contactsKey!, input);
      const marked = await env.LEADS_DB.prepare(`UPDATE trial_followups SET provider_id = ?, completed_at = ?
        WHERE submission_key = ? AND kind = ? AND attempts = ? AND completed_at IS NULL`)
        .bind(providerId, now(), row.submission_key, row.kind, claim.attempts).run();
      if (!marked.success) throw new Error('Could not mark the follow-up');
    } catch (error) {
      const reason = error instanceof ServiceError ? `provider HTTP ${error.status}` : 'delivery error';
      console.warn(`Trial ${row.kind} pending retry (${reason}).`);
    }
  }

  async function processLead(env: Env, settings: DeliveryConfig, row: Row) {
    await notify(env, settings, row);
    const tasks = await env.LEADS_DB.prepare(`SELECT kind FROM trial_followups
      WHERE submission_key = ? AND ${followupDue} ORDER BY kind ASC`)
      .bind(row.submission_key, now(), now() - retryWindow).all<{kind:Followup['kind']}>();
    if (!tasks.success) throw new Error('Could not load trial follow-ups');
    for (const task of tasks.results) await followup(env, settings, {...row,kind:task.kind});
  }

  return {
    fetch(request: Request, env: Env, ctx: Context) {
      return handle(async () => {
        if (new URL(request.url).pathname !== '/trial' || request.method !== 'POST') return json({ok:false},404);
        const secret = env.TRIAL_WORKER_SECRET;
        if (!secret || !/^[A-Za-z0-9_-]{32,128}$/.test(secret) || request.headers.get('authorization') !== `Bearer ${secret}`) {
          return json({ok:false},403);
        }
        const settings = delivery(env);
        if (!settings || !env.LEADS_DB) return json({ok:false},503);
        const key = idempotencyKey(request);
        const input = await readInput(request, trialInput);
        const db = env.LEADS_DB;
        const preference = input.preferredTime ? JSON.stringify(input.preferredTime) : null;
        const find = () => db.prepare(`SELECT ${leadColumns} FROM trial_leads WHERE submission_key = ?`).bind(key).first<Row>();
        let row = await find();
        if (!row) {
          const ip = request.headers.get('x-trial-client-ip');
          // Missing gateway IPs share a conservative bucket instead of bypassing the limit.
          await rateLimit(db, await rateBucket(secret, ip || 'unknown'), now());
          const saved = await db.prepare(`INSERT INTO trial_leads(${leadColumns},created_at)
            VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(submission_key) DO NOTHING`)
            .bind(key, `trial-${crypto.randomUUID()}`, input.name, input.email, input.phone, JSON.stringify(input.interests), preference, now()).run();
          if (!saved.success) throw new Error('Could not save trial');
          row = await find();
        }
        if (!row) throw new Error('Saved trial could not be read');
        if (!matches(row,input,preference)) throw new ServiceError(409,'KEY_CONFLICT','Start a new request and try again.');
        ctx.waitUntil(processLead(env, settings, row));
        return json({ok:true,status:'accepted',eventId:row.event_id},201);
      });
    },
    async scheduled(_event: unknown, env: Env) {
      const settings = delivery(env);
      if (!settings || !env.LEADS_DB) return;
      const time = now();
      await env.LEADS_DB.prepare('DELETE FROM trial_rate_limits WHERE expires_at <= ?').bind(time).run();
      const rows = await env.LEADS_DB.prepare(`SELECT ${leadColumns} FROM trial_leads
        WHERE ${due} ORDER BY next_attempt_at LIMIT 10`).bind(time, time - retryWindow).all<Row>();
      if (!rows.success) throw new Error('Could not load pending notifications');
      for (const row of rows.results) await notify(env, settings, row);
      const tasks = await env.LEADS_DB.prepare(`SELECT ${leadColumns.split(',').map(column => `l.${column}`).join(',')},f.kind
        FROM trial_followups f JOIN trial_leads l ON l.submission_key = f.submission_key
        WHERE f.completed_at IS NULL AND f.next_attempt_at <= ? AND f.attempts < 8 AND f.created_at > ?
          AND ((f.kind = 'confirmation' AND ? = 'true') OR (f.kind = 'contact' AND ? = 'true'))
        ORDER BY f.next_attempt_at LIMIT 10`)
        .bind(time, time - retryWindow, env.TRIAL_CONFIRMATION_ENABLED ?? '', env.TRIAL_CONTACTS_ENABLED ?? '').all<Followup>();
      if (!tasks.success) throw new Error('Could not load pending trial follow-ups');
      for (const task of tasks.results) await followup(env, settings, task);
    },
  };
}

export default createTrialWorker();
