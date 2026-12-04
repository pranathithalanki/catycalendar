export default {
  fetch(request) {
    const headers = { 'Cache-Control': 'no-store' };
    if (request.method !== 'GET') {
      return Response.json({ error: 'Method not allowed' }, {
        status: 405,
        headers: { ...headers, Allow: 'GET' },
      });
    }

    return Response.json({ status: 'ok' }, { headers });
  },
};
