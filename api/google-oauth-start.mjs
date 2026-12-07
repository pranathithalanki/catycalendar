import {configuredRedirectUri, ownerAccess, stateToken} from './_google-calendar.mjs';
import {setting} from './_supabase-server.mjs';

export default {async fetch(request) {
  if (request.method !== 'POST') return Response.json({message: 'Method not allowed.'}, {status: 405, headers: {Allow: 'POST'}});
  try {
    const owner = await ownerAccess(request.headers.get('Authorization') ?? '');
    if (!owner) return Response.json({message: 'Sign in as the calendar owner.'}, {status: 401});
    const redirectUri = configuredRedirectUri();
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({client_id: setting('CATY_GOOGLE_CLIENT_ID'), redirect_uri: redirectUri,
      response_type: 'code', scope: 'https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/gmail.send',
      access_type: 'offline', prompt: 'consent', state: stateToken(owner.id)}).toString();
    return Response.json({url: url.href}, {headers: {'Cache-Control': 'no-store'}});
  } catch { return Response.json({message: 'Google Calendar connection is not configured.'}, {status: 503}); }
}};
