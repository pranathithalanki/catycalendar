import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {encrypt} from '../api/_google-calendar.mjs';
import {sendGmail} from '../api/_gmail.mjs';

test('Gmail sender uses encrypted shared Google token and sends plain text through Gmail API', async t => {
  const env = ['SUPABASE_URL', 'CATY_SUPABASE_SECRET', 'CATY_GOOGLE_TOKEN_ENCRYPTION_KEY', 'CATY_GOOGLE_CLIENT_ID', 'CATY_GOOGLE_CLIENT_SECRET'];
  const previous = Object.fromEntries(env.map(key => [key, process.env[key]]));
  Object.assign(process.env, {SUPABASE_URL: 'https://fixture.supabase.co', CATY_SUPABASE_SECRET: 'secret',
    CATY_GOOGLE_TOKEN_ENCRYPTION_KEY: 'ab'.repeat(32), CATY_GOOGLE_CLIENT_ID: 'client', CATY_GOOGLE_CLIENT_SECRET: 'secret'});
  t.after(() => env.forEach(key => previous[key] === undefined ? delete process.env[key] : process.env[key] = previous[key]));
  let sent;
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    const url = new URL(address);
    if (url.pathname.endsWith('/calendar_members')) return Response.json([{user_id: 'owner'}]);
    if (url.pathname.endsWith('/google_calendar_connections')) return Response.json([{access_token: encrypt('access'), refresh_token: encrypt('refresh'), expires_at: '2099-01-01T00:00:00Z'}]);
    if (url.hostname === 'gmail.googleapis.com') {
      assert.equal(options.headers.Authorization, 'Bearer access');
      sent = JSON.parse(options.body);
      return Response.json({id: 'gmail-message'});
    }
    throw new Error('Unexpected request ' + url.href);
  });
  assert.equal((await sendGmail({to: ['owner@example.test'], subject: 'Weekly café', text: 'Hello from CatyCalendar.'})).id, 'gmail-message');
  const raw = Buffer.from(sent.raw, 'base64url').toString('utf8');
  assert.match(raw, /To: owner@example\.test/);
  assert.match(raw, /Subject: =\?UTF-8\?B\?/);
  assert.equal(Buffer.from(raw.split('\r\n\r\n')[1], 'base64').toString('utf8'), 'Hello from CatyCalendar.');
});

test('OAuth requests Calendar read-only and Gmail send scopes on the existing connection', async () => {
  const source = await readFile(new URL('../api/google-oauth-start.mjs', import.meta.url), 'utf8');
  assert.match(source, /calendar\.events\.readonly/);
  assert.match(source, /gmail\.send/);
});

test('successful task and availability writes ask the secured backend to evaluate alerts', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let payload;
  globalThis.fetch = async (_url, options) => { payload = JSON.parse(options.body); return new Response(null, {status: 200}); };
  const {notifyDeadlineChange} = await import('../email-notify.mjs');
  await notifyDeadlineChange({auth: {getSession: async () => ({data: {session: {access_token: 'owner-session'}}, error: null})}});
  assert.deepEqual(payload, {action: 'event'});
});

test('email queue retains unique deduplication, locked claims, bounded retries, and active-table-only triggers', async () => {
  const migration = await readFile(new URL('../supabase/migrations/202612040003_email_notifications.sql', import.meta.url), 'utf8');
  const forward = await readFile(new URL('../supabase/migrations/202612060001_email_evaluation_outbox.sql', import.meta.url), 'utf8');
  assert.match(migration, /unique \(scope, deduplication_key\)/);
  assert.match(migration, /for update skip locked/i);
  assert.match(migration, /retry_at = now\(\) \+ interval '5 minutes'/);
  assert.match(migration, /interval '23 hours'/);
  assert.match(forward, /jsonb_typeof\(risks\) is distinct from 'object'/i);
  const triggerTables = [...forward.matchAll(/create trigger \w+\s+after insert or update or delete on public\.(\w+)/gi)]
    .map(([, table]) => table);
  assert.deepEqual(triggerTables.sort(), ['availability_days', 'tasks']);
  assert.match(forward, /calendar_email_snapshot\(\)/);
  assert.doesNotMatch(forward, /calendar_email_legacy_snapshot|calendar_availability|calendar_tasks|queue_legacy_/i);
  assert.match(forward, /for update skip locked/i);
});

test('outbox migration makes the existing snapshot volatile before trigger creation and provides runtime SQL assertions', async () => {
  const source = await readFile(new URL('../supabase/migrations/202612040003_email_notifications.sql', import.meta.url), 'utf8');
  const migration = await readFile(new URL('../supabase/migrations/202612060001_email_evaluation_outbox.sql', import.meta.url), 'utf8');
  const verification = await readFile(new URL('../supabase/verify_email_outbox_snapshot.sql', import.meta.url), 'utf8');
  assert.match(source, /create function public\.calendar_email_snapshot\(\)\s+returns jsonb language sql stable security definer set search_path = ''/i);
  const volatilityChange = migration.indexOf('alter function public.calendar_email_snapshot() volatile;');
  const firstTrigger = migration.indexOf('create trigger queue_availability_email_evaluation');
  assert.notEqual(volatilityChange, -1);
  assert.notEqual(firstTrigger, -1);
  assert.ok(volatilityChange < firstTrigger, 'snapshot volatility must change before triggers are created');
  assert.match(verification, /insert into public\.tasks[\s\S]*assignment_status[\s\S]*'accepted'/i);
  assert.match(verification, /task trigger snapshot did not contain the newly accepted task/i);
  assert.match(verification, /select a\.date, a\.available_minutes, a\.status[\s\S]*limit 1\s+for update/i);
  assert.match(verification, /no availability_days row exists; no test writes were performed/i);
  assert.match(verification, /update public\.availability_days\s+set available_minutes = next_minutes, status = next_status/i);
  assert.match(verification, /returning available_minutes, status into updated_minutes, updated_status/i);
  assert.match(verification, /day ->> 'day' = test_day::text[\s\S]*day ->> 'minutes'\)::integer = updated_minutes[\s\S]*day ->> 'status' = updated_status/i);
  assert.match(verification, /availability UPDATE trigger snapshot did not contain the updated values/i);
  assert.match(verification, /rollback;/i);
  assert.doesNotMatch(verification, /^\s*commit\s*;/im);
});

test('outbox events are acknowledged independently when another event in the batch fails', async t => {
  const fixture = {SUPABASE_URL: 'https://fixture.supabase.co', CATY_SUPABASE_SECRET: 'server-secret',
    CATY_EMAIL_TO: 'owner@example.test', CATY_SITE_URL: 'https://calendar.example.test/',
    CATY_EMAIL_AUTOMATION: 'on', CATY_EMAIL_CRON_SECRET: 'cron-secret-with-at-least-32-characters'};
  const previous = Object.fromEntries(Object.keys(fixture).map(key => [key, process.env[key]]));
  Object.assign(process.env, fixture);
  t.after(() => Object.entries(previous).forEach(([key, value]) => value === undefined ? delete process.env[key] : process.env[key] = value));
  const snapshot = observed_at => ({observed_at, availability: [], accepted: [
    {id: 'task', deadline: '2026-12-07', remaining_minutes: 60, task_text: 'Prepare'}
  ]});
  let claimed = false;
  const acknowledgements = [];
  const evaluations = [];
  t.mock.method(globalThis, 'fetch', async (address, options = {}) => {
    const url = new URL(address);
    if (url.pathname.endsWith('/claim_calendar_email_evaluation_events')) {
      if (claimed) return Response.json([]);
      claimed = true;
      return Response.json([
        {event_id: 'event-fails', snapshot: snapshot('2026-12-07T03:30:00Z')},
        {event_id: 'event-succeeds', snapshot: snapshot('2026-12-07T03:31:00Z')}
      ]);
    }
    if (url.pathname.endsWith('/queue_calendar_email')) {
      const body = JSON.parse(options.body);
      if (body.risks) {
        evaluations.push(body.observed);
        if (body.observed === '2026-12-07T03:30:00Z') return Response.json({message: 'temporary failure'}, {status: 500});
      }
      return Response.json(null);
    }
    if (url.pathname.endsWith('/claim_calendar_email')) return Response.json([]);
    if (url.pathname.endsWith('/calendar_email_evaluation_events')) {
      acknowledgements.push(url.pathname + url.search);
      return Response.json(null);
    }
    if (url.pathname.endsWith('/calendar_email_snapshot')) return Response.json(snapshot('2026-12-07T03:32:00Z'));
    throw new Error('Unexpected request ' + url.href);
  });
  const {default: endpoint} = await import('../api/calendar-email.mjs');
  const response = await endpoint.fetch(new Request('https://calendar.example.test/api/calendar-email', {
    headers: {Authorization: 'Bearer cron-secret-with-at-least-32-characters'}
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(evaluations, ['2026-12-07T03:30:00Z', '2026-12-07T03:31:00Z']);
  assert.equal(acknowledgements.length, 1);
  assert.match(acknowledgements[0], /id=eq\.event-succeeds/);
  assert.doesNotMatch(acknowledgements[0], /event-fails/);
});

test('email endpoint evaluates the committed outbox snapshot and acknowledges it after queueing', async t => {
  const fixture = {
    SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'publishable',
    CATY_SUPABASE_SECRET: 'server-secret', CATY_EMAIL_TO: 'owner@example.test',
    CATY_SITE_URL: 'https://calendar.example.test/', CATY_EMAIL_AUTOMATION: 'on',
    CATY_EMAIL_CRON_SECRET: 'cron-secret-with-at-least-32-characters'
  };
  const previous = Object.fromEntries(Object.keys(fixture).map(key => [key, process.env[key]]));
  Object.assign(process.env, fixture);
  t.after(() => Object.entries(previous).forEach(([key, value]) => value === undefined ? delete process.env[key] : process.env[key] = value));
  const snapshot = {observed_at: '2026-12-07T03:30:00Z', availability: [{day: '2026-12-07', minutes: 0, status: 'confirmed'}],
    accepted: [{id: 'task-one', deadline: '2026-12-07', remaining_minutes: 60, task_text: 'Prepare the launch'}]};
  let queued, acknowledged = false, pending = true, failQueueOnce = true;
  t.mock.method(globalThis, 'fetch', async (address, options = {}) => {
    const url = new URL(address);
    if (url.pathname.endsWith('/auth/v1/user')) return Response.json({id: 'owner', email_confirmed_at: '2026-01-01T00:00:00Z'});
    if (url.pathname.endsWith('/calendar_members') && url.searchParams.has('user_id')) return Response.json([{role: 'owner'}]);
    if (url.pathname.endsWith('/claim_calendar_email_evaluation_events')) {
      if (!pending) return Response.json([]);
      pending = false;
      return Response.json([{event_id: 'event-1', snapshot}]);
    }
    if (url.pathname.endsWith('/queue_calendar_email')) {
      queued = JSON.parse(options.body);
      if (failQueueOnce) { failQueueOnce = false; return Response.json({message: 'temporary failure'}, {status: 500}); }
      return Response.json(null);
    }
    if (url.pathname.endsWith('/claim_calendar_email')) return Response.json([]);
    if (url.pathname.endsWith('/calendar_email_evaluation_events')) { acknowledged = JSON.parse(options.body).processed_at !== undefined; return Response.json(null); }
    if (url.pathname.endsWith('/calendar_email_snapshot')) return Response.json(snapshot);
    throw new Error('Unexpected request ' + url.href);
  });
  const {default: endpoint} = await import('../api/calendar-email.mjs');
  const immediate = await endpoint.fetch(new Request('https://calendar.example.test/api/calendar-email', {
    method: 'POST', headers: {Authorization: 'Bearer owner-session', 'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'event'})
  }));
  // Event evaluation errors are isolated; the event remains unacknowledged for retry.
  assert.equal(immediate.status, 200);
  assert.equal(acknowledged, false);
  pending = true; // Simulate the database lease expiring before the scheduler retry.
  const response = await endpoint.fetch(new Request('https://calendar.example.test/api/calendar-email', {
    headers: {Authorization: 'Bearer cron-secret-with-at-least-32-characters'}
  }));
  assert.equal(response.status, 200);
  assert.match(queued.risks['task-task-one'], /Prepare the launch/);
  assert.match(queued.risks['task-task-one'], /Hi![\s\S]*Current deadline: Monday, 7 December 2026/);
  assert.match(queued.risks['task-task-one'], /Work remaining: 1 hour/);
  assert.match(queued.risks['task-task-one'], /Time currently available: 0 minutes/);
  assert.match(queued.risks['task-task-one'], /discuss a revised timeline with Pranathi/);
  assert.equal(queued.alert_mail.subject, "We may need to adjust Prepare the launch's deadline");
  assert.equal(acknowledged, true);
});

test('weekly scheduler queues the Monday summary without clearing active alert state', async t => {
  const fixture = {SUPABASE_URL: 'https://fixture.supabase.co', CATY_SUPABASE_SECRET: 'server-secret',
    CATY_EMAIL_TO: 'owner@example.test', CATY_SITE_URL: 'https://calendar.example.test/',
    CATY_EMAIL_AUTOMATION: 'on', CATY_EMAIL_CRON_SECRET: 'cron-secret-with-at-least-32-characters'};
  const previous = Object.fromEntries(Object.keys(fixture).map(key => [key, process.env[key]]));
  Object.assign(process.env, fixture);
  t.after(() => Object.entries(previous).forEach(([key, value]) => value === undefined ? delete process.env[key] : process.env[key] = value));
  const snapshot = {observed_at: '2026-12-07T03:30:00Z', availability: [{day: '2026-12-07', minutes: 120, status: 'confirmed'}], accepted: []};
  let queued;
  t.mock.method(globalThis, 'fetch', async (address, options = {}) => {
    const url = new URL(address);
    if (url.pathname.endsWith('/calendar_email_snapshot')) return Response.json(snapshot);
    if (url.pathname.endsWith('/queue_calendar_email')) { queued = JSON.parse(options.body); return Response.json(null); }
    if (url.pathname.endsWith('/claim_calendar_email')) return Response.json([]);
    throw new Error('Unexpected request ' + url.href);
  });
  const {default: endpoint} = await import('../api/calendar-email.mjs');
  const response = await endpoint.fetch(new Request('https://calendar.example.test/api/calendar-email?weekly=1', {
    headers: {Authorization: 'Bearer cron-secret-with-at-least-32-characters'}
  }));
  assert.equal(response.status, 200);
  assert.equal(queued.weekly_mail.subject, 'Your CatyCalendar week: Monday, 7 December 2026');
  assert.match(queued.weekly_mail.text, /Availability by day[\s\S]*Monday, 7 December: 2 hours available/);
  assert.match(queued.weekly_mail.text, /Available time this week: 2 hours/);
  assert.doesNotMatch(queued.weekly_mail.text, /capacity|feasibility|shortfall|commitment threshold/i);
  assert.equal(queued.risks, null);
});

test('owner test email clearly labels the test and uses the friendly weekly update', async t => {
  const fixture = {SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'publishable',
    CATY_SUPABASE_SECRET: 'server-secret', CATY_GOOGLE_TOKEN_ENCRYPTION_KEY: 'ab'.repeat(32),
    CATY_EMAIL_TO: 'owner@example.test', CATY_SITE_URL: 'https://calendar.example.test/'};
  const previous = Object.fromEntries(Object.keys(fixture).map(key => [key, process.env[key]]));
  Object.assign(process.env, fixture);
  t.after(() => Object.entries(previous).forEach(([key, value]) => value === undefined ? delete process.env[key] : process.env[key] = value));
  const snapshot = {observed_at: '2026-12-07T03:30:00Z', availability: [{day: '2026-12-07', minutes: 90, status: 'confirmed'}], accepted: []};
  const queuedRequests = [];
  let sentRaw;
  t.mock.method(globalThis, 'fetch', async (address, options = {}) => {
    const url = new URL(address);
    if (url.pathname.endsWith('/auth/v1/user')) return Response.json({id: 'owner', email_confirmed_at: '2026-01-01T00:00:00Z'});
    if (url.pathname.endsWith('/calendar_members') && url.searchParams.has('user_id')) return Response.json([{role: 'owner'}]);
    if (url.pathname.endsWith('/calendar_members') && url.searchParams.get('role') === 'eq.owner') return Response.json([{user_id: 'owner'}]);
    if (url.pathname.endsWith('/google_calendar_connections')) return Response.json([
      {access_token: encrypt('access'), refresh_token: encrypt('refresh'), expires_at: '2099-01-01T00:00:00Z'}
    ]);
    if (url.pathname.endsWith('/calendar_email_snapshot')) return Response.json(snapshot);
    if (url.pathname.endsWith('/queue_calendar_email')) { queuedRequests.push(JSON.parse(options.body)); return Response.json(null); }
    if (url.pathname.endsWith('/claim_calendar_email')) return Response.json([{id: 'test-mail', payload: queuedRequests.at(-1).weekly_mail}]);
    if (url.pathname.endsWith('/calendar_email_queue')) return Response.json(null);
    if (url.hostname === 'gmail.googleapis.com') { sentRaw = JSON.parse(options.body).raw; return Response.json({id: 'test-message'}); }
    throw new Error('Unexpected request ' + url.href);
  });
  const {default: endpoint} = await import('../api/calendar-email.mjs');
  const request = () => endpoint.fetch(new Request('https://calendar.example.test/api/calendar-email', {
    method: 'POST', headers: {Authorization: 'Bearer owner-session', 'Content-Type': 'application/json'}, body: JSON.stringify({action: 'test'})
  }));
  assert.equal((await request()).status, 200);
  assert.equal((await request()).status, 200);
  assert.equal(queuedRequests.length, 2);
  const [first, second] = queuedRequests;
  assert.equal(first.weekly_mail.subject, '[Test] Your CatyCalendar weekly update: Monday, 7 December 2026');
  assert.match(first.weekly_mail.text, /Hi![\s\S]*This is a test email[\s\S]*1 hour and 30 minutes available/);
  assert.match(first.weekly_mail.text, /View your detailed availability: https:\/\/calendar\.example\.test\//);
  assert.match(first.weekly_key, /^test-[0-9a-f-]{36}$/);
  assert.match(second.weekly_key, /^test-[0-9a-f-]{36}$/);
  assert.notEqual(first.weekly_key, second.weekly_key);
  assert.ok(sentRaw);
});
