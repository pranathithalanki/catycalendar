import {addDays, formatEffort, planCapacity, todayInCalendar, weekStart} from '../capacity.mjs';

function setting(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error('Set ' + name + '.');
  return value;
}

async function api(url, options) {
  const response = await fetch(url, {...options, signal: AbortSignal.timeout(20000)});
  if (!response.ok) throw new Error(new URL(url).hostname + ' returned HTTP ' + response.status);
  const body = await response.text();
  return body ? JSON.parse(body) : null;
}

async function main() {
  const database = new URL('/rest/v1/', setting('CATY_SUPABASE_URL'));
  const secret = setting('CATY_SUPABASE_SECRET');
  const headers = {apikey: secret, 'Content-Type': 'application/json'};
  if (secret.startsWith('eyJ')) headers.Authorization = 'Bearer ' + secret;
  function databaseRequest(path, body, moreHeaders) {
    return api(new URL(path, database), {
      method: body ? 'POST' : 'GET',
      headers: {...headers, ...moreHeaders},
      body: body ? JSON.stringify(body) : undefined
    });
  }

  const today = todayInCalendar();
  const start = weekStart(today);
  const end = addDays(start, 6);
  const form = new URL('assign.html', setting('CATY_SITE_URL').replace(/\/?$/, '/'));
  const dryRun = process.argv.includes('--dry-run');
  if (!dryRun) {
    const sent = await databaseRequest('calendar_weekly_mail?select=week_start&week_start=eq.' + start);
    if (sent.length) {
      console.log('The availability email for ' + start + ' was already sent.');
      return;
    }
  }

  const {availability, accepted, recipients} = await databaseRequest('rpc/calendar_weekly_snapshot', {});
  const {days} = planCapacity(availability, accepted, today);
  const byDay = new Map(days.map(({day, remaining}) => [day, remaining]));
  const week = Array.from({length: 7}, (_, index) => addDays(start, index))
    .filter(day => day >= today)
    .map(day => day + '  ' + formatEffort(byDay.get(day) ?? 0));
  const message = [
    'Remaining CatyCalendar availability through ' + end,
    ...week,
    '',
    'To request a task, sign in with your authorized account: ' + form.href
  ].join('\n');
  if (dryRun) {
    console.log(message);
    console.log('Authorized recipients: ' + recipients.length);
    return;
  }
  if (!recipients.length) throw new Error('No confirmed teammate accounts are available to email.');

  const ownerEmail = setting('CATY_EMAIL_TO');
  await api('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + setting('CATY_RESEND_API_KEY'),
      'Content-Type': 'application/json',
      'Idempotency-Key': 'catycalendar-weekly-' + database.hostname + '-' + start
    },
    body: JSON.stringify({
      from: setting('CATY_EMAIL_FROM'),
      to: [ownerEmail],
      bcc: recipients.filter(email => email.toLowerCase() !== ownerEmail.toLowerCase()),
      subject: 'CatyCalendar availability for the week of ' + start,
      text: message
    })
  });
  await databaseRequest('calendar_weekly_mail', {week_start: start}, {Prefer: 'resolution=ignore-duplicates,return=minimal'});
  console.log('Sent availability email for ' + start + '.');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
