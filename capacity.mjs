const calendarDate = new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
});

export function todayInCalendar(now = new Date()) {
  const parts = Object.fromEntries(calendarDate.formatToParts(now).map(({type, value}) => [type, value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
}

export function addDays(day, count) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

export function weekStart(day) {
  const weekday = new Date(day + 'T00:00:00Z').getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

export function planCapacity(availability, accepted, today) {
  const days = availability
    .filter(({day}) => day >= today)
    .map(({day, minutes}) => ({day, remaining: minutes}))
    .sort((a, b) => a.day.localeCompare(b.day));
  const shortfalls = new Map();
  const ordered = [...accepted].sort((a, b) =>
    a.deadline.localeCompare(b.deadline) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
  );
  let index = 0;
  for (const task of ordered) {
    const effort = task.remaining_minutes ?? task.accepted_minutes;
    let remaining = effort;
    let byDeadline = 0;
    while (remaining && index < days.length) {
      const day = days[index];
      const allocated = Math.min(day.remaining, remaining);
      remaining -= allocated;
      day.remaining -= allocated;
      if (day.day <= task.deadline) byDeadline += allocated;
      if (day.remaining === 0) index++;
    }
    shortfalls.set(task.id, effort - byDeadline);
  }
  return {days, shortfalls};
}

export function remainingBetween(days, start, end) {
  return days.reduce((total, {day, remaining}) =>
    day >= start && day <= end ? total + remaining : total, 0);
}

export function formatEffort(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? (rest ? hours + 'h ' + rest + 'm' : hours + 'h') : rest + 'm';
}
