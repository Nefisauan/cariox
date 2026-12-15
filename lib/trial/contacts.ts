import { ServiceError } from '../services/http';
import type { TrialInput } from './input';
import { resendIdentifier } from './delivery';

export const trialContactProperties = [
  'cariox_full_name', 'cariox_phone', 'cariox_interests',
  'cariox_preferred_class', 'cariox_preferred_date', 'cariox_preferred_time',
] as const;

// Pace requests within an isolate; account-wide 429s remain queued for scheduled retries.
export function pacedResendFetch(send: typeof fetch): typeof fetch {
  let nextSlot = 0;
  return async (url, init) => {
    const slot = Math.max(Date.now(), nextSlot);
    nextSlot = slot + 600;
    const delay = slot - Date.now();
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    return send(url, init);
  };
}

export function createTrialContactSync(send: typeof fetch) {
  let preparedKey: string | undefined;
  let preparing: Promise<void> | undefined;
  const call = (apiKey: string, path: string, method = 'GET', body?: unknown) => send(`https://api.resend.com${path}`, {
    method, redirect:'manual', signal:AbortSignal.timeout(8000),
    headers:{Authorization:`Bearer ${apiKey}`, 'Content-Type':'application/json'},
    ...(body === undefined ? {} : {body:JSON.stringify(body)}),
  });
  async function prepareProperties(apiKey: string) {
    const response = await call(apiKey, '/contact-properties');
    if (!response.ok) throw new ServiceError(response.status, 'EMAIL_REJECTED', 'Contact properties unavailable');
    const list = await response.json() as {data?: {key:string;type:string}[];has_more?:boolean};
    if (!Array.isArray(list.data) || list.has_more) throw new Error('Could not verify contact properties');
    for (const key of trialContactProperties) {
      const property = list.data.find(property => property.key === key);
      if (property && property.type !== 'string') throw new Error('Contact property has an incompatible type');
      if (property) continue;
      const created = await call(apiKey, '/contact-properties', 'POST', {key,type:'string'});
      // Another isolate may have created it first. Re-list on the next retry rather than assuming a 409 succeeded.
      await resendIdentifier(created);
    }
  }
  return async (apiKey: string, input: TrialInput) => {
    if (preparedKey !== apiKey) {
      if (!preparing) preparing = prepareProperties(apiKey).then(() => {preparedKey = apiKey;}).finally(() => {preparing = undefined;});
      await preparing;
      if (preparedKey !== apiKey) throw new Error('Contact setup changed');
    }
    const [first_name, ...last] = input.name.trim().split(/\s+/u);
    const details = {
      first_name, last_name:last.join(' '), properties:{
        cariox_full_name:input.name, cariox_phone:input.phone, cariox_interests:input.interests.join(', '),
        cariox_preferred_class:input.preferredTime?.className ?? '',
        cariox_preferred_date:input.preferredTime?.date ?? '', cariox_preferred_time:input.preferredTime?.time ?? '',
      },
    };
    const email = input.email.toLowerCase();
    const path = `/contacts/${encodeURIComponent(email)}`;
    const existing = await call(apiKey, path);
    if (existing.ok) {
      // Leave existing subscription/opt-out settings untouched.
      return resendIdentifier(await call(apiKey, path, 'PATCH', details));
    }
    if (existing.status !== 404) throw new ServiceError(existing.status, 'EMAIL_REJECTED', 'Contact lookup unavailable');
    const created = await call(apiKey, '/contacts', 'POST', {email,...details,unsubscribed:true});
    if (created.status === 409) return resendIdentifier(await call(apiKey, path, 'PATCH', details));
    // Saving a trial lead does not subscribe them to marketing broadcasts.
    return resendIdentifier(created);
  };
}
