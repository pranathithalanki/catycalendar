import {describeFeasibility, formatEffort} from './capacity.mjs';

const taskList = document.querySelector('#public-workload');
const dayPanel = document.querySelector('#day-workload');

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function renderPublicWorkload(workload) {
  taskList.replaceChildren();
  if (!workload.tasks.length) {
    taskList.append(element('p', 'No shared tasks.'));
    return;
  }
  for (const task of workload.tasks) {
    const card = element('article');
    card.append(element('h3', task.title), element('p', 'Due ' + task.deadline + (task.status === 'accepted' ? ' · Accepted' : '')),
      element('p', formatEffort(task.estimated) + ' estimated · ' + formatEffort(task.remaining) + ' remaining'));
    const percent = task.status === 'completed' ? 100 :
      Math.floor(100 * Math.max(0, task.estimated - task.remaining) / task.estimated);
    const progress = element('progress');
    progress.max = 100;
    progress.value = percent;
    progress.setAttribute('aria-label', task.title + ' progress');
    card.append(progress, element('p', percent + '% complete'));
    const status = element('p', task.feasibility ? describeFeasibility(task.feasibility) : 'Completed');
    status.className = task.feasibility?.shortfall ? 'risk' : 'fits';
    card.append(status);
    taskList.append(card);
  }
}

function appendList(panel, title, entries, empty) {
  panel.append(element('h3', title));
  if (!entries.length) {
    panel.append(element('p', empty));
    return;
  }
  const list = element('ul');
  list.append(...entries.map(entry => element('li', entry)));
  panel.append(list);
}

export function renderPublicDay(workload, selected) {
  dayPanel.replaceChildren();
  if (!workload) return;
  const day = workload.days.find(row => row.date === selected);
  const scheduled = [];
  const deadlines = [];
  let sharedMinutes = 0;
  for (const task of workload.tasks) {
    const allocation = task.allocations.find(row => row.day === selected);
    if (allocation) {
      scheduled.push(task.title + ' · ' + formatEffort(allocation.minutes) + ' allocated · Due ' + task.deadline);
      sharedMinutes += allocation.minutes;
    }
    if (task.deadline === selected) deadlines.push(task.title + (task.status === 'completed' ? ' · Completed' : ''));
  }
  if (day) {
    dayPanel.append(element('p', formatEffort(day.available_minutes) + ' available · ' +
      formatEffort(day.allocated) + ' allocated · ' + formatEffort(day.free) + ' free'));
    if (day.allocated > sharedMinutes) {
      scheduled.push('Private work · ' + formatEffort(day.allocated - sharedMinutes));
    }
  } else {
    dayPanel.append(element('p', 'No working hours are published for this day.'));
  }
  appendList(dayPanel, 'Scheduled for this day', scheduled, 'No work scheduled.');
  appendList(dayPanel, 'Deadlines on this day', deadlines, 'No shared deadlines.');
}
