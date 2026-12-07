import {createHash, randomUUID, timingSafeEqual} from 'node:crypto';
import {api, database, rpc, setting} from './_supabase-server.mjs';
import {sendGmail} from './_gmail.mjs';
import {addDays, planCapacity, remainingBetween, todayInCalendar, weekStart} from '../capacity.mjs';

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
    if (!row) return '- ' + readableDate(day, false) + ': No availability added';
    return '- ' + readableDate(day, false) + ': ' + readableDuration(row.minutes) + ' available';
  });
  const upcoming = accepted.filter(task => task.deadline >= today && task.deadline <= end)
    .sort((a, b) => a.deadline.localeCompare(b.deadline))
    .map(task => '- ' + readableDate(task.deadline, false) + ': ' + oneLine(task.task_text) +
      ' (' + readableDuration(task.remaining_minutes) + ' remaining)');
  const riskItems = deadlineRiskItems(accepted, details, task => task.task_text);
  const risks = Object.fromEntries(riskItems.map(item => [item.key, deadlineAlertText(item)]));
  const attention = riskItems.map(item => '- ' + oneLine(item.title) + ' is due ' +
    readableDate(item.deadline) + '. ' + readableDuration(item.required) + ' of work remains, with ' +
    readableDuration(item.available) + ' currently available before the deadline. The schedule may need a review.');
  if (week.length && total < weeklyCommitment) {
    const message = 'This week has ' + readableDuration(total) + ' available, below the weekly goal of ' +
      readableDuration(weeklyCommitment) + '.';
    risks['week-' + start] = message;
    attention.push('- ' + message);
  }
  return {start, risks, text: [
    'Hi!', '',
    'Here is your CatyCalendar update for ' + readableDate(start) + ' through ' + readableDate(end) + ' (India time).', '',
    'Availability by day',
    ...daily, '',
    'Available time this week: ' + readableDuration(total),
    'Time already planned: ' + readableDuration(future - remaining),
    'Free time remaining this week: ' + readableDuration(remaining), '',
    'Work due this week', ...(upcoming.length ? upcoming : ['- No work is due this week.']), '',
    'Things to review', ...(attention.length ? attention : ['- Nothing needs your attention right now.']), '',
    'This update reflects the latest availability and accepted work.'
  ].join('\n')};
}

function oneLine(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function deadlineRiskItems(accepted, details, titleFor) {
  const items = [];
  for (const task of accepted) {
    const title = titleFor(task);
    const feasibility = details.get(task.id);
    if (title && feasibility.shortfall > 0) {
      items.push({key: 'task-' + task.id, title: oneLine(title), deadline: task.deadline,
        required: feasibility.required, available: feasibility.available});
    }
  }
  return items;
}

function deadlineAlertText({title, deadline, required, available}) {
  return 'Hi!\n\n' +
    'Just a heads-up: the current schedule does not show enough time for Pranathi to complete "' +
    title + '" by its deadline.\n\n' +
    "Here's the situation:\n" +
    '- Current deadline: ' + readableDate(deadline) + '\n' +
    '- Work remaining: ' + readableDuration(required) + '\n' +
    '- Time currently available: ' + readableDuration(available) + '\n\n' +
    'With the current schedule, the task may not be completed on time.\n\n' +
    'Could you please review the deadline and discuss a revised timeline with Pranathi if needed?';
}

function deadlineSubject(accepted, risks, titleFor) {
  const taskIds = Object.keys(risks).map(key => key.slice('task-'.length));
  if (taskIds.length !== 1) return 'We may need to review some deadlines';
  const task = accepted.find(item => String(item.id) === taskIds[0]);
  return task ? "We may need to adjust " + oneLine(titleFor(task)) + "'s deadline" : 'We may need to review a deadline';
}

function isDeadlineSubject(subject) {
  return typeof subject === 'string' && (subject === 'CatyCalendar capacity alert' ||
    subject === 'We may need to review some deadlines' ||
    subject === 'We may need to review a deadline' ||
    (subject.startsWith('We may need to adjust ') && subject.endsWith("'s deadline")));
}

function readableDuration(minutes) {
  if (!minutes) return '0 minutes';
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  const parts = [];
  if (hours) parts.push(hours + (hours === 1 ? ' hour' : ' hours'));
  if (remainder) parts.push(remainder + (remainder === 1 ? ' minute' : ' minutes'));
  return parts.join(' and ');
}

function readableDate(day, includeYear = true) {
  const formatted = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', ...(includeYear ? {year: 'numeric'} : {}), timeZone: 'UTC'
  }).format(new Date(day + 'T00:00:00Z'));
  return formatted.replace(/^(\p{L}+) /u, '$1, ');
}

async function processPendingEvaluations(db) {
  let processed = 0;
  for (let batch = 0; batch < 5; batch++) {
    const events = await rpc(db, 'claim_calendar_email_evaluation_events', {batch_size: 10});
    if (!events.length) break;
    for (const event of events) {
      try {
        await runEmail(db, 'evaluate', event.snapshot);
        await db('/rest/v1/calendar_email_evaluation_events?id=eq.' + encodeURIComponent(event.event_id) + '&processed_at=is.null', {
          method: 'PATCH', body: {processed_at: new Date().toISOString(), lease_until: null}
        });
        processed++;
      } catch (error) {
        // The claim lease expires and makes this event retryable. Keep processing
        // the remaining independently leased events in this batch.
        console.error('Calendar email event failed', error.name, error.status ?? '');
      }
    }
  }
  return processed;
}

async function sendQueued(db, scope, recipient, accepts, limit) {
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
    // Gmail has no provider idempotency key. Queue claims serialize attempts, but
    // a timeout after Gmail accepts a message can still make a later retry duplicate it.
    await sendGmail(mail.payload);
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
  const riskItems = deadlineRiskItems(accepted, details, task => task.title);
  const sharedRisks = Object.fromEntries(riskItems.map(item => [item.key, deadlineAlertText(item)]));
  const currentLines = new Set(Object.values(sharedRisks).flatMap(value => value.split('\n').filter(Boolean)));
  const subject = deadlineSubject(accepted, sharedRisks, task => task.title);
  for (const recipient of recipients) {
    const scope = 'production-deadline-' + createHash('sha256').update(recipient).digest('hex');
    await rpc(db, 'queue_calendar_email', {
      mail_scope: scope, weekly_key: null, weekly_mail: null, observed: shared.observed_at,
      risks: sharedRisks, alert_mail: {from, to: [recipient], subject}, alert_links: availabilityLink
    });
    await sendQueued(db, scope, recipient, payload => {
      if (!isDeadlineSubject(payload.subject) || typeof payload.text !== 'string') return false;
      const suffix = '\n\n' + availabilityLink;
      return payload.text.endsWith(suffix) &&
        payload.text.slice(0, -suffix.length).split('\n').filter(Boolean).every(line => currentLines.has(line));
    }, 1);
  }
}

async function runEmail(db, mode, eventSnapshot = null) {
  const ownerEmail = emailAddress(setting('CATY_EMAIL_TO'));
  const production = process.env.VERCEL_ENV === 'production';
  const scope = mode === 'test' ? 'test' : production ? 'production' : 'preview';
  const site = new URL(setting('CATY_SITE_URL'));
  if (site.protocol !== 'https:' && !(site.protocol === 'http:' && site.hostname === 'localhost')) {
    throw new Error('Invalid CatyCalendar site URL.');
  }
  const availabilityUrl = new URL('#shared-availability', site).href;
  const availabilityLink = "View Pranathi's availability: " + availabilityUrl + '\n\nThank you!\n- CatyCalendar';
  const summaryLink = 'View your detailed availability: ' + availabilityUrl;
  const commitment = Number(process.env.CATY_WEEKLY_COMMITMENT_MINUTES ?? 600);
  if (!Number.isInteger(commitment) || commitment < 1 || commitment > 10080) throw new Error('Invalid weekly commitment.');

  if (mode === 'retry') await processPendingEvaluations(db);
  const snapshot = eventSnapshot ?? await rpc(db, 'calendar_email_snapshot');
  if (mode === 'retry') {
    let sent = await sendQueued(db, scope, ownerEmail, () => true, 10);
    if (production && process.env.CATY_DEADLINE_ALERT_MODE === 'team') {
      const allowed = new Set(snapshot.recipients ?? []);
      const recipients = [...new Set((process.env.CATY_DEADLINE_ALERT_RECIPIENTS ?? '').split(',')
        .filter(value => value.trim()).map(emailAddress))]
        .filter(address => address !== ownerEmail && allowed.has(address));
      for (const recipient of recipients) {
        const teamScope = 'production-deadline-' + createHash('sha256').update(recipient).digest('hex');
        sent += await sendQueued(db, teamScope, recipient, payload => isDeadlineSubject(payload.subject), 10);
      }
    }
    return sent;
  }
  const summary = summarize(snapshot, todayInCalendar(new Date(snapshot.observed_at)), commitment);
  const base = {to: [ownerEmail]};
  const weeklyText = mode === 'test'
    ? summary.text.replace(/^Hi!\n\n/, 'Hi!\n\nThis is a test email showing your current weekly update.\n\n')
    : summary.text;
  const weeklyMail = mode === 'test' || mode === 'weekly' ? {
    ...base,
    subject: (mode === 'test' ? '[Test] Your CatyCalendar weekly update: ' : 'Your CatyCalendar week: ') + readableDate(summary.start),
    text: weeklyText + '\n\n' + summaryLink + '\n\nThank you!\n- CatyCalendar'
  } : null;

  const risks = mode === 'evaluate' ? Object.fromEntries(Object.entries(summary.risks).filter(([key]) => key.startsWith('task-'))) : null;
  const subject = deadlineSubject(snapshot.accepted, risks ?? {}, task => task.task_text);
  await rpc(db, 'queue_calendar_email', {
    mail_scope: scope, weekly_key: mode === 'test' ? 'test-' + randomUUID() : 'week-' + summary.start,
    weekly_mail: weeklyMail, observed: snapshot.observed_at,
    risks, alert_mail: {...base, subject}, alert_links: availabilityLink
  });
  const sent = await sendQueued(db, scope, ownerEmail, payload =>
    mode === 'test' || mode === 'weekly' ? true : isDeadlineSubject(payload.subject), mode === 'test' ? 1 : 10);
  if (mode === 'evaluate' && production && process.env.CATY_DEADLINE_ALERT_MODE === 'team') {
    await sendTeamAlerts(db, snapshot, '', ownerEmail, availabilityLink);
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
      let mode = 'retry';
      if (test) {
        const status = await ownerAccess(authorization);
        if (status !== 200) return reply(status, status === 403 ? 'Only the calendar owner can send a test email.' : 'Sign in again to send a test email.');
        let action = 'test';
        try { action = (await request.json()).action ?? action; } catch {}
        if (!['test', 'event'].includes(action)) return reply(400, 'Invalid email action.');
        if (action === 'event' && process.env.CATY_EMAIL_AUTOMATION !== 'on') return reply(503, 'Email automation is disabled.');
        mode = action;
      } else if (new URL(request.url).searchParams.get('weekly') === '1') {
        mode = 'weekly';
      }
      const sent = mode === 'event' ? await processPendingEvaluations(db) : await runEmail(db, mode);
      if (!test) return reply(200, mode === 'weekly' ? 'Monday summary check completed.' : 'Queued email retry check completed.');
      if (mode === 'event') return reply(200, 'Deadline alert check completed.');
      if (!sent) return reply(429, 'A test was recently requested. Wait before trying again.');
      return reply(200, 'Test email sent to the configured owner address.');
    } catch (error) {
      // Log status and type only. Provider responses and message contents may include private data.
      console.error('Calendar email failed', error.name, error.status ?? '');
      return reply(503, 'Email could not be sent. Check the server configuration or try again later.');
    }
  }
};
