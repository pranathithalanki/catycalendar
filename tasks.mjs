import {formatEffort, planCapacity, remainingBetween, todayInCalendar, weekStart, addDays} from './capacity.mjs';

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function field(form, text, name, options) {
  const label = element('label', text);
  const {tag = 'input', ...properties} = options;
  const input = Object.assign(element(tag), {name, required: true}, properties);
  label.append(input);
  form.append(label);
  return input;
}

function result({data, error}) {
  if (error) throw error;
  return data;
}

export function mountTaskWorkspace(client, user, role, root, availability, selectedDate) {
  const message = element('p');
  message.setAttribute('role', 'status');
  root.append(message);
  root.hidden = role === 'viewer';
  let disposed = false;
  let busy = false;
  let tasks = [];
  let notes;
  const noteDrafts = new Map();
  let currentDate = selectedDate || todayInCalendar();
  const heading = element('h2', role === 'teammate' ? 'Assign a task' : 'Tasks and notes');

  function button(parent, label, callback) {
    const control = element('button', label);
    control.type = callback ? 'button' : 'submit';
    if (callback) control.onclick = () => run(callback);
    parent.append(control);
  }

  async function run(operation) {
    if (busy || disposed) return;
    busy = true;
    const buttons = [...root.querySelectorAll('button:not(:disabled)')];
    buttons.forEach(button => { button.disabled = true; });
    message.textContent = 'Working…';
    try {
      await operation();
    } catch (error) {
      if (!disposed) message.textContent = error.message || 'Could not complete the action. Try again.';
    } finally {
      buttons.forEach(button => { button.disabled = false; });
      busy = false;
    }
  }

  function taskForm() {
    const form = element('form');
    const description = field(form, 'Task description', 'description', {tag: 'textarea', maxLength: 160});
    const effort = field(form, 'Estimated minutes', 'effort', {type: 'number', min: 1, max: 60000, step: 1});
    const deadline = field(form, 'Deadline', 'deadline', {type: 'date', min: todayInCalendar()});
    button(form, role === 'teammate' ? 'Submit request' : 'Add task');
    let previous;
    form.onsubmit = event => {
      event.preventDefault();
      run(async () => {
        const payload = {
          description: description.value.trim(), effort_minutes: effort.valueAsNumber, due_date: deadline.value
        };
        const signature = JSON.stringify(payload);
        if (previous?.signature !== signature) previous = {signature, id: crypto.randomUUID()};
        result(await client.rpc('submit_calendar_task', {...payload, submission_id: previous.id}));
        previous = null;
        if (disposed) return;
        form.reset();
        if (role === 'owner') await refreshAfterWrite('Task added.');
        else message.textContent = 'Request submitted.';
      });
    };
    return form;
  }

  if (role === 'viewer') return {dispose() { root.replaceChildren(); }};
  root.append(heading);
  if (role === 'teammate') {
    root.append(taskForm());
    return {dispose() { disposed = true; root.replaceChildren(); root.hidden = true; }};
  }

  const assigned = element('div');
  const journalHeader = element('h3', 'Monthly checklist and notes');
  const journalActions = element('div');
  const checklist = element('div');
  const noteArea = element('div');
  root.append(element('h3', 'Add a task manually'), taskForm(), assigned, journalHeader, journalActions, checklist, noteArea);

  async function loadTasks() {
    const loaded = [];
    const size = 250;
    for (let offset = 0; ; offset += size) {
      const page = result(await client.from('tasks').select('*').order('id').range(offset, offset + size - 1));
      loaded.push(...page);
      if (page.length < size) break;
    }
    if (disposed) return;
    tasks = loaded;
    renderAssigned();
    renderChecklist();
  }

  async function refreshAfterWrite(confirmation) {
    try {
      await loadTasks();
      if (!disposed) message.textContent = confirmation;
    } catch {
      if (!disposed) message.textContent = confirmation + ' The list could not refresh. Use Refresh tasks and notes.';
    }
  }

  async function loadNotes() {
    const rows = result(await client.from('monthly_notes').select('month_start,note_text'));
    if (disposed) return;
    notes = new Map(rows.map(row => [row.month_start, row.note_text]));
    renderNote();
  }

  button(journalActions, 'Refresh tasks and notes', async () => {
    await Promise.all([loadTasks(), loadNotes()]);
    message.textContent = 'Tasks and notes refreshed.';
  });

  function renderAssigned() {
    const today = todayInCalendar();
    const start = weekStart(currentDate);
    const end = addDays(start, 6);
    const accepted = tasks.filter(task => task.assignment_status === 'accepted');
    const pending = tasks.filter(task => task.assignment_status === 'pending');
    const finished = tasks.filter(task => ['completed', 'declined'].includes(task.assignment_status));
    const {days, shortfalls} = planCapacity(availability(), accepted, today);
    const totalPending = pending.reduce((sum, task) => sum + task.requested_minutes, 0);
    assigned.replaceChildren(
      element('h3', 'Remaining weekly capacity'),
      element('p', start + ' to ' + end + ' · ' + formatEffort(remainingBetween(days, start, end)) + ' free'),
      element('h3', 'Pending requests (' + pending.length + ')'),
      element('p', formatEffort(totalPending) + ' requested effort')
    );
    for (const task of pending) renderTask(task, shortfalls);
    assigned.append(element('h3', 'Accepted tasks (' + accepted.length + ')'));
    for (const task of accepted) renderTask(task, shortfalls);
    if (finished.length) {
      assigned.append(element('h3', 'Completed and declined'));
      for (const task of finished) renderTask(task, shortfalls);
    }
  }

  function renderTask(task, shortfalls) {
    const card = element('article');
    card.append(element('strong', task.task_text), element('p', 'From ' + task.assigner_email + ' · Due ' + task.deadline));
    assigned.append(card);
    const status = task.assignment_status;
    if (status === 'declined' || status === 'completed') {
      card.append(element('p', status === 'declined' ? 'Declined' :
        'Completed · ' + formatEffort(task.estimated_minutes) + ' estimated · 0m remaining'));
      return;
    }

    const pending = status === 'pending';
    if (!pending) {
      card.append(element('p', formatEffort(task.estimated_minutes) + ' estimated · ' +
        formatEffort(task.remaining_minutes) + ' remaining'));
      const shortfall = shortfalls.get(task.id);
      card.append(element('p', shortfall ? 'Deadline at risk · ' + formatEffort(shortfall) + ' beyond available time' : 'Fits by deadline'));
    }

    const form = element('form');
    const effort = field(form, pending ? 'Estimate to accept (minutes)' : 'Remaining minutes', 'minutes', {
      type: 'number', step: 1, min: pending ? 1 : 0, max: 60000,
      value: pending ? task.requested_minutes : task.remaining_minutes
    });
    async function update(action, value = null) {
      const response = await client.rpc('update_calendar_task', {
        task_id: task.id, expected_revision: task.revision, action, effort_minutes: value
      });
      if (response.error?.code === '40001') {
        throw new Error('This task changed. Refresh tasks and notes before trying again.');
      }
      result(response);
      const confirmation = action === 'accept' ? 'Task accepted.' : action === 'decline' ? 'Task declined.' :
        value === 0 ? 'Task completed.' : 'Remaining effort saved.';
      await refreshAfterWrite(confirmation);
    }
    button(form, pending ? 'Accept' : 'Save remaining effort');
    form.onsubmit = event => {
      event.preventDefault();
      run(() => update(pending ? 'accept' : 'progress', effort.valueAsNumber));
    };
    if (pending) button(form, 'Decline', () => update('decline'));
    else button(form, 'Mark complete', () => update('progress', 0));
    card.append(form);
  }

  function renderChecklist() {
    const month = currentDate.slice(0, 7) + '-01';
    const list = tasks.filter(task => task.assignment_status === null && task.month_start === month)
      .sort((a, b) => Number(a.completed) - Number(b.completed) || Number(b.priority) - Number(a.priority)
        || a.created_at.localeCompare(b.created_at));
    checklist.replaceChildren();
    const form = element('form');
    const input = field(form, 'Checklist item', 'task', {maxLength: 160});
    button(form, 'Add checklist item');
    form.onsubmit = event => {
      event.preventDefault();
      run(async () => {
        const text = input.value.trim();
        if (!text) throw new Error('Enter a checklist item.');
        result(await client.from('tasks').insert({owner_id: user.id, month_start: month, task_text: text}));
        form.reset();
        await refreshAfterWrite('Checklist item added.');
      });
    };
    checklist.append(form);
    for (const task of list) {
      const item = element('article');
      item.append(element('p', task.task_text + (task.completed ? ' · Done' : '') + (task.priority ? ' · Priority' : '')));
      async function update(values, confirmation) {
        const query = client.from('tasks');
        const change = values ? query.update(values) : query.delete();
        result(await change.eq('id', task.id).is('assignment_status', null).select('id').single());
        await refreshAfterWrite(confirmation);
      }
      button(item, task.completed ? 'Reopen' : 'Complete', () => update({completed: !task.completed}, task.completed ? 'Checklist item reopened.' : 'Checklist item completed.'));
      button(item, task.priority ? 'Remove priority' : 'Mark priority', () => update({priority: !task.priority}, task.priority ? 'Priority removed.' : 'Priority marked.'));
      button(item, 'Delete', () => update(null, 'Checklist item deleted.'));
      checklist.append(item);
    }
  }

  function renderNote() {
    const month = currentDate.slice(0, 7) + '-01';
    journalHeader.textContent = 'Checklist and notes · ' + month.slice(0, 7);
    noteArea.replaceChildren();
    if (!notes) return;
    const form = element('form');
    const note = field(form, 'Monthly note', 'note', {
      tag: 'textarea', value: noteDrafts.get(month) ?? notes.get(month) ?? '', required: false
    });
    note.oninput = () => noteDrafts.set(month, note.value);
    button(form, 'Save note');
    form.onsubmit = event => {
      event.preventDefault();
      run(async () => {
        const previous = notes.get(month);
        const draft = note.value;
        const query = client.from('monthly_notes');
        const write = previous === undefined
          ? query.upsert({owner_id: user.id, month_start: month, note_text: draft}, {
              onConflict: 'owner_id,month_start', ignoreDuplicates: true
            })
          : query.update({note_text: draft}).eq('owner_id', user.id).eq('month_start', month).eq('note_text', previous);
        const row = result(await write.select('note_text').maybeSingle());
        if (!row) throw new Error('This note changed elsewhere. Refresh tasks and notes before saving your draft again.');
        if (disposed) return;
        notes.set(month, row.note_text);
        if (noteDrafts.get(month) === draft) noteDrafts.delete(month);
        message.textContent = 'Note saved.';
      });
    };
    noteArea.append(form);
  }

  void Promise.all([loadTasks(), loadNotes()]).catch(error => {
    if (!disposed) message.textContent = error.message;
  });
  return {
    dispose() {
      disposed = true;
      root.replaceChildren();
      root.hidden = true;
    },
    refreshCapacity: renderAssigned,
    selectDate(day) {
      const monthChanged = currentDate.slice(0, 7) !== day.slice(0, 7);
      currentDate = day;
      renderAssigned();
      if (monthChanged) {
        renderNote();
        renderChecklist();
      }
    }
  };
}
