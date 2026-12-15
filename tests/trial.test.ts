import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { createTrialGateway, trialGatewayConfig } from '../lib/trial/gateway';
import { isTrialReceipt } from '../lib/trial/contract';
import { trialConfirmation, trialDeliveryConfig } from '../lib/trial/delivery';
import { trialContactProperties } from '../lib/trial/contacts';
import type { TrialInput } from '../lib/trial/input';
import { createTrialWorker, type TrialDatabase, type TrialStatement } from '../workers/trial';

const providerId = '12345678-1234-4123-8123-123456789abc';
const secret = 'unit-fixture-secret-only-123456789abcdef';
const from = 'trial@example.com', recipients = ['first@example.com', 'second@example.com'];
const settings = { url:'https://worker.example/trial', secret };
const lead: TrialInput = { name: 'Test Visitor', email: 'visitor@example.com', phone: '+1 (555) 123-4567', interests: ['Brazilian Jiu-Jitsu', 'Kids Classes'], website: '' };
const request = (body: unknown = lead, origin = 'https://unit.example', key = 'test-submission-key-123') =>
  new Request('https://unit.example/api/trial', { method: 'POST', headers: {
    origin, 'Content-Type': 'application/json', 'Idempotency-Key': key,
  }, body: JSON.stringify(body) });

function setup(send: typeof fetch) {
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../workers/trial/migrations/0001_trial_leads.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../workers/trial/migrations/0002_preferred_time.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../workers/trial/migrations/0003_trial_followups.sql', import.meta.url), 'utf8'));
  const database: TrialDatabase = {
    prepare(query) {
      const statement = sql.prepare(query);
      let values: SQLInputValue[] = [];
      const adapter: TrialStatement = {
        bind(...params) { values = params; return adapter; },
        async first<T>() { return (statement.get(...values) ?? null) as T | null; },
        async all<T>() { return { results:statement.all(...values) as T[], success:true }; },
        async run() { statement.run(...values); return { success:true }; },
      };
      return adapter;
    },
  };
  let now = 1_800_000_000;
  const worker = createTrialWorker({send,now:()=>now});
  const env = { LEADS_DB:database, TRIAL_WORKER_SECRET:secret, RESEND_API_KEY:'fixture', TRIAL_FROM_EMAIL:from, TRIAL_NOTIFY_EMAILS:recipients.join(','),
    TRIAL_PRIMARY_NOTIFY_EMAIL:'', TRIAL_CONFIRMATION_ENABLED:'false', TRIAL_CONTACTS_ENABLED:'false', RESEND_CONTACTS_API_KEY:'' };
  const jobs: Promise<unknown>[] = [];
  const ctx = { waitUntil: (task:Promise<unknown>) => { jobs.push(task); } };
  const service = { fetch: (request: Request) => worker.fetch(request, env, ctx) };
  const gateway = createTrialGateway({
    config: () => trialGatewayConfig({ TRIAL_LEADS_ENABLED:'true', TRIAL_WORKER_SECRET:secret }, service),
    clientIp: () => '192.0.2.12',
    send: async () => assert.fail('The Cloudflare gateway must use its private Worker binding'),
  });
  return { sql, gateway, worker, env, ctx, drain:()=>Promise.all(jobs.splice(0)), advance:(seconds:number)=>{now += seconds;} };
}

test('trial delivery requires configuration and permits one owner recipient', async () => {
  assert.equal(trialGatewayConfig({}), null);
  const env = { TRIAL_LEADS_ENABLED:'true', TRIAL_WORKER_URL:settings.url, TRIAL_WORKER_SECRET:secret };
  assert.deepEqual(trialGatewayConfig(env),settings);
  assert.equal(trialGatewayConfig({...env,TRIAL_WORKER_URL:'http://worker.example/trial'}),null);
  const service = { fetch: async () => new Response() };
  assert.equal(trialGatewayConfig({...env,TRIAL_LEADS_ENABLED:'false'},service),null);
  assert.equal(trialGatewayConfig({...env,TRIAL_WORKER_SECRET:'invalid'},service),null);
  assert.equal(trialGatewayConfig(env,service)?.service,service);
  assert.equal(trialDeliveryConfig({RESEND_API_KEY:'fixture',TRIAL_FROM_EMAIL:from,TRIAL_NOTIFY_EMAILS:''}),null);
  assert.equal(trialDeliveryConfig({RESEND_API_KEY:'fixture',TRIAL_FROM_EMAIL:from,TRIAL_NOTIFY_EMAILS:'invalid'}),null);
  assert.deepEqual(trialDeliveryConfig({RESEND_API_KEY:'fixture',TRIAL_FROM_EMAIL:from,TRIAL_NOTIFY_EMAILS:recipients[0]})?.recipients,[recipients[0]]);
  assert.deepEqual(trialDeliveryConfig({RESEND_API_KEY:'fixture',TRIAL_FROM_EMAIL:from,TRIAL_PRIMARY_NOTIFY_EMAIL:'hello@carioxgym.com',TRIAL_NOTIFY_EMAILS:''})?.recipients,['hello@carioxgym.com']);
  assert.equal(trialDeliveryConfig({RESEND_API_KEY:'fixture',TRIAL_FROM_EMAIL:from,TRIAL_NOTIFY_EMAILS:'owner@example.com,OWNER@example.com'}),null);
  const gateway = createTrialGateway({config:()=>null,send:async()=>assert.fail('Unconfigured gateway called a provider')});
  const response = await gateway(request());
  assert.equal(response.status,503);
  assert.equal(isTrialReceipt(await response.json()),false);
});

test('removing a recipient still saves a trial and sends only to the remaining owner', async () => {
  let sent = 0;
  const app = setup(async (_url, init) => {
    const email = JSON.parse(String(init?.body));
    assert.deepEqual(email.to, [recipients[0]]);
    assert.equal(email.from, from);
    sent++;
    return Response.json({ id: providerId });
  });
  app.env.TRIAL_NOTIFY_EMAILS = recipients[0];
  try {
    assert.equal((await app.gateway(request())).status, 201);
    await app.drain();
    assert.equal(sent, 1);
    assert.equal(app.sql.prepare('SELECT notification_id FROM trial_leads').get()?.notification_id, providerId);
  } finally { app.sql.close(); }
});

test('real SQLite migration persists one row; concurrent repeats send one notification to both owners', async () => {
  let calls = 0;
  const preferredTime = { date: '2027-02-12', className: 'Jiu-Jitsu · No-Gi', time: '7:00 PM' };
  const submission = { ...lead, preferredTime };
  const app = setup(async (url,init) => {
    calls++;
    assert.equal(url,'https://api.resend.com/emails');
    assert.match(new Headers(init?.headers).get('idempotency-key')!,/^cariox-trial\/trial-/);
    const message=JSON.parse(String(init?.body));
    assert.deepEqual(message.to,recipients);
    assert.equal(message.reply_to,lead.email);
    for(const value of [lead.name,lead.email,lead.phone,...lead.interests]) assert.ok(message.text.includes(value));
    for(const value of Object.values(preferredTime)) assert.ok(message.text.includes(value));
    return Response.json({id:providerId});
  });
  try {
    const results=await Promise.all([app.gateway(request(submission)),app.gateway(request(submission))]);
    assert.deepEqual(results.map(result=>result.status),[201,201]);
    const [a,b]=await Promise.all(results.map(result=>result.json()));
    assert.ok(isTrialReceipt(a)); assert.deepEqual(a,b);
    assert.ok(!JSON.stringify(a).includes(lead.email));
    await app.drain();
    const rows=app.sql.prepare('SELECT * FROM trial_leads').all();
    assert.equal(rows.length,1);
    assert.equal(rows[0].email,lead.email);
    assert.equal(rows[0].preferred_time,JSON.stringify(preferredTime));
    assert.equal(rows[0].notification_id,providerId);
    assert.equal(calls,1);
    assert.equal((await app.gateway(request({...submission,preferredTime:{...preferredTime,time:'5:30 AM'}}))).status,409);
  } finally { app.sql.close(); }
});

test('failed mail remains in D1 and a scheduled retry sends it with the same provider key', async () => {
  const keys:string[]=[];
  const app=setup(async (_url,init)=>{
    keys.push(new Headers(init?.headers).get('idempotency-key')!);
    return keys.length===1 ? Response.json({}, {status:429}) : Response.json({id:providerId});
  });
  try {
    assert.equal((await app.gateway(request())).status,201);
    await app.drain();
    const lookup=()=>app.sql.prepare('SELECT notification_id,attempts FROM trial_leads').get();
    assert.equal(lookup()?.notification_id,null);
    assert.equal(lookup()?.attempts,1);
    app.advance(600);
    await app.worker.scheduled(null,app.env);
    assert.equal(lookup()?.notification_id,providerId);
    assert.deepEqual(keys,[keys[0],keys[0]]);
  } finally { app.sql.close(); }
});

test('storage failure never returns a conversion receipt or emails a lead', async () => {
  const app=setup(async()=>assert.fail('Storage failure sent email'));
  try {
    app.sql.exec('DROP TABLE trial_leads');
    const result=await app.gateway(request());
    assert.equal(result.status,502);
    assert.equal(isTrialReceipt(await result.json()),false);
  } finally { app.sql.close(); }
});

test('gateway rejects invalid, spam, cross-origin, and recipient-injection requests; worker requires secret', async () => {
  const app=setup(async()=>assert.fail('Invalid request sent mail'));
  try {
    for(const invalid of [
      {...lead,email:'invalid'}, {...lead,phone:'123'}, {...lead,interests:[]},
      {...lead,interests:['Unknown']}, {...lead,interests:['Kids Classes','Kids Classes']},
      {...lead,website:'https://spam.example'}, {...lead,to:['attacker@example.com']},
    ]) assert.equal((await app.gateway(request(invalid))).status,400);
    assert.equal((await app.gateway(request(lead,'https://other.example'))).status,403);
    assert.equal((await app.gateway(request(lead,'https://unit.example',''))).status,400);
    assert.equal((await app.gateway(request({...lead,name:'x'.repeat(9000)}))).status,413);
    assert.equal((await app.worker.fetch(new Request(settings.url,{method:'POST'}),app.env,app.ctx)).status,403);
    assert.equal(app.sql.prepare('SELECT count(*) AS count FROM trial_leads').get()?.count,0);
  } finally { app.sql.close(); }
});

test('D1-backed throttle limits new leads across requests but permits an idempotent retry', async () => {
  const app=setup(async()=>Response.json({id:providerId}));
  try {
    for(let i=0;i<6;i++) assert.equal((await app.gateway(request(lead,'https://unit.example',`unique-key-fixture-${i}`))).status,201);
    assert.equal((await app.gateway(request())).status,429);
    assert.equal((await app.gateway(request(lead,'https://unit.example','unique-key-fixture-0'))).status,201);
    app.advance(600);
    assert.equal((await app.gateway(request())).status,201);
    await app.drain();
    assert.equal(app.sql.prepare('SELECT count(*) AS count FROM trial_leads').get()?.count,7);
  } finally { app.sql.close(); }
});

test('business notification, approved visitor confirmation, and full contact save each run once for concurrent submissions', async () => {
  const messages: Record<string, any>[] = [];
  const properties: string[] = [];
  const contacts: Record<string, any>[] = [];
  const preferredTime = {date:'2027-02-12',className:'Jiu-Jitsu · No-Gi',time:'7:00 PM'};
  const app = setup(async (url, init) => {
    const path = new URL(String(url)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === '/emails') {
      messages.push({...body,key:new Headers(init?.headers).get('Idempotency-Key')});
      return Response.json({id:providerId});
    }
    assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer contacts-fixture');
    if (path === '/contact-properties' && init?.method === 'GET') return Response.json({data:[],has_more:false});
    if (path === '/contact-properties') {properties.push(body.key); return Response.json({id:providerId});}
    if (path.startsWith('/contacts/') && init?.method === 'GET') return Response.json({message:'Not found'},{status:404});
    assert.equal(path,'/contacts');
    contacts.push(body);
    return Response.json({id:providerId});
  });
  Object.assign(app.env,{TRIAL_FROM_EMAIL:'hello@carioxgym.com',TRIAL_PRIMARY_NOTIFY_EMAIL:'hello@carioxgym.com',
    TRIAL_NOTIFY_EMAILS:'evan@griffinsquare.com,HELLO@carioxgym.com',TRIAL_CONFIRMATION_ENABLED:'true',
    TRIAL_CONTACTS_ENABLED:'true',RESEND_CONTACTS_API_KEY:'contacts-fixture'});
  try {
    const responses = await Promise.all([app.gateway(request({...lead,preferredTime})),app.gateway(request({...lead,preferredTime}))]);
    assert.deepEqual(responses.map(response=>response.status),[201,201]);
    await app.drain();
    assert.equal(messages.length,2);
    assert.deepEqual(messages[0].to,['hello@carioxgym.com','evan@griffinsquare.com']);
    assert.equal(messages[0].from,'hello@carioxgym.com');
    assert.deepEqual(messages[1].to,[lead.email]);
    assert.equal(messages[1].from,'CARIOX <hello@carioxgym.com>');
    assert.equal(messages[1].reply_to,'hello@carioxgym.com');
    assert.equal(messages[1].subject,'We received your CARIOX free trial request');
    assert.ok(messages[1].text.startsWith('Hi Test,'));
    assert.ok(messages[1].text.includes('someone from our team will contact you to coordinate your first class'));
    assert.ok(messages[1].text.includes('hello@carioxgym.com\n(801) 602-4485'));
    assert.notEqual(messages[0].key,messages[1].key);
    assert.deepEqual(properties,[...trialContactProperties]);
    assert.equal(contacts.length,1);
    assert.equal(contacts[0].email,lead.email);
    assert.equal(contacts[0].first_name,'Test');
    assert.equal(contacts[0].last_name,'Visitor');
    assert.equal(contacts[0].properties.cariox_phone,lead.phone);
    assert.equal(contacts[0].properties.cariox_interests,lead.interests.join(', '));
    assert.equal(contacts[0].properties.cariox_preferred_date,preferredTime.date);
    assert.equal(contacts[0].unsubscribed,true);
    assert.equal(app.sql.prepare('SELECT count(*) AS count FROM trial_followups WHERE completed_at IS NOT NULL').get()?.count,2);
    app.advance(600); await app.worker.scheduled(null,app.env);
    assert.equal(messages.length,2); assert.equal(contacts.length,1);
  } finally {app.sql.close();}
});

test('confirmation failures retry independently without repeating owner mail or contact saves', async () => {
  const confirmationKeys:string[]=[];
  let ownerMessages=0, contactUpdates=0;
  const app = setup(async (url, init) => {
    const path = new URL(String(url)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === '/emails') {
      if (body.subject === 'New CARIOX free trial request') {ownerMessages++; return Response.json({id:providerId});}
      confirmationKeys.push(new Headers(init?.headers).get('Idempotency-Key')!);
      return confirmationKeys.length === 1 ? Response.json({},{status:429}) : Response.json({id:providerId});
    }
    if (path === '/contact-properties') return Response.json({data:trialContactProperties.map(key=>({key,type:'string'})),has_more:false});
    if (init?.method === 'GET') return Response.json({id:providerId,unsubscribed:true});
    assert.equal(init?.method,'PATCH');
    assert.ok(!('unsubscribed' in body));
    assert.ok(!('topics' in body));
    contactUpdates++; return Response.json({id:providerId});
  });
  Object.assign(app.env,{TRIAL_CONFIRMATION_ENABLED:'true',TRIAL_CONTACTS_ENABLED:'true',RESEND_CONTACTS_API_KEY:'contacts-fixture'});
  try {
    assert.equal((await app.gateway(request())).status,201); await app.drain();
    assert.equal(app.sql.prepare("SELECT completed_at FROM trial_followups WHERE kind = 'confirmation'").get()?.completed_at,null);
    assert.equal(contactUpdates,1); assert.equal(ownerMessages,1);
    app.advance(600); await app.worker.scheduled(null,app.env);
    assert.equal(contactUpdates,1); assert.equal(ownerMessages,1);
    assert.equal(confirmationKeys.length,2); assert.equal(confirmationKeys[0],confirmationKeys[1]);
    assert.equal(app.sql.prepare('SELECT count(*) AS count FROM trial_followups WHERE completed_at IS NOT NULL').get()?.count,2);
  } finally {app.sql.close();}
});

test('owner-mail and contact provider outages preserve tasks while confirmation succeeds only once', async () => {
  let ownerAttempts=0, confirmations=0, propertyAttempts=0;
  const app = setup(async (url, init) => {
    const path = new URL(String(url)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === '/emails') {
      if (body.subject === 'New CARIOX free trial request') {
        ownerAttempts++;
        return ownerAttempts === 1 ? Response.json({},{status:503}) : Response.json({id:providerId});
      }
      confirmations++; return Response.json({id:providerId});
    }
    if (path === '/contact-properties') {
      propertyAttempts++;
      return propertyAttempts === 1 ? Response.json({},{status:403}) : Response.json({data:trialContactProperties.map(key=>({key,type:'string'})),has_more:false});
    }
    if (init?.method === 'GET') return Response.json({id:providerId});
    return Response.json({id:providerId});
  });
  Object.assign(app.env,{TRIAL_CONFIRMATION_ENABLED:'true',TRIAL_CONTACTS_ENABLED:'true',RESEND_CONTACTS_API_KEY:'contacts-fixture'});
  try {
    assert.equal((await app.gateway(request())).status,201); await app.drain();
    assert.equal(confirmations,1);
    assert.equal(app.sql.prepare("SELECT completed_at FROM trial_followups WHERE kind = 'contact'").get()?.completed_at,null);
    app.advance(600); await app.worker.scheduled(null,app.env);
    assert.equal(confirmations,1); assert.equal(ownerAttempts,2); assert.equal(propertyAttempts,2);
    assert.equal(app.sql.prepare('SELECT count(*) AS count FROM trial_followups WHERE completed_at IS NOT NULL').get()?.count,2);
  } finally {app.sql.close();}
});

test('confirmation HTML escapes visitor names and never claims a confirmed class reservation', () => {
  const message = trialConfirmation({...lead,name:'<img/onerror=alert(1)> Visitor'});
  assert.ok(message.html.includes('&lt;img/onerror=alert(1)&gt;'));
  assert.ok(!message.html.includes('<img/onerror'));
  assert.ok(message.text.includes('we’ll confirm availability when we reach out.'));
  assert.ok(!message.text.includes('reservation is confirmed'));
  assert.ok(message.html.includes('href="mailto:hello@carioxgym.com"'));
  assert.ok(message.html.includes('href="tel:+18016024485"'));
});

test('migration leaves existing visitors untouched and atomically queues follow-ups for new leads', () => {
  const sql = new DatabaseSync(':memory:');
  try {
    for (const file of ['0001_trial_leads.sql','0002_preferred_time.sql']) sql.exec(readFileSync(new URL(`../workers/trial/migrations/${file}`,import.meta.url),'utf8'));
    const insert = () => sql.prepare('INSERT INTO trial_leads(submission_key,event_id,name,email,phone,interests,created_at) VALUES (?,?,?,?,?,?,?)');
    insert().run('old-key','old-event',lead.name,lead.email,lead.phone,JSON.stringify(lead.interests),1_800_000_000);
    sql.exec(readFileSync(new URL('../workers/trial/migrations/0003_trial_followups.sql',import.meta.url),'utf8'));
    assert.equal(sql.prepare('SELECT count(*) AS count FROM trial_followups').get()?.count,0);
    insert().run('new-key','new-event',lead.name,lead.email,lead.phone,JSON.stringify(lead.interests),1_800_000_000);
    assert.equal(sql.prepare('SELECT count(*) AS count FROM trial_followups WHERE submission_key = ?').get('new-key')?.count,2);
  } finally {sql.close();}
});
