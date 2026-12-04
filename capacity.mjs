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
  const details = new Map();
  const ordered = [...accepted].sort((a, b) =>
    a.deadline.localeCompare(b.deadline) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
  );
  let index = 0;
  let boundary = 0;
  let eligible = 0;
  let committed = 0;
  for (const task of ordered) {
    const effort = task.remaining_minutes ?? task.accepted_minutes;
    while (boundary < days.length && days[boundary].day <= task.deadline) {
      eligible += days[boundary++].remaining;
    }
    const available = eligible - committed;
    let remaining = effort;
    const allocations = [];
    while (remaining > 0 && index < boundary) {
      const day = days[index];
      const allocated = Math.min(day.remaining, remaining);
      remaining -= allocated;
      day.remaining -= allocated;
      if (allocated > 0) allocations.push({day: day.day, minutes: allocated});
      if (day.remaining === 0) index++;
    }
    committed += effort - remaining;
    shortfalls.set(task.id, remaining);
    details.set(task.id, {required: effort, available, shortfall: remaining, allocations});
  }
  return {days, shortfalls, details};
}

export function projectRequest(days, deadline, required) {
  const available = days.reduce((sum, day) => sum + (day.day <= deadline ? day.remaining : 0), 0);
  return {required, available, shortfall: Math.max(required - available, 0)};
}

export function describeFeasibility({required, available, shortfall}) {
  return (shortfall ? 'At risk' : 'Fits by deadline') + ' · ' +
    formatEffort(required) + ' required · ' + formatEffort(available) + ' available · ' +
    formatEffort(shortfall) + ' shortfall';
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
