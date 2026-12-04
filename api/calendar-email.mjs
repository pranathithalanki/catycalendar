import {createHash, timingSafeEqual} from 'node:crypto';
import {api, database, rpc, setting} from './_supabase-server.mjs';
import {addDays, describeFeasibility, formatEffort, planCapacity, remainingBetween, todayInCalendar, weekStart} from '../capacity.mjs';

async function ownerAccess(authorization) {
  if (!/^Bearer [A-Za-z0-9_.-]{1,8192}$/.test(authorization)) return 401;
  const project = new URL(setting('SUPABASE_URL'));
  const headers = {apikey: setting('SUPABASE_PUBLISHABLE_KEY'), Authorization: authorization};
  try {
    const user = await api(new URL('/auth/v1/user', project), {headers});
    if (!user.email_confirmed_at || (user.banned_until && Date.parse(user.banned_until) > Date.now())) return 403;
    const params = new URLSearchParams({select: 'role', user_id: 'eq.' + user.id});
    const [member] = await api(new URL('/rest/v1/calendar_members?' + params, project), {headers});
    return member?.role === 'owner' ? 200 : 403;
  } catch (error) {
    if ([401, 403].includes(error.status)) return 401;
    throw error;
  }
}

function schedulerAccess(authorization) {
  const token = process.env.CATY_EMAIL_CRON_SECRET?.trim();
  if (!token || token.length < 32 || authorization.length > 1024) return false;
  const expected = Buffer.from('Bearer ' + token);
  const provided = Buffer.from(authorization);
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

function emailAddress(value) {
  const address = value.trim().toLowerCase();
  if (!/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(address)) throw new Error('Invalid email recipient configuration.');
  return address;
}

export function summarize(snapshot, today, weeklyCommitment) {
  const {availability, accepted} = snapshot;
  const start = weekStart(today);
  const end = addDays(start, 6);
  const week = availability.filter(({day}) => day >= start && day <= end);
  const total = week.reduce((sum, row) => sum + row.minutes, 0);
  const future = week.filter(({day}) => day >= today).reduce((sum, row) => sum + row.minutes, 0);
  const {days, details} = planCapacity(availability, accepted, today);
  const remaining = remainingBetween(days, start, end);
  const byDay = new Map(week.map(row => [row.day, row]));
  const daily = Array.from({length: 7}, (_, index) => {
    const day = addDays(start, index);
    const row = byDay.get(day);
    if (!row) return day + '  No availability configured';
    return day + '  ' + formatEffort(row.minutes) + ' available (' + row.status + ')';
  });
  const upcoming = accepted.filter(task => task.deadline >= today && task.deadline <= end)
    .sort((a, b) => a.deadline.localeCompare(b.deadline))
    .map(task => task.deadline + '  ' + oneLine(task.task_text) + ' · ' +
      formatEffort(task.remaining_minutes) + ' remaining');
  const risks = deadlineRisks(accepted, details, task => task.task_text);
  if (week.length && total < weeklyCommitment) {
    risks['week-' + start] = 'Week of ' + start + ' has ' + formatEffort(total) +
      ' of availability against a ' + formatEffort(weeklyCommitment) + ' weekly commitment.';
  }
  return {start, risks, text: [
    'CatyCalendar availability for ' + start + ' through ' + end + ' (IST)', '',
    ...daily, '',
    'Total weekly availability  ' + formatEffort(total),
    'Committed this week  ' + formatEffort(future - remaining),
    'Remaining weekly capacity  ' + formatEffort(remaining), '',
    'Upcoming deadlines this week', ...(upcoming.length ? upcoming : ['No upcoming deadlines.'])
  ].join('\n')};
}

function oneLine(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function deadlineRisks(accepted, details, titleFor) {
  const risks = {};
  for (const task of accepted) {
    const title = titleFor(task);
    const feasibility = details.get(task.id);
    if (title && feasibility.shortfall > 0) {
      risks['task-' + task.id] = 'Due ' + task.deadline + ' — ' +
        oneLine(title) + ' — ' + formatEffort(feasibility.required) + ' remaining — ' +
        describeFeasibility(feasibility);
    }
  }
  return risks;
}

function weeklyDue(now) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', weekday: 'short', hour: 'numeric', hourCycle: 'h23'
  }).formatToParts(now);
  return parts.find(part => part.type === 'weekday').value === 'Mon' &&
    Number(parts.find(part => part.type === 'hour').value) >= 9;
}

const alertSubject = 'CatyCalendar capacity alert';

async function sendQueued(db, scope, recipient, accepts, limit) {
  const resendKey = setting('CATY_RESEND_API_KEY');
  let sent = 0;
  for (let i = 0; i < limit; i++) {
    const [mail] = await rpc(db, 'claim_calendar_email', {mail_scope: scope});
    if (!mail) break;
    // A queued message must still match the current recipient configuration.
    if (!Array.isArray(mail.payload.to) || mail.payload.to.length !== 1 || mail.payload.to[0] !== recipient ||
        mail.payload.cc?.length || mail.payload.bcc?.length || !accepts(mail.payload)) {
      await db('/rest/v1/calendar_email_queue?id=eq.' + mail.id, {method: 'PATCH', body: {payload: null}});
      continue;
    }
    await api('https://api.resend.com/emails', {
      method: 'POST',
      headers: {Authorization: 'Bearer ' + resendKey, 'Content-Type': 'application/json',
        'Idempotency-Key': 'catycalendar-' + mail.id},
      body: JSON.stringify(mail.payload)
    });
    await db('/rest/v1/calendar_email_queue?id=eq.' + mail.id, {
      method: 'PATCH', body: {sent_at: new Date().toISOString(), payload: null}
    });
    sent++;
  }
  return sent;
}

async function sendTeamAlerts(db, snapshot, from, ownerEmail, availabilityLink) {
  const allowed = new Set(snapshot.recipients ?? []);
  const recipients = [...new Set((process.env.CATY_DEADLINE_ALERT_RECIPIENTS ?? '').split(',')
    .filter(value => value.trim()).map(emailAddress))]
    .filter(address => address !== ownerEmail && allowed.has(address));
  if (!recipients.length) return;
  const shared = await rpc(db, 'calendar_workload_snapshot');
  const accepted = shared.tasks.filter(task => task.status === 'accepted');
  const {details} = planCapacity(shared.availability, accepted, todayInCalendar(new Date(shared.observed_at)));
  const sharedRisks = deadlineRisks(accepted, details, task => task.title);
  const currentLines = new Set(Object.values(sharedRisks));
  for (const recipient of recipients) {
    const scope = 'production-deadline-' + createHash('sha256').update(recipient).digest('hex');
    await rpc(db, 'queue_calendar_email', {
      mail_scope: scope, weekly_key: null, weekly_mail: null, observed: shared.observed_at,
      risks: sharedRisks, alert_mail: {from, to: [recipient], subject: alertSubject}, alert_links: availabilityLink
    });
    await sendQueued(db, scope, recipient, payload => {
      if (payload.subject !== alertSubject || typeof payload.text !== 'string') return false;
      const suffix = '\n\n' + availabilityLink;
      return payload.text.endsWith(suffix) &&
        payload.text.slice(0, -suffix.length).split('\n').every(line => currentLines.has(line));
    }, 1);
  }
}

async function runEmail(db, test) {
  const from = setting('CATY_EMAIL_FROM');
  const ownerEmail = emailAddress(setting('CATY_EMAIL_TO'));
  const production = process.env.VERCEL_ENV === 'production';
  const scope = test ? 'test' : production ? 'production' : 'preview';
  const site = new URL(setting('CATY_SITE_URL'));
  if (site.protocol !== 'https:' && !(site.protocol === 'http:' && site.hostname === 'localhost')) {
    throw new Error('Invalid CatyCalendar site URL.');
  }
  const availabilityLink = 'View detailed availability  ' + new URL('#shared-availability', site).href;
  const commitment = Number(process.env.CATY_WEEKLY_COMMITMENT_MINUTES ?? 600);
  if (!Number.isInteger(commitment) || commitment < 1 || commitment > 10080) throw new Error('Invalid weekly commitment.');

  const snapshot = await rpc(db, 'calendar_email_snapshot');
  const summary = summarize(snapshot, todayInCalendar(new Date(snapshot.observed_at)), commitment);
  const base = {from, to: [ownerEmail]};
  const weeklyEnabled = process.env.CATY_EMAIL_WEEKLY_SUMMARY === 'on';
  const weeklyMail = test || (weeklyEnabled && weeklyDue(new Date(snapshot.observed_at))) ? {
    ...base,
    subject: (test ? '[Test] ' : '') + 'CatyCalendar availability for the week of ' + summary.start,
    text: summary.text + '\n\n' + availabilityLink
  } : null;

  const risks = weeklyEnabled ? summary.risks :
    Object.fromEntries(Object.entries(summary.risks).filter(([key]) => key.startsWith('task-')));
  await rpc(db, 'queue_calendar_email', {
    mail_scope: scope, weekly_key: 'week-' + summary.start, weekly_mail: weeklyMail, observed: snapshot.observed_at,
    risks: test ? {} : risks, alert_mail: {...base, subject: alertSubject}, alert_links: availabilityLink
  });
  const sent = await sendQueued(db, scope, ownerEmail, payload =>
    test || weeklyEnabled || payload.subject === alertSubject, test ? 1 : 2);
  if (!test && production && process.env.CATY_DEADLINE_ALERT_MODE === 'team') {
    await sendTeamAlerts(db, snapshot, from, ownerEmail, availabilityLink);
  }
  return sent;
}

function reply(status, message, headers) {
  return Response.json({message}, {status, headers: {'Cache-Control': 'no-store', ...headers}});
}

export default {
  async fetch(request) {
    if (request.method !== 'GET' && request.method !== 'POST') {
      return reply(405, 'Method not allowed.', {Allow: 'GET, POST'});
    }
    const test = request.method === 'POST';
    const authorization = request.headers.get('Authorization') ?? '';
    if (test ? !/^Bearer [A-Za-z0-9_.-]{1,8192}$/.test(authorization) : !schedulerAccess(authorization)) {
      return reply(401, 'Authentication required.');
    }
    if (!test && process.env.CATY_EMAIL_AUTOMATION !== 'on') {
      return reply(503, 'Scheduled email is disabled.');
    }
    try {
      const db = database();
      if (test) {
        const status = await ownerAccess(authorization);
        if (status !== 200) return reply(status, status === 403 ? 'Only the calendar owner can send a test email.' : 'Sign in again to send a test email.');
      }
      const sent = await runEmail(db, test);
      if (!test) return reply(200, 'Scheduled email check completed.');
      if (!sent) return reply(429, 'A test was recently requested. Wait before trying again.');
      return reply(200, 'Test email sent to the configured owner address.');
    } catch (error) {
      // Log status and type only. Provider responses and message contents may include private data.
      console.error('Calendar email failed', error.name, error.status ?? '');
      return reply(503, 'Email could not be sent. Check the server configuration or try again later.');
    }
  }
};
