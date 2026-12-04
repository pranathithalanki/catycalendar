export default {
  fetch(request) {
    const headers = {'Cache-Control': 'no-store'};
    if (request.method !== 'GET') {
      return Response.json({error: 'Method not allowed'}, {
        status: 405, headers: {...headers, Allow: 'GET'}
      });
    }

    const projectUrl = process.env.SUPABASE_URL?.trim().replace(/\/$/, '');
    const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim();
    if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(projectUrl ?? '') ||
        !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey ?? '')) {
      return Response.json({error: 'Supabase connection is not configured.'}, {status: 503, headers});
    }
    return Response.json({projectUrl, publishableKey}, {headers});
  }
};
