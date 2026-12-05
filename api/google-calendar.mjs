import {database} from './_supabase-server.mjs';
import {ownerAccess, revokeGoogleAccess, visibleEvents} from './_google-calendar.mjs';

function reply(status, data) { return Response.json(data, {status, headers: {'Cache-Control': 'no-store'}}); }
function validDate(value) { return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value; }
export default {async fetch(request) {
  if (request.method !== 'GET' && request.method !== 'POST') return reply(405, {message: 'Method not allowed.'});
  const owner = await ownerAccess(request.headers.get('Authorization') ?? '');
  if (!owner) return reply(401, {message: 'Sign in as the calendar owner.'});
  try {
    if (request.method === 'GET') {
      const url = new URL(request.url), start = url.searchParams.get('start'), end = url.searchParams.get('end');
      if (!validDate(start) || !validDate(end) || end < start || (Date.parse(end) - Date.parse(start)) / 86400000 > 400) return reply(400, {message: 'Choose a valid date range.'});
      return reply(200, await visibleEvents(owner.id, start, end));
    }
    const body = await request.json();
    if (body.action === 'disconnect') {
      try { await revokeGoogleAccess(owner.id); } catch { /* Remove local credentials even when Google revocation is unavailable. */ }
      await database()('/rest/v1/google_calendar_connections?owner_id=eq.' + owner.id, {method: 'DELETE'});
      return reply(200, {connected: false, message: 'Google Calendar disconnected.'});
    }
    if (body.action === 'override' && typeof body.eventId === 'string' && /^[A-Za-z0-9_@.-]{1,256}$/.test(body.eventId) && validDate(body.date) && typeof body.overridden === 'boolean') {
      const db = database(), query = '/rest/v1/google_calendar_event_overrides?owner_id=eq.' + owner.id + '&event_id=eq.' + encodeURIComponent(body.eventId) + '&event_date=eq.' + body.date;
      if (body.overridden) await db('/rest/v1/google_calendar_event_overrides?on_conflict=owner_id,event_id,event_date', {method: 'POST', body: {owner_id: owner.id, event_id: body.eventId, event_date: body.date, overridden: true}, headers: {'Prefer': 'resolution=merge-duplicates'}});
      else await db(query, {method: 'DELETE'});
      return reply(200, {message: body.overridden ? 'This event will no longer block availability.' : 'Event blocking restored.'});
    }
    return reply(400, {message: 'Invalid calendar action.'});
  } catch (error) {
    console.error('Google Calendar request failed', error.name, error.status ?? '');
    return reply(503, {message: 'Google Calendar is temporarily unavailable. Try again.'});
  }
}};
