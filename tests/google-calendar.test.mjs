import assert from 'node:assert/strict';
import {test} from 'node:test';
import {busyMinutes, encrypt} from '../api/_google-calendar.mjs';
import workload from '../api/calendar-workload.mjs';

const day = '2026-12-07';
const timed = (id, start, end) => ({id, start: {dateTime: start}, end: {dateTime: end}});

test('Google busy time is clipped to the 9 AM–6 PM Asia/Kolkata work window', () => {
  const events = [
    timed('early', '2026-12-07T08:00:00+05:30', '2026-12-07T10:00:00+05:30'),
    timed('late', '2026-12-07T17:00:00+05:30', '2026-12-07T20:00:00+05:30')
  ];
  assert.equal(busyMinutes(events, new Set(), day, day).get(day), 120);
});

test('overlapping events count busy time once and manual overrides remove a date block', () => {
  const events = [
    timed('one', '2026-12-07T10:00:00+05:30', '2026-12-07T12:00:00+05:30'),
    timed('two', '2026-12-07T11:00:00+05:30', '2026-12-07T13:00:00+05:30')
  ];
  assert.equal(busyMinutes(events, new Set(), day, day).get(day), 180);
  assert.equal(busyMinutes(events, new Set(['one:' + day]), day, day).get(day), 120);
});

test('all-day events block the working window and cancelled or transparent events do not', () => {
  const events = [
    {id: 'all', start: {date: day}, end: {date: '2026-12-08'}},
    {...timed('cancelled', '2026-12-07T09:00:00+05:30', '2026-12-07T12:00:00+05:30'), status: 'cancelled'},
    {...timed('free', '2026-12-07T09:00:00+05:30', '2026-12-07T12:00:00+05:30'), transparency: 'transparent'}
  ];
  assert.equal(busyMinutes(events, new Set(), day, day).get(day), 540);
});

test('public workload uses adjusted minutes and never includes Google event details', async t => {
  const names = ['SUPABASE_URL', 'CATY_SUPABASE_SECRET', 'CATY_GOOGLE_TOKEN_ENCRYPTION_KEY'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  process.env.SUPABASE_URL = 'https://fixture.supabase.co';
  process.env.CATY_SUPABASE_SECRET = 'fixture-secret';
  process.env.CATY_GOOGLE_TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32);
  t.after(() => names.forEach(name => previous[name] === undefined ? delete process.env[name] : process.env[name] = previous[name]));
  const snapshot = {observed_at: day + 'T05:00:00Z', availability: [{day, minutes: 60, status: 'confirmed'}], tasks: []};
  t.mock.method(globalThis, 'fetch', async url => {
    const parsed = new URL(url);
    if (parsed.hostname === 'fixture.supabase.co' && parsed.pathname.endsWith('/calendar_workload_snapshot')) return Response.json(snapshot);
    if (parsed.hostname === 'fixture.supabase.co' && parsed.pathname.endsWith('/calendar_members')) return Response.json([{user_id: 'owner-id'}]);
    if (parsed.hostname === 'fixture.supabase.co' && parsed.pathname.endsWith('/google_calendar_connections')) return Response.json([{access_token: encrypt('google-access'), refresh_token: encrypt('google-refresh'), expires_at: '2099-01-01T00:00:00Z'}]);
    if (parsed.hostname === 'fixture.supabase.co' && parsed.pathname.endsWith('/google_calendar_event_overrides')) return Response.json([]);
    if (parsed.hostname === 'www.googleapis.com') return Response.json({items: [timed('private-event', '2026-12-07T09:00:00+05:30', '2026-12-07T10:00:00+05:30')]});
    throw new Error('Unexpected mocked request: ' + parsed.href);
  });
  const response = await workload.fetch(new Request('http://localhost/api/calendar-workload'));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.days[0].available_minutes, 0);
  assert.doesNotMatch(JSON.stringify(result), /private-event|google-access|google-refresh/);
});

test('owner lookup failure returns baseline availability and a clear warning', async t => {
  const names = ['SUPABASE_URL', 'CATY_SUPABASE_SECRET'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  process.env.SUPABASE_URL = 'https://fixture.supabase.co';
  process.env.CATY_SUPABASE_SECRET = 'fixture-secret';
  t.after(() => names.forEach(name => previous[name] === undefined ? delete process.env[name] : process.env[name] = previous[name]));
  const snapshot = {observed_at: day + 'T05:00:00Z', availability: [{day, minutes: 120, status: 'confirmed'}], tasks: []};
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/calendar_workload_snapshot')) return Response.json(snapshot);
    if (parsed.pathname.endsWith('/calendar_members')) return Response.json({message: 'permission denied'}, {status: 403});
    throw new Error('Unexpected mocked request: ' + parsed.href);
  });
  const response = await workload.fetch(new Request('http://localhost/api/calendar-workload'));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.days[0].available_minutes, 120);
  assert.equal(result.days[0].status, 'confirmed');
  assert.equal(result.warning, 'Google Calendar blocking could not be applied; baseline availability is shown.');
});
