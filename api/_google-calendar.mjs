import {createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {api, database, setting} from './_supabase-server.mjs';

const zone = 'Asia/Kolkata';
const dayParts = new Intl.DateTimeFormat('en-GB', {timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'});
const dayKey = date => {
  const parts = Object.fromEntries(dayParts.formatToParts(date).map(part => [part.type, part.value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
};
const secretKey = () => Buffer.from(setting('CATY_GOOGLE_TOKEN_ENCRYPTION_KEY'), 'hex');
export function configuredRedirectUri() {
  const uri = new URL(setting('CATY_GOOGLE_REDIRECT_URI'));
  if ((uri.protocol !== 'https:' && !(uri.protocol === 'http:' && uri.hostname === 'localhost')) ||
      uri.pathname !== '/api/google-oauth-callback' || uri.search || uri.hash || uri.username || uri.password) {
    throw new Error('Invalid Google OAuth redirect URI.');
  }
  return uri.href;
}

export async function ownerAccess(authorization) {
  if (!/^Bearer [A-Za-z0-9_.-]{1,8192}$/.test(authorization)) return null;
  const project = new URL(setting('SUPABASE_URL'));
  const headers = {apikey: setting('SUPABASE_PUBLISHABLE_KEY'), Authorization: authorization};
  try {
    const user = await api(new URL('/auth/v1/user', project), {headers});
    if (!user.email_confirmed_at || (user.banned_until && Date.parse(user.banned_until) > Date.now())) return null;
    const params = new URLSearchParams({select: 'role', user_id: 'eq.' + user.id});
    const [member] = await api(new URL('/rest/v1/calendar_members?' + params, project), {headers});
    return member?.role === 'owner' ? {id: user.id, email: user.email} : null;
  } catch { return null; }
}

export function encrypt(value) {
  const key = secretKey();
  if (key.length !== 32) throw new Error('Google token encryption key must be 32-byte hex.');
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map(part => part.toString('base64url')).join('.');
}
function decrypt(value) {
  const [iv, tag, ciphertext] = value.split('.').map(part => Buffer.from(part, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', secretKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
export function stateToken(ownerId) {
  const data = Buffer.from(JSON.stringify({ownerId, issued: Date.now(), nonce: randomBytes(18).toString('base64url')})).toString('base64url');
  return data + '.' + createHmac('sha256', setting('CATY_GOOGLE_CLIENT_SECRET')).update(data).digest('base64url');
}
export function verifyState(state) {
  const [data, signature] = (state ?? '').split('.');
  if (!data || !signature) return null;
  const expected = createHmac('sha256', setting('CATY_GOOGLE_CLIENT_SECRET')).update(data).digest();
  let supplied;
  try { supplied = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString());
    return Date.now() - payload.issued < 10 * 60_000 ? payload : null;
  } catch { return null; }
}
function db() { return database(); }
async function connection(ownerId) {
  const rows = await db()('/rest/v1/google_calendar_connections?owner_id=eq.' + ownerId + '&select=refresh_token,access_token,expires_at');
  return rows[0] ?? null;
}
export async function accessToken(ownerId) {
  const row = await connection(ownerId);
  if (!row) return null;
  if (Date.parse(row.expires_at) > Date.now() + 60_000) return decrypt(row.access_token);
  const refreshToken = decrypt(row.refresh_token);
  const form = new URLSearchParams({client_id: setting('CATY_GOOGLE_CLIENT_ID'), client_secret: setting('CATY_GOOGLE_CLIENT_SECRET'), refresh_token: refreshToken, grant_type: 'refresh_token'});
  const refreshed = await api('https://oauth2.googleapis.com/token', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: form.toString()});
  const patch = {access_token: encrypt(refreshed.access_token), expires_at: new Date(Date.now() + refreshed.expires_in * 1000).toISOString()};
  await db()('/rest/v1/google_calendar_connections?owner_id=eq.' + ownerId, {method: 'PATCH', body: patch});
  return refreshed.access_token;
}

export async function gmailAccessToken() {
  const rows = await db()('/rest/v1/calendar_members?role=eq.owner&select=user_id');
  return rows[0] ? accessToken(rows[0].user_id) : null;
}

function windowFor(day) {
  const [year, month, date] = day.split('-').map(Number);
  // Asia/Kolkata is UTC+05:30.
  const start = Date.UTC(year, month - 1, date, 3, 30);
  return [start, start + 9 * 60 * 60_000];
}
function eventRange(event) {
  if (event.start?.date && event.end?.date) return [Date.parse(event.start.date + 'T00:00:00+05:30'), Date.parse(event.end.date + 'T00:00:00+05:30')];
  return [Date.parse(event.start?.dateTime), Date.parse(event.end?.dateTime)];
}
async function listEvents(token, timeMin, timeMax) {
  let pageToken, all = [];
  do {
    const query = new URLSearchParams({singleEvents: 'true', orderBy: 'startTime', timeMin, timeMax, maxResults: '2500'});
    if (pageToken) query.set('pageToken', pageToken);
    const result = await api('https://www.googleapis.com/calendar/v3/calendars/primary/events?' + query,
      {headers: {Authorization: 'Bearer ' + token}});
    all.push(...(result.items ?? []));
    pageToken = result.nextPageToken;
  } while (pageToken);
  return all;
}
export function busyMinutes(events, overrides, startDay, endDay) {
  const intervals = new Map();
  for (const event of events) {
    if (event.status === 'cancelled' || event.transparency === 'transparent') continue;
    const [begin, finish] = eventRange(event);
    if (!Number.isFinite(begin) || !Number.isFinite(finish) || finish <= begin) continue;
    let day = dayKey(new Date(begin));
    const lastDay = dayKey(new Date(finish - 1));
    while (day <= lastDay) {
      if (day >= startDay && day <= endDay && !overrides.has(event.id + ':' + day)) {
        const [workStart, workEnd] = windowFor(day);
        const left = Math.max(begin, workStart), right = Math.min(finish, workEnd);
        if (right > left) {
          if (!intervals.has(day)) intervals.set(day, []);
          intervals.get(day).push([left, right]);
        }
      }
      const next = new Date(day + 'T00:00:00Z'); next.setUTCDate(next.getUTCDate() + 1); day = next.toISOString().slice(0, 10);
    }
  }
  return new Map([...intervals].map(([day, ranges]) => {
    ranges.sort((a, b) => a[0] - b[0]); let total = 0, [left, right] = ranges[0] ?? [0, 0];
    for (const range of ranges.slice(1)) { if (range[0] <= right) right = Math.max(right, range[1]); else { total += right - left; [left, right] = range; } }
    if (ranges.length) total += right - left;
    return [day, Math.ceil(total / 60_000)];
  }));
}
export async function adjustedAvailability(availability) {
  let ownerRows;
  try {
    ownerRows = await db()('/rest/v1/calendar_members?role=eq.owner&select=user_id');
  } catch (error) {
    console.error('Google Calendar owner lookup failed', error.name, error.status ?? '');
    return {availability, warning: 'Google Calendar blocking could not be applied; baseline availability is shown.'};
  }
  const ownerId = ownerRows[0]?.user_id;
  if (!ownerId || !availability.length) return {availability};
  let token;
  try { token = await accessToken(ownerId); } catch { return {availability}; }
  if (!token) return {availability};
  const start = availability[0].day, end = availability[availability.length - 1].day;
  const [sy, sm, sd] = start.split('-').map(Number), [ey, em, ed] = end.split('-').map(Number);
  const timeMin = new Date(Date.UTC(sy, sm - 1, sd, 3, 30)).toISOString();
  const timeMax = new Date(Date.UTC(ey, em - 1, ed + 1, 3, 30)).toISOString();
  let events, overrideRows;
  try { [events, overrideRows] = await Promise.all([
    listEvents(token, timeMin, timeMax),
    db()('/rest/v1/google_calendar_event_overrides?select=event_id,event_date&owner_id=eq.' + ownerId + '&event_date=gte.' + start + '&event_date=lte.' + end)
  ]); } catch { return {availability}; }
  const overrides = new Set(overrideRows.map(row => row.event_id + ':' + row.event_date));
  const busy = busyMinutes(events, overrides, start, end);
  return {availability: availability.map(row => ({...row, minutes: Math.max(0, row.minutes - (busy.get(row.day) ?? 0))}))};
}
export async function revokeGoogleAccess(ownerId) {
  const token = await accessToken(ownerId);
  if (token) await api('https://oauth2.googleapis.com/revoke', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({token}).toString()});
}
export async function visibleEvents(ownerId, startDay, endDay) {
  const token = await accessToken(ownerId);
  if (!token) return {connected: false, events: []};
  const [sy, sm, sd] = startDay.split('-').map(Number), [ey, em, ed] = endDay.split('-').map(Number);
  const result = await listEvents(token, new Date(Date.UTC(sy, sm - 1, sd, 3, 30)).toISOString(), new Date(Date.UTC(ey, em - 1, ed + 1, 3, 30)).toISOString());
  const rows = await db()('/rest/v1/google_calendar_event_overrides?select=event_id,event_date,overridden&owner_id=eq.' + ownerId + '&event_date=gte.' + startDay + '&event_date=lte.' + endDay);
  const overrides = new Set(rows.filter(row => row.overridden).map(row => row.event_id + ':' + row.event_date));
  const visible = [];
  for (const event of result) {
    if (event.status === 'cancelled') continue;
    const [begin, finish] = eventRange(event);
    if (!Number.isFinite(begin) || !Number.isFinite(finish) || finish <= begin) continue;
    let day = dayKey(new Date(begin)), lastDay = dayKey(new Date(finish - 1));
    while (day <= lastDay) {
      if (day >= startDay && day <= endDay) visible.push({id: event.id, date: day,
        title: event.summary || '(No title)', start: event.start.dateTime || event.start.date,
        end: event.end.dateTime || event.end.date, allDay: !!event.start.date,
        overridden: overrides.has(event.id + ':' + day)});
      const next = new Date(day + 'T00:00:00Z'); next.setUTCDate(next.getUTCDate() + 1); day = next.toISOString().slice(0, 10);
    }
  }
  return {connected: true, events: visible};
}
