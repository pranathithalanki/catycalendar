import {createHmac} from 'node:crypto';
import {isIP} from 'node:net';
import {planCapacity, projectRequest, todayInCalendar, weekStart} from '../capacity.mjs';
import {database, rpc, setting} from './_supabase-server.mjs';
import {adjustedAvailability} from './_google-calendar.mjs';

function reply(status, data, headers = {}) {
  return Response.json(data, {status, headers: {'Cache-Control': 'no-store', ...headers}});
}

function schedule(snapshot) {
  const today = todayInCalendar(new Date(snapshot.observed_at));
  const accepted = snapshot.tasks.filter(task => task.status === 'accepted');
  return planCapacity(snapshot.availability, accepted, today);
}

export function publicWorkload(snapshot) {
  const plan = schedule(snapshot);
  const remaining = new Map(plan.days.map(day => [day.day, day.remaining]));
  const weeks = new Map();
  const days = snapshot.availability.map(({day, minutes, status}) => {
    const free = remaining.get(day) ?? 0;
    const week = weekStart(day);
    weeks.set(week, (weeks.get(week) ?? 0) + free);
    return {date: day, available_minutes: minutes, status, free, allocated: remaining.has(day) ? minutes - free : 0};
  });
  const tasks = snapshot.tasks.filter(task => task.title).map(task => {
    const detail = plan.details.get(task.id);
    return {
      id: task.id, title: task.title, deadline: task.deadline, status: task.status,
      estimated: task.estimated_minutes, remaining: task.remaining_minutes,
      feasibility: detail && {required: detail.required, available: detail.available, shortfall: detail.shortfall},
      allocations: detail?.allocations ?? []
    };
  });
  return {today: todayInCalendar(new Date(snapshot.observed_at)), days, tasks,
    weeks: [...weeks].map(([week_start, remaining_minutes]) => ({week_start, remaining_minutes}))};
}

async function readSubmission(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '') || !request.body) {
    return {status: 415, message: 'Send a JSON request.'};
  }
  const reader = request.body.getReader();
  const buffer = new Uint8Array(4096);
  let size = 0;
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    if (size + value.byteLength > buffer.length) {
      await reader.cancel();
      return {status: 413, message: 'The request is too large.'};
    }
    buffer.set(value, size);
    size += value.byteLength;
  }
  try {
    const data = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(buffer.subarray(0, size)));
    const {submissionId, description, hours, minutes, deadline, name} = data ?? {};
    const total = hours * 60 + minutes;
    const date = typeof deadline === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(deadline)
      ? new Date(deadline + 'T00:00:00Z') : null;
    if (date && !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === deadline &&
        typeof submissionId === 'string' && submissionId.length === 36 &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(submissionId) &&
        Number.isInteger(hours) && hours >= 0 && Number.isInteger(minutes) && minutes >= 0 && minutes < 60 &&
        total >= 1 && total <= 60000 && typeof description === 'string' && description.trim().length >= 1 &&
        description.trim().length <= 160 && !description.includes('\0') &&
        typeof name === 'string' && name.trim().length >= 1 &&
        name.trim().length <= 100 && !name.includes('\0')) {
      return {payload: {submission_id: submissionId, description: description.trim(),
        effort_minutes: total, due_date: deadline, sender_name: name.trim()}};
    }
  } catch {
    // Invalid input is reported without echoing the submitted content.
  }
  return {status: 400, message: 'Check the name, description, effort and deadline.'};
}

export default {
  async fetch(request) {
    if (request.method !== 'GET' && request.method !== 'POST') {
      return reply(405, {message: 'Method not allowed.'}, {Allow: 'GET, POST'});
    }
    try {
      if (request.method === 'GET') {
        const snapshot = await rpc(database(), 'calendar_workload_snapshot');
        const calendar = await adjustedAvailability(snapshot.availability);
        snapshot.availability = calendar.availability;
        const result = publicWorkload(snapshot);
        if (calendar.warning) result.warning = calendar.warning;
        return reply(200, result);
      }
      const origin = request.headers.get('origin');
      if ((origin && origin !== new URL(request.url).origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
        return reply(403, {message: 'Submit requests from the CatyCalendar website.'});
      }
      const {payload, status, message} = await readSubmission(request);
      if (!payload) return reply(status, {message});
      const db = database();
      const forwarded = process.env.VERCEL === '1' ? request.headers.get('x-vercel-forwarded-for') : null;
      const source = forwarded && isIP(forwarded) ? forwarded : 'unknown';
      const sourceHash = createHmac('sha256', setting('CATY_SUPABASE_SECRET'))
        .update('caty-public-submission:' + source).digest('hex');
      const outcome = await rpc(db, 'submit_public_calendar_task', {...payload, source_hash: sourceHash});
      switch (outcome) {
        case 'received': {
          const snapshot = await rpc(db, 'calendar_workload_snapshot');
          const calendar = await adjustedAvailability(snapshot.availability);
          snapshot.availability = calendar.availability;
          const feasibility = projectRequest(schedule(snapshot).days, payload.due_date, payload.effort_minutes);
          return reply(200, {message: 'Request received for owner approval. New requests are pending.', feasibility,
            ...(calendar.warning ? {warning: calendar.warning} : {})});
        }
        case 'rate_limited': return reply(429, {message: 'The hourly request limit was reached. Try again later.'}, {'Retry-After': '3600'});
        case 'duplicate': return reply(409, {message: 'An identical request was already submitted recently.'});
        case 'unavailable': return reply(503, {message: 'Task requests are temporarily unavailable.'});
        case 'conflict': return reply(409, {message: 'This request could not be retried. Reload the page and try again.'});
        case 'invalid_request': return reply(400, {message: 'Check the name, description, effort and deadline.'});
        default: throw new Error('Unexpected submission result');
      }
    } catch (error) {
      console.error('Calendar workload failed', error.name, error.status ?? '');
      return reply(503, {message: 'The calendar service is temporarily unavailable. Try again.'});
    }
  }
};
