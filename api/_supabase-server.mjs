export function setting(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

export async function api(url, options) {
  const response = await fetch(url, {...options, redirect: 'error', signal: AbortSignal.timeout(6000)});
  if (!response.ok) {
    throw Object.assign(new Error(new URL(url).hostname + ' returned HTTP ' + response.status), {status: response.status});
  }
  const body = await response.text();
  return body ? JSON.parse(body) : null;
}

export function database() {
  const project = new URL(setting('SUPABASE_URL'));
  if (project.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/.test(project.host)) {
    throw new Error('Invalid Supabase project URL.');
  }
  const secret = setting('CATY_SUPABASE_SECRET');
  const headers = {apikey: secret, 'Content-Type': 'application/json'};
  if (secret.startsWith('eyJ')) headers.Authorization = 'Bearer ' + secret;
  return (path, {method = 'GET', body, headers: extraHeaders = {}} = {}) => api(new URL(path, project), {
    method, headers: {...headers, ...extraHeaders}, body: body === undefined ? undefined : JSON.stringify(body)
  });
}

export function rpc(db, name, body = {}) {
  return db('/rest/v1/rpc/' + name, {method: 'POST', body});
}
