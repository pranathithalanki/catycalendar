import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {planCapacity, projectRequest, todayInCalendar} from '../capacity.mjs';
import email, {summarize} from '../api/calendar-email.mjs';
import workload, {publicWorkload} from '../api/calendar-workload.mjs';

const today = '2026-12-07';
const availability = [
  {day: today, minutes: 60, status: 'confirmed'},
  {day: '2026-12-08', minutes: 0, status: 'confirmed'},
  {day: '2026-12-09', minutes: 120, status: 'tentative'},
  {day: '2026-12-10', minutes: 120, status: 'confirmed'}
];
const early = {id: 'early', deadline: '2026-12-08', created_at: today, remaining_minutes: 100,
  status: 'accepted', task_text: 'Private description'};
const shared = {id: 'shared', deadline: '2026-12-09', created_at: today, remaining_minutes: 100,
  estimated_minutes: 200, status: 'accepted', title: 'Shared title',
  task_text: 'Private description of shared work', assigner_email: 'sender@example.invalid'};
const sameDeadline = {...shared, id: 'another', title: null, remaining_minutes: 30};
const done = {...shared, id: 'done', status: 'completed', remaining_minutes: 0, title: 'Previously shared'};
const snapshot = {observed_at: today + 'T10:00:00Z', availability, tasks: [early, shared, done]};

test('overlapping deadlines share hours without reserving time past deadlines', () => {
  const plan = planCapacity(availability, [shared, sameDeadline, early], today);
  assert.deepEqual(plan.details.get('early'), {
    required: 100, available: 60, shortfall: 40, allocations: [{day: today, minutes: 60}]
  });
  assert.deepEqual(plan.details.get('another').allocations, [{day: '2026-12-09', minutes: 30}]);
  assert.deepEqual(plan.details.get('shared'), {
    required: 100, available: 90, shortfall: 10, allocations: [{day: '2026-12-09', minutes: 90}]
  });
  assert.equal(plan.days.find(row => row.day === '2026-12-08').remaining, 0);
  assert.equal(plan.days.find(row => row.day === '2026-12-10').remaining, 120);
});

test('reduced availability, smaller effort, completion and pending requests recalculate', () => {
  const reduced = availability.map(row => row.day === '2026-12-09' ? {...row, minutes: 60} : row);
  const before = planCapacity(reduced, [early, shared], today);
  assert.equal(before.details.get('shared').shortfall, 40);
  const after = planCapacity(reduced, [{...shared, remaining_minutes: 40}], today);
  assert.equal(after.details.get('shared').shortfall, 0);
  const pending = projectRequest(after.days, '2026-12-09', 100);
  assert.deepEqual(pending, {required: 100, available: 80, shortfall: 20});
  assert.equal(projectRequest(after.days, '2026-12-09', 80).shortfall, 0);
  assert.equal(projectRequest(after.days, '2026-12-06', 1).available, 0);
  assert.equal(planCapacity(availability, [{...shared, remaining_minutes: 200}], today).details.get('shared').shortfall, 20);
  assert.equal(planCapacity(availability, [{...shared, deadline: '2026-12-08'}], today).details.get('shared').shortfall, 40);
  assert.equal(todayInCalendar(new Date('2026-12-06T19:00:00Z')), today);
});

test('public output contains shared titles and safe aggregates only and matches email results', () => {
  const publicData = publicWorkload(snapshot);
  assert.deepEqual(publicData.tasks.map(task => task.id), ['shared', 'done']);
  assert.deepEqual(publicData.tasks[0].feasibility, {required: 100, available: 120, shortfall: 0});
  assert.deepEqual(publicData.tasks[1].allocations, []);
  assert.equal(publicData.days[0].allocated, 60);
  assert.equal(publicData.days[2].free, 20);
  assert.doesNotMatch(JSON.stringify(publicData), /Private description|assigner|created_at|"early"/);
  const summary = summarize({availability, accepted: [early, shared]}, today, 240);
  assert.match(summary.text, /Remaining weekly capacity  2h 20m/);
  assert.match(summary.text, /Upcoming deadlines this week[\s\S]*Private description of shared work/);
  assert.match(summary.risks['task-early'], /40m shortfall/);
});

test('assignment endpoint validates requests, maps limits and duplicates, and returns a forecast', async t => {
  const original = {url: process.env.SUPABASE_URL, secret: process.env.CATY_SUPABASE_SECRET};
  process.env.SUPABASE_URL = 'https://fixture.supabase.co';
  process.env.CATY_SUPABASE_SECRET = 'fixture-key';
  t.after(() => {
    if (original.url === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = original.url;
    if (original.secret === undefined) delete process.env.CATY_SUPABASE_SECRET;
    else process.env.CATY_SUPABASE_SECRET = original.secret;
  });
  let outcome = 'received';
  const databaseFetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname.endsWith('/calendar_members')) return Response.json([]);
    if (url.pathname.endsWith('/submit_public_calendar_task')) {
      const payload = JSON.parse(options.body);
      assert.equal(payload.effort_minutes, 90);
      assert.match(payload.source_hash, /^[a-f0-9]{64}$/);
      assert.equal(payload.link_token, undefined);
      return Response.json(outcome);
    }
    assert.ok(url.pathname.endsWith('/calendar_workload_snapshot'));
    return Response.json(snapshot);
  });
  const draft = {submissionId: crypto.randomUUID(), description: 'Fixture',
    hours: 1, minutes: 30, deadline: '9999-12-31', name: 'Fixture'};
  const request = (method, body) => new Request('http://localhost/api/calendar-workload', {
    method, headers: {'Content-Type': 'application/json'}, body: body && JSON.stringify(body)
  });
  assert.equal((await workload.fetch(request('DELETE'))).status, 405);
  assert.equal((await workload.fetch(request('POST', {...draft, hours: -1}))).status, 400);
  assert.equal((await workload.fetch(request('POST', {...draft, deadline: '9999-02-31'}))).status, 400);
  assert.equal((await workload.fetch(request('POST', {...draft, description: 'd'.repeat(4500)}))).status, 413);
  assert.equal((await workload.fetch(new Request('http://localhost/api/calendar-workload', {
    method: 'POST', headers: {Origin: 'https://other.example'}, body: JSON.stringify(draft)
  }))).status, 403);
  assert.equal(databaseFetch.mock.callCount(), 0);
  const publicResult = await workload.fetch(request('GET'));
  assert.equal(publicResult.status, 200);
  assert.deepEqual((await publicResult.json()).tasks.map(task => task.id), ['shared', 'done']);
  const success = await workload.fetch(request('POST', draft));
  assert.equal(success.status, 200);
  assert.equal(success.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await success.json()).feasibility, {required: 90, available: 140, shortfall: 0});
  outcome = 'rate_limited';
  assert.equal((await workload.fetch(request('POST', draft))).status, 429);
  outcome = 'duplicate';
  assert.equal((await workload.fetch(request('POST', draft))).status, 409);
  assert.equal((await email.fetch(new Request('http://localhost', {method: 'POST'}))).status, 401);
});

test('security headers configure the required values and restrict execution', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url)));
  const rule = config.headers.find(row => row.source === '/(.*)');
  const headers = Object.fromEntries(rule.headers.map(({key, value}) => [key, value]));
  assert.equal(Object.keys(headers).length, 6);
  assert.match(headers['Strict-Transport-Security'], /max-age=31536000/);
  assert.equal(headers['X-Frame-Options'], 'SAMEORIGIN');
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(headers['Referrer-Policy'], 'origin');
  assert.equal(headers['Permissions-Policy'], 'camera=(), microphone=(), geolocation=()');
  assert.match(headers['Content-Security-Policy'], /frame-ancestors 'self'/);
  assert.match(headers['Content-Security-Policy'], /connect-src 'self' https:\/\/\*\.supabase\.co/);
  assert.doesNotMatch(headers['Content-Security-Policy'], /unsafe-inline|unsafe-eval/);
});

test('workload renders an owner-provided title as text', async t => {
  class Element {
    children = [];
    constructor(tag) { this.tag = tag; }
    append(...children) { this.children.push(...children); }
    replaceChildren() { this.children.length = 0; }
    setAttribute() {}
    set innerHTML(value) { throw new Error('Unexpected HTML parsing: ' + value); }
  }
  const container = new Element('section');
  const original = globalThis.document;
  globalThis.document = {querySelector: () => container, createElement: tag => new Element(tag)};
  t.after(() => { globalThis.document = original; });
  const {renderPublicWorkload} = await import('../workload.mjs');
  const title = '<img src=x onerror=alert(1)>';
  renderPublicWorkload({tasks: [{...publicWorkload(snapshot).tasks[0], title}]});
  const heading = container.children[0].children[0];
  assert.equal(heading.tag, 'h3');
  assert.equal(heading.textContent, title);
});

test('scheduled email pauses summaries, deduplicates risks and isolates authorized team delivery', async t => {
  const fixtureEnv = {
    SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable',
    CATY_SUPABASE_SECRET: 'fixture-key',
    CATY_EMAIL_FROM: 'sender@example.invalid', CATY_EMAIL_TO: 'owner@example.invalid',
    CATY_SITE_URL: 'https://calendar.example.invalid/', CATY_EMAIL_CRON_SECRET: 'fixture-cron-bearer'.repeat(3),
    CATY_RESEND_API_KEY: 'fixture-resend', CATY_EMAIL_AUTOMATION: 'on',
    CATY_EMAIL_WEEKLY_SUMMARY: 'off', VERCEL_ENV: 'preview', CATY_DEADLINE_ALERT_MODE: 'team',
    CATY_DEADLINE_ALERT_RECIPIENTS: 'approved@example.invalid,unknown@example.invalid'
  };
  const original = Object.fromEntries(Object.keys(fixtureEnv).map(key => [key, process.env[key]]));
  Object.assign(process.env, fixtureEnv);
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const snapshot = {observed_at: '2026-12-07T03:29:00Z',
    availability: [{day: today, minutes: 60, status: 'confirmed'}],
    accepted: [{...early, deadline: today, remaining_minutes: 60}],
    recipients: ['approved@example.invalid']};
  const sent = [];
  const observations = [];
  const active = new Map();
  const weeklyKeys = new Set();
  const queues = new Map([['preview', [
    {id: 'legacy', payload: {to: [fixtureEnv.CATY_EMAIL_TO], bcc: ['teammate@example.invalid']}},
    {id: 'old-weekly', payload: {to: [fixtureEnv.CATY_EMAIL_TO], subject: 'CatyCalendar availability for the week of ' + today}}
  ]]]);
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    const url = new URL(address);
    if (url.hostname === 'api.resend.com') {
      sent.push({payload: JSON.parse(options.body), key: options.headers['Idempotency-Key']});
      return Response.json({id: 'fixture-delivery'});
    }
    if (url.pathname.endsWith('/calendar_email_snapshot')) return Response.json(snapshot);
    if (url.pathname.endsWith('/calendar_workload_snapshot')) return Response.json({
      ...snapshot, tasks: snapshot.accepted.map(task => ({...task, status: 'accepted', title: task.id === early.id ? 'Shared task' : null}))
    });
    if (url.pathname.endsWith('/queue_calendar_email')) {
      const call = JSON.parse(options.body);
      observations.push(call);
      const queue = queues.get(call.mail_scope) ?? [];
      queues.set(call.mail_scope, queue);
      if (call.weekly_mail && !weeklyKeys.has(call.weekly_key)) {
        weeklyKeys.add(call.weekly_key);
        queue.push({id: 'weekly', payload: call.weekly_mail});
      }
      const fresh = Object.keys(call.risks).filter(key => !active.get(call.mail_scope)?.has(key));
      if (fresh.length) queue.push({id: 'risk-' + observations.length, payload: {
        ...call.alert_mail, text: fresh.map(key => call.risks[key]).join('\n') + '\n\n' + call.alert_links
      }});
      active.set(call.mail_scope, new Set(Object.keys(call.risks)));
      return Response.json(null);
    }
    if (url.pathname.endsWith('/claim_calendar_email')) {
      const mail = queues.get(JSON.parse(options.body).mail_scope)?.shift();
      return Response.json(mail ? [mail] : []);
    }
    if (url.pathname.endsWith('/calendar_email_queue') && options.method === 'PATCH') return Response.json(null);
    if (url.pathname.endsWith('/auth/v1/user')) return Response.json({id: 'viewer', email_confirmed_at: today});
    if (url.pathname.endsWith('/calendar_members')) return Response.json([{role: 'viewer'}]);
    throw new Error('Unexpected fixture request');
  });
  const endpoint = 'https://calendar.example.invalid/api/calendar-email';
  const tick = () => email.fetch(new Request(endpoint, {headers: {Authorization: 'Bearer ' + fixtureEnv.CATY_EMAIL_CRON_SECRET}}));
  assert.equal((await email.fetch(new Request(endpoint, {headers: {Authorization: 'Bearer incorrect'}}))).status, 401);
  assert.equal((await email.fetch(new Request(endpoint, {method: 'POST'}))).status, 401);
  assert.equal((await email.fetch(new Request(endpoint, {
    method: 'POST', headers: {Authorization: 'Bearer fixture-viewer-token'}
  }))).status, 403);
  assert.equal((await tick()).status, 200);
  assert.equal(observations[0].weekly_mail, null);
  assert.equal(observations[0].risks['task-early'], undefined);
  snapshot.availability[0].minutes = 0;
  snapshot.observed_at = '2026-12-07T03:30:00Z';
  assert.equal((await tick()).status, 200);
  assert.match(observations[1].risks['task-early'], /60m|1h remaining.*0m available.*1h shortfall/);
  assert.equal(observations[1].weekly_mail, null);
  assert.equal(sent.some(mail => mail.key === 'catycalendar-old-weekly'), false);
  assert.equal(sent.filter(mail => mail.payload.text.includes('shortfall')).length, 1);
  snapshot.observed_at = '2026-12-07T03:35:00Z';
  assert.equal((await tick()).status, 200);
  assert.equal(sent.filter(mail => mail.payload.text.includes('shortfall')).length, 1);
  snapshot.availability[0].minutes = 60;
  snapshot.observed_at = '2026-12-07T03:40:00Z';
  assert.equal((await tick()).status, 200);
  snapshot.accepted[0].remaining_minutes = 90;
  snapshot.observed_at = '2026-12-07T03:45:00Z';
  assert.equal((await tick()).status, 200);
  assert.equal(sent.filter(mail => mail.payload.text.includes('shortfall')).length, 2);
  process.env.CATY_EMAIL_WEEKLY_SUMMARY = 'on';
  snapshot.observed_at = '2026-12-07T03:50:00Z';
  assert.equal((await tick()).status, 200);
  assert.match(observations.at(-1).weekly_mail.text, /Upcoming deadlines this week/);
  assert.equal(sent.filter(mail => mail.key === 'catycalendar-weekly').length, 1);
  for (const {payload} of sent) {
    assert.deepEqual(payload.to, [fixtureEnv.CATY_EMAIL_TO]);
    assert.equal(payload.bcc, undefined);
  }
  process.env.CATY_EMAIL_WEEKLY_SUMMARY = 'off';
  process.env.VERCEL_ENV = 'production';
  snapshot.accepted.push({...sameDeadline, deadline: today, task_text: 'Private second task'});
  snapshot.observed_at = '2026-12-07T03:55:00Z';
  assert.equal((await tick()).status, 200);
  const copies = sent.filter(mail => mail.payload.to[0] !== fixtureEnv.CATY_EMAIL_TO);
  assert.equal(copies.length, 1);
  assert.deepEqual(copies[0].payload.to, ['approved@example.invalid']);
  assert.match(copies[0].payload.text, /Shared task/);
  assert.doesNotMatch(copies[0].payload.text, /Private/);
  snapshot.observed_at = '2026-12-07T04:00:00Z';
  assert.equal((await tick()).status, 200);
  assert.equal(sent.filter(mail => mail.payload.to[0] !== fixtureEnv.CATY_EMAIL_TO).length, 1);
});
