import {configuredRedirectUri, encrypt, verifyState} from './_google-calendar.mjs';
import {api, database, setting} from './_supabase-server.mjs';

function redirect(message) {
  const site = new URL(setting('CATY_SITE_URL'));
  site.searchParams.set('google_calendar', message);
  return Response.redirect(site, 303);
}
export default {async fetch(request) {
  if (request.method !== 'GET') return new Response('Method not allowed.', {status: 405, headers: {Allow: 'GET'}});
  try {
    const url = new URL(request.url);
    if (url.searchParams.has('error')) return redirect('denied');
    const payload = verifyState(url.searchParams.get('state'));
    const code = url.searchParams.get('code');
    if (!payload || !code || code.length > 2048) return redirect('failed');
    const form = new URLSearchParams({code, client_id: setting('CATY_GOOGLE_CLIENT_ID'), client_secret: setting('CATY_GOOGLE_CLIENT_SECRET'), redirect_uri: configuredRedirectUri(), grant_type: 'authorization_code'});
    const tokens = await api('https://oauth2.googleapis.com/token', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: form.toString()});
    if (!tokens.refresh_token || !tokens.access_token || !Number.isFinite(tokens.expires_in)) return redirect('failed');
    const connection = {owner_id: payload.ownerId, refresh_token: encrypt(tokens.refresh_token), access_token: encrypt(tokens.access_token), expires_at: new Date(Date.now() + tokens.expires_in * 1000).toISOString(), connected_at: new Date().toISOString()};
    await database()('/rest/v1/google_calendar_connections?on_conflict=owner_id', {method: 'POST', body: connection, headers: {'Prefer': 'resolution=merge-duplicates'}});
    return redirect('connected');
  } catch (error) {
    console.error('Google Calendar OAuth failed', error.name, error.status ?? '');
    try { return redirect('failed'); } catch { return new Response('Google Calendar connection failed.', {status: 503}); }
  }
}};
