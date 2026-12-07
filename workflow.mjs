import {projectUrl, publishableKey} from './config.mjs';
import {addDays, formatEffort, planCapacity, remainingBetween, todayInCalendar, weekStart} from './capacity.mjs';
import {notifyDeadlineChange} from './email-notify.mjs';

const root = document.querySelector('#workflow');
const assignment = root.dataset.view === 'assignment';
const status = element('p');
status.setAttribute('role', 'status');
const content = element('div');
root.append(status, content);

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function link(text, href) {
  const node = element('a', text);
  node.href = href;
  return node;
}

function field(form, label, name, properties) {
  const wrapper = element('label', label);
  const input = element(properties.type === 'textarea' ? 'textarea' : 'input');
  const {type, ...settings} = properties;
  if (input.tagName === 'INPUT') input.type = type;
  Object.assign(input, {name, required: true}, settings);
  wrapper.append(input);
  form.append(wrapper);
  return input;
}

function action(parent, label, callback, type = 'button') {
  const button = element('button', label);
  button.type = type;
  if (callback) button.addEventListener('click', () => perform(parent, callback));
  parent.append(button);
  return button;
}

async function perform(scope, operation) {
  const buttons = [...scope.querySelectorAll('button:not(:disabled)')];
  buttons.forEach(button => { button.disabled = true; });
  status.textContent = '';
  try {
    await operation();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
}

function result({data, error}) {
  if (error) throw error;
  return data;
}

async function allRows(query) {
  const rows = [];
  const pageSize = 500;
  for (let start = 0; ; start += pageSize) {
    const page = result(await query().range(start, start + pageSize - 1));
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

function showSignIn() {
  const form = element('form');
  const email = field(form, 'Email', 'email', {type: 'email', autocomplete: 'username'});
  const password = field(form, 'Password', 'password', {type: 'password', autocomplete: 'current-password'});
  action(form, 'Sign in', null, 'submit');
  form.onsubmit = event => {
    event.preventDefault();
    perform(form, async () => {
      await client.auth.signInWithPassword({email: email.value.trim(), password: password.value}).then(result);
      await refresh();
    });
  };
  content.append(form);
}

function taskForm() {
  const form = element('form');
  const description = field(form, 'Task description', 'description', {type: 'textarea', maxLength: 500});
  const effort = field(form, 'Estimated effort (minutes)', 'effort', {type: 'number', min: 1, max: 60000, step: 1});
  const deadline = field(form, 'Deadline', 'deadline', {type: 'date', min: todayInCalendar()});
  let submission;
  action(form, assignment ? 'Submit request' : 'Add task', null, 'submit');
  form.onsubmit = event => {
    event.preventDefault();
    perform(form, async () => {
      const payload = {
        task_description: description.value.trim(),
        effort_minutes: effort.valueAsNumber,
        due_day: deadline.value
      };
      if (!payload.task_description) throw new Error('Enter a task description.');
      const signature = JSON.stringify(payload);
      if (submission?.signature !== signature) submission = {signature, id: crypto.randomUUID()};
      await client.rpc('calendar_submit_task', {...payload, task_id: submission.id}).then(result);
      form.reset();
      submission = undefined;
      status.textContent = assignment ? 'Request submitted.' : 'Task added.';
      if (!assignment) await refresh();
    });
  };
  return form;
}

function availabilityForm(availability) {
  const form = element('form');
  const date = field(form, 'Date', 'date', {type: 'date', value: selectedDay || todayInCalendar()});
  const minutes = field(form, 'Available minutes', 'minutes', {type: 'number', min: 0, max: 1440, step: 1});
  const setMinutes = () => {
    selectedDay = date.value;
    minutes.value = availability.find(({day}) => day === date.value)?.minutes ?? 0;
  };
  date.onchange = setMinutes;
  setMinutes();
  form.id = 'edit-availability';
  action(form, 'Save availability', null, 'submit');
  form.onsubmit = event => {
    event.preventDefault();
    perform(form, async () => {
      await client.from('calendar_availability').upsert({day: date.value, minutes: minutes.valueAsNumber}).then(result);
      await notifyDeadlineChange(client);
      status.textContent = 'Availability updated.';
      await refresh();
    });
  };
  return form;
}

function taskCard(task) {
  const card = element('article');
  card.append(element('p', task.description), element('p', task.submitter_email + ' · Due ' + task.deadline));
  return card;
}

async function review(task, decision, effort) {
  await client.rpc('calendar_review_task', {
    task_id: task.id, decision, effort_minutes: effort ?? null
  }).then(result);
  await notifyDeadlineChange(client);
  status.textContent = 'Task ' + decision + '.';
  await refresh();
}

function dashboard(availability, tasks) {
  const today = todayInCalendar();
  const start = weekStart(today);
  const accepted = tasks.filter(task => task.status === 'accepted');
  const pending = tasks.filter(task => task.status === 'pending');
  const {days, shortfalls} = planCapacity(availability, accepted, today);
  const remaining = remainingBetween(days, start, addDays(start, 6));
  const requested = pending.reduce((sum, task) => sum + task.requested_minutes, 0);
  content.append(
    element('h3', 'Availability'),
    element('p', formatEffort(remaining) + ' remaining this week'),
    availabilityForm(availability),
    element('h3', 'Pending requests (' + pending.length + ')'),
    element('p', formatEffort(requested) + ' requested effort'),
  );
  for (const task of pending) {
    const card = taskCard(task);
    const form = element('form');
    const effort = field(form, 'Effort to accept (minutes)', 'effort', {
      type: 'number', min: 1, max: 60000, step: 1, value: task.requested_minutes
    });
    const feasibility = element('p');
    function preview() {
      const free = remainingBetween(days, today, task.deadline);
      const shortfall = Math.max(0, effort.valueAsNumber - free);
      feasibility.textContent = !effort.validity.valid ? '' : shortfall === 0
        ? 'Fits by deadline with current commitments.'
        : formatEffort(shortfall) + ' over available time by deadline.';
    }
    effort.oninput = preview;
    preview();
    form.append(feasibility);
    const actions = element('div');
    actions.className = 'actions';
    action(actions, 'Accept', null, 'submit');
    action(actions, 'Decline', () => review(task, 'declined'));
    form.append(actions);
    form.onsubmit = event => {
      event.preventDefault();
      perform(form, () => review(task, 'accepted', effort.valueAsNumber));
    };
    card.append(form);
    content.append(card);
  }
  content.append(element('h3', 'Accepted tasks (' + accepted.length + ')'));
  if (!accepted.length) content.append(element('p', 'No active commitments.'));
  for (const task of accepted) {
    const card = taskCard(task);
    const shortfall = shortfalls.get(task.id);
    card.append(element('p', formatEffort(task.accepted_minutes) + ' · ' +
      (shortfall ? formatEffort(shortfall) + ' over available time by deadline' : 'Fits by deadline')));
    action(card, 'Mark complete', () => review(task, 'completed'));
    content.append(card);
  }
  content.append(element('h3', 'Add a task manually'), taskForm());
}

let client;
let selectedDay;
let refreshVersion = 0;
async function refresh() {
  const version = ++refreshVersion;
  const {session} = result(await client.auth.getSession());
  if (version !== refreshVersion) return;
  if (!session) {
    content.replaceChildren();
    window.catyAvailability = null;
    window.dispatchEvent(new Event('caty-availability'));
    showSignIn();
    return;
  }
  const membership = result(await client.from('calendar_members').select('role').eq('user_id', session.user.id).maybeSingle());
  let data;
  if (!assignment && membership?.role === 'owner') {
    data = await Promise.all([
      allRows(() => client.from('calendar_availability').select('day,minutes').order('day')),
      allRows(() => client.from('calendar_tasks').select('*').in('status', ['pending', 'accepted']).order('created_at').order('id'))
    ]);
  }
  if (version !== refreshVersion) return;
  content.replaceChildren(element('p', session.user.email));
  const actions = element('div');
  actions.className = 'actions';
  action(actions, 'Sign out', async () => {
    ++refreshVersion;
    content.replaceChildren();
    window.catyAvailability = null;
    window.dispatchEvent(new Event('caty-availability'));
    await client.auth.signOut({scope: 'local'}).then(result);
    await refresh();
  });
  content.append(actions);
  if (!membership) {
    content.append(element('p', 'This account has no access to task assignments.'));
  } else if (data) {
    action(actions, 'Refresh', refresh);
    window.catyAvailability = new Map(data[0].map(({day, minutes}) => [day, minutes]));
    window.dispatchEvent(new Event('caty-availability'));
    dashboard(...data);
  } else if (!assignment) {
    content.append(link('Assign a task', 'assign.html'));
  } else if (membership.role === 'owner') {
    content.append(link('Open the owner dashboard', 'index.html#workflow'));
  } else {
    content.append(taskForm());
  }
}

window.addEventListener('caty-select-day', event => {
  const field = document.querySelector('#edit-availability input[type="date"]');
  if (!field) return;
  field.value = event.detail;
  field.dispatchEvent(new Event('change'));
});

if (!projectUrl || !publishableKey) {
  status.textContent = 'Task assignments are available after the database is configured.';
} else if (!window.supabase) {
  status.textContent = 'The sign-in service could not load. Reload the page to retry.';
} else {
  client = window.supabase.createClient(projectUrl, publishableKey);
  client.auth.onAuthStateChange(event => {
    if (event === 'SIGNED_OUT' || event === 'INITIAL_SESSION') {
      setTimeout(() => refresh().catch(error => { status.textContent = error.message; }), 0);
    }
  });
}
