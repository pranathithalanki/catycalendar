import {describeFeasibility, projectRequest, formatEffort, planCapacity, remainingBetween, todayInCalendar, weekStart, addDays} from './capacity.mjs';
import {notifyDeadlineChange} from './email-notify.mjs';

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

function legacyJournal() {
  const checklist = [];
  const notes = [];
  try {
    const oldTasks = JSON.parse(localStorage.getItem('cozy:tasks'));
    const oldNotes = JSON.parse(localStorage.getItem('cozy:notes'));
    for (let index = 0; index < 6; index++) {
      const month = new Date(Date.UTC(2026, 11 + index, 1)).toISOString().slice(0, 10);
      const items = oldTasks?.[index];
      if (Array.isArray(items)) {
        for (const item of items) {
          if (typeof item?.text !== 'string' || !item.text.trim() || item.id == null) continue;
          checklist.push({
            month_start: month, legacy_id: String(item.id), task_text: item.text.trim(),
            completed: Boolean(item.done), priority: Boolean(item.flag ?? (item.p === 1))
          });
        }
      }
      const note = oldNotes?.[index];
      if (typeof note === 'string' && note) notes.push({month_start: month, note_text: note});
    }
  } catch {
    // Local storage may be unavailable in a restricted browser session.
  }
  return {checklist, notes};
}

function effortFields(form, label, initial = 0) {
  const group = element('fieldset');
  group.className = 'effort-fields';
  group.append(element('legend', label));
  const options = {type: 'number', min: 0, step: 1};
  const hours = field(group, 'Hours', 'hours', {...options, max: 1000, value: Math.floor(initial / 60)});
  const minutes = field(group, 'Minutes', 'minutes', {...options, max: 59, value: initial % 60});
  form.append(group);
  return minimum => {
    const effort = hours.valueAsNumber * 60 + minutes.valueAsNumber;
    if (!Number.isInteger(effort) || effort < minimum || effort > 60000) {
      throw new Error('Enter an effort between ' + (minimum ? '1 minute' : '0 minutes') + ' and 1,000 hours.');
    }
    return effort;
  };
}

export function mountTaskWorkspace(client, user, root, cafe, availability, selectedDate, refreshPublic) {
  const message = element('p');
  message.setAttribute('role', 'status');
  const cafeMessage = element('p');
  cafeMessage.setAttribute('role', 'status');
  let disposed = false;
  let busy = false;
  let taskLoad = 0;
  let polling = false;
  let tasks = [];
  let notes;
  const noteDrafts = new Map();
  let currentDate = selectedDate || todayInCalendar();
  let calendarDay = currentDate;
  let personalMonth = currentDate.slice(0, 7) + '-01';

  function button(parent, label, callback, status = message) {
    const control = element('button', label);
    control.type = callback ? 'button' : 'submit';
    if (callback) control.onclick = () => run(status, callback);
    parent.append(control);
    return control;
  }

  async function run(status, operation) {
    if (busy || disposed) return;
    busy = true;
    const sections = [root, cafe];
    const controls = sections.flatMap(section => [...section.querySelectorAll('button:not(:disabled), input[type="checkbox"]:not(:disabled)')]);
    controls.forEach(control => { control.disabled = true; });
    status.textContent = 'Working…';
    try {
      await operation();
    } catch (error) {
      if (!disposed) status.textContent = error.message || 'Could not complete the action. Try again.';
    } finally {
      controls.forEach(control => { control.disabled = false; });
      busy = false;
    }
  }

  function taskForm() {
    const form = element('form');
    const description = field(form, 'Task description', 'description', {tag: 'textarea', maxLength: 160});
    const effort = effortFields(form, 'Estimated effort');
    const deadline = field(form, 'Deadline', 'deadline', {type: 'date', min: todayInCalendar()});
    button(form, 'Add task');
    let previous;
    form.onsubmit = event => {
      event.preventDefault();
      run(message, async () => {
        const payload = {
          description: description.value.trim(), effort_minutes: effort(1), due_date: deadline.value
        };
        const signature = JSON.stringify(payload);
        if (previous?.signature !== signature) previous = {signature, id: crypto.randomUUID()};
        result(await client.rpc('submit_calendar_task', {...payload, submission_id: previous.id}));
        await notifyDeadlineChange(client);
        previous = null;
        if (disposed) return;
        form.reset();
        void refreshPublic();
        await refreshAfterWrite(message, 'Task added and accepted.');
      });
    };
    return form;
  }

  const assigned = element('div');
  const privateDay = document.querySelector('#private-day-workload');
  const capacity = element('p');
  const checklist = element('div');
  const noteArea = element('div');
  const workWeek = element('label', 'Select a date to view its week ');
  const workDate = Object.assign(element('input'), {type: 'date', value: currentDate});
  workWeek.append(workDate);
  workDate.onchange = () => {
    if (!workDate.value || !workDate.validity.valid) return;
    currentDate = workDate.value;
    renderSchedule();
  };

  root.append(element('h3', 'Manage work'), message, element('h3', 'Remaining weekly capacity'), workWeek, capacity,
    element('h3', 'Add a task'), taskForm(), assigned);
  button(root, 'Refresh tasks', async () => {
    await loadTasks(message);
    void refreshPublic();
    message.textContent = 'Tasks refreshed.';
  });

  const cafeHeader = element('div');
  cafeHeader.className = 'journalhead';
  const journalTitle = element('h3');
  const progress = element('small');
  cafeHeader.append(journalTitle, progress);
  const months = new Intl.DateTimeFormat('en', {month: 'long', year: 'numeric', timeZone: 'UTC'});
  cafe.append(cafeHeader, cafeMessage, checklist, noteArea);
  button(cafe, 'Refresh checklist and notes', async () => {
    await Promise.all([loadTasks(cafeMessage), loadNotes()]);
    cafeMessage.textContent = 'Checklist and notes refreshed.';
  }, cafeMessage);
  const journal = legacyJournal();
  if (journal.checklist.length || journal.notes.length) {
    const importButton = button(cafe, 'Import checklist and notes from this browser', async () => {
      result(await client.rpc('import_calendar_journal', journal));
      importButton.remove();
      await Promise.all([loadTasks(cafeMessage), loadNotes()]);
      cafeMessage.textContent = 'Journal imported.';
    }, cafeMessage);
  }

  async function loadTasks(status, onlyIfChanged = false) {
    const current = ++taskLoad;
    const loaded = [];
    const size = 250;
    for (let offset = 0; ; offset += size) {
      const page = result(await client.from('tasks').select('*').order('id').range(offset, offset + size - 1));
      loaded.push(...page);
      if (page.length < size) break;
    }
    if (disposed || current !== taskLoad) return;
    if (onlyIfChanged && (busy || root.contains(document.activeElement) || JSON.stringify(loaded) === JSON.stringify(tasks))) return;
    tasks = loaded;
    if (status !== cafeMessage) renderAssigned();
    if (status !== message) renderChecklist();
  }

  async function refreshAfterWrite(status, confirmation) {
    try {
      await loadTasks(status);
      if (!disposed) status.textContent = confirmation;
    } catch {
      if (!disposed) status.textContent = confirmation + ' The list could not refresh. Use the refresh button.';
    }
  }

  async function loadNotes() {
    const rows = result(await client.from('monthly_notes').select('month_start,note_text'));
    if (disposed) return;
    notes = new Map(rows.map(row => [row.month_start, row.note_text]));
    renderNote();
  }

  function renderSchedule() {
    const start = weekStart(currentDate);
    const end = addDays(start, 6);
    const accepted = tasks.filter(task => task.assignment_status === 'accepted');
    const plan = planCapacity(availability(), accepted, todayInCalendar());
    capacity.textContent = start + ' to ' + end + ' ? ' + formatEffort(remainingBetween(plan.days, start, end)) + ' free';
    privateDay.replaceChildren();
    for (const task of tasks) {
      if (task.public_title || !['accepted', 'completed'].includes(task.assignment_status)) continue;
      const scheduled = plan.details.get(task.id)?.allocations.find(item => item.day === calendarDay);
      const due = task.deadline === calendarDay;
      if (scheduled || due) {
        const line = [task.task_text, 'Due ' + task.deadline];
        if (scheduled) line.push(formatEffort(scheduled.minutes) + ' scheduled');
        if (due) line.push('Due this day');
        privateDay.append(element('li', line.join(' ? ')));
      }
    }
    privateDay.parentNode.hidden = !privateDay.children.length;
    return plan;
  }

  function renderAssigned() {
    const accepted = tasks.filter(task => task.assignment_status === 'accepted');
    const pending = tasks.filter(task => task.assignment_status === 'pending');
    const finished = tasks.filter(task => ['completed', 'declined'].includes(task.assignment_status));
    const plan = renderSchedule();
    assigned.replaceChildren();
    if (pending.length) {
      assigned.append(element('h3', 'Pending requests (' + pending.length + ')'));
      for (const task of pending) renderTask(task, plan);
    }
    assigned.append(element('h3', 'Accepted tasks (' + accepted.length + ')'));
    for (const task of accepted) renderTask(task, plan);
    if (finished.length) {
      assigned.append(element('h3', 'Completed and declined'));
      for (const task of finished) renderTask(task, plan);
    }
  }

  function renderTask(task, plan) {
    const card = element('article');
    card.append(element('strong', task.task_text), element('p', 'Due ' + task.deadline));
    button(card, 'Delete task', async () => {
      if (!window.confirm('Delete this task?')) return;
      result(await client.rpc('delete_calendar_work_task', {task_id: task.id, expected_revision: task.revision}));
      await notifyDeadlineChange(client);
      void refreshPublic();
      await refreshAfterWrite(message, 'Task deleted.');
    });
    assigned.append(card);
    const status = task.assignment_status;
    if (status === 'declined') {
      card.append(element('p', 'Declined'));
      return;
    }
    if (status === 'completed') {
      card.append(element('p', 'Completed ? ' + formatEffort(task.estimated_minutes) + ' estimated ? 0m remaining'),
        taskDetailsForm(task));
      return;
    }

    const pending = status === 'pending';
    if (pending) card.append(element('p', 'From ' +
      [task.assigner_name, task.assigner_email].filter(Boolean).join(' · ')));
    if (!pending) {
      card.append(element('p', formatEffort(task.estimated_minutes) + ' estimated ? ' +
        formatEffort(task.remaining_minutes) + ' remaining'));
    }
    const risk = element('p');
    function showFeasibility(estimate) {
      risk.textContent = (pending ? 'Projected ? ' : '') + describeFeasibility(estimate);
      risk.className = estimate.shortfall ? 'risk' : 'fits';
    }
    showFeasibility(pending ? projectRequest(plan.days, task.deadline, task.requested_minutes) : plan.details.get(task.id));
    card.append(risk, taskDetailsForm(task));

    const form = element('form');
    const effort = effortFields(form, pending ? 'Estimated effort' : 'Remaining effort',
      pending ? task.requested_minutes : task.remaining_minutes);
    if (pending) form.addEventListener('input', () => {
      try {
        showFeasibility(projectRequest(plan.days, task.deadline, effort(1)));
      } catch {
        risk.textContent = 'Enter a valid estimate to see projected feasibility.';
      }
    });
    async function update(action, value = null) {
      const response = await client.rpc('update_calendar_task', {
        task_id: task.id, expected_revision: task.revision, action, effort_minutes: value
      });
      if (response.error?.code === '40001') {
        throw new Error('This task changed. Refresh tasks before trying again.');
      }
      result(response);
      if (action !== 'decline') await notifyDeadlineChange(client);
      if (action !== 'decline') void refreshPublic();
      const confirmation = action === 'accept' ? 'Task accepted.' : action === 'decline' ? 'Task declined.' :
        value === 0 ? 'Task completed.' : 'Remaining effort saved.';
      await refreshAfterWrite(message, confirmation);
    }
    button(form, pending ? 'Accept' : 'Save remaining effort');
    form.onsubmit = event => {
      event.preventDefault();
      run(message, () => update(pending ? 'accept' : 'progress', effort(pending ? 1 : 0)));
    };
    if (pending) button(form, 'Decline', () => update('decline'));
    else button(form, 'Mark complete', () => update('progress', 0));
    card.append(form);
  }

  function taskDetailsForm(task) {
    const details = element('details');
    details.append(element('summary', task.public_title ? 'Edit deadline and shared title' : 'Edit deadline and visibility'));
    const form = element('form');
    const description = field(form, 'Private task description', 'description',
      {tag: 'textarea', value: task.task_text, maxLength: 160});
    const date = field(form, 'Deadline', 'deadline', {type: 'date', value: task.deadline});
    const title = task.assignment_status !== 'pending' ? field(form,
      'Public title (leave blank to keep private)', 'public-title',
      {type: 'text', value: task.public_title ?? '', maxLength: 160, required: false}) : null;
    if (title) form.append(element('p', 'A public title shares the task schedule, deadline and effort with visitors.'));
    button(form, 'Save work details');
    form.onsubmit = event => {
      event.preventDefault();
      run(message, async () => {
        result(await client.rpc('edit_calendar_work_details', {
          task_id: task.id, expected_revision: task.revision,
          description: description.value.trim(), due_date: date.value, share_title: title?.value.trim() || null
        }));
        await notifyDeadlineChange(client);
        void refreshPublic();
        await refreshAfterWrite(message, 'Work details saved.');
      });
    };
    details.append(form);
    return details;
  }

  function renderChecklist() {
    const month = personalMonth;
    const list = tasks.filter(task => task.assignment_status === null && task.month_start === month)
      .sort((a, b) => Number(a.completed) - Number(b.completed) || Number(b.priority) - Number(a.priority)
        || a.created_at.localeCompare(b.created_at));
    checklist.replaceChildren();
    journalTitle.textContent = months.format(new Date(month + 'T00:00:00Z')).replace(/ \d{4}$/, '') + ' scribbles';
    const done = list.filter(task => task.completed).length;
    const percent = list.length ? Math.round(done / list.length * 100) : 0;
    progress.textContent = percent + '% complete';
    const stats = element('div');
    stats.className = 'taskstats';
    for (const [label, count] of [['Total', list.length], ['Done', done], ['Pending', list.length - done]]) {
      const stat = element('div');
      stat.append(element('strong', String(count)), label);
      stats.append(stat);
    }
    const track = element('div');
    track.className = 'track';
    const bar = element('div');
    bar.style.width = percent + '%';
    track.append(bar);
    const form = element('form');
    form.id = 'taskform';
    const input = Object.assign(element('input'), {required: true, maxLength: 160, placeholder: 'A little thing to do…'});
    input.setAttribute('aria-label', 'Checklist item');
    form.append(input);
    const add = button(form, '+ Add');
    add.setAttribute('aria-label', 'Add checklist item');
    form.onsubmit = event => {
      event.preventDefault();
      run(cafeMessage, async () => {
        const text = input.value.trim();
        if (!text) throw new Error('Enter a checklist item.');
        result(await client.from('tasks').insert({owner_id: user.id, month_start: month, task_text: text}));
        form.reset();
        await refreshAfterWrite(cafeMessage, 'Checklist item added.');
      });
    };
    checklist.append(stats, track, form);
    for (const task of list) {
      const item = element('div');
      item.className = 'taskrow' + (task.completed ? ' done' : '');
      const check = Object.assign(element('input'), {type: 'checkbox', id: 'todo-' + task.id, checked: task.completed});
      const label = Object.assign(element('label', task.task_text), {htmlFor: check.id});
      item.append(check, label);
      async function update(values, confirmation) {
        const query = client.from('tasks');
        const change = values ? query.update(values) : query.delete();
        result(await change.eq('id', task.id).is('assignment_status', null).select('id').single());
        await refreshAfterWrite(cafeMessage, confirmation);
      }
      check.onchange = () => {
        check.checked = task.completed;
        run(cafeMessage, () => update({completed: !task.completed}, task.completed ? 'Checklist item reopened.' : 'Checklist item completed.'));
      };
      const priority = task.priority ? 'Remove priority' : 'Mark as priority';
      const flag = button(item, task.priority ? '⚑' : '⚐', () => update({priority: !task.priority}, task.priority ? 'Priority removed.' : 'Priority marked.'), cafeMessage);
      flag.className = 'flag' + (task.priority ? ' marked' : '');
      flag.title = priority;
      flag.setAttribute('aria-label', priority);
      flag.setAttribute('aria-pressed', String(task.priority));
      const remove = button(item, '×', () => update(null, 'Checklist item deleted.'), cafeMessage);
      remove.title = 'Delete checklist item';
      remove.setAttribute('aria-label', remove.title);
      checklist.append(item);
    }
  }

  function renderNote() {
    const month = personalMonth;
    noteArea.replaceChildren();
    if (!notes) return;
    const form = element('form');
    const label = Object.assign(element('label', 'note to self ♡'), {className: 'notelabel', htmlFor: 'notes'});
    const note = Object.assign(element('textarea'), {
      id: 'notes', value: noteDrafts.get(month) ?? notes.get(month) ?? '', placeholder: 'Whatever is on your mind…'
    });
    form.append(label, note);
    note.oninput = () => noteDrafts.set(month, note.value);
    button(form, 'Save note');
    form.onsubmit = event => {
      event.preventDefault();
      run(cafeMessage, async () => {
        const previous = notes.get(month);
        const draft = note.value;
        const query = client.from('monthly_notes');
        const write = previous === undefined
          ? query.upsert({owner_id: user.id, month_start: month, note_text: draft}, {
              onConflict: 'owner_id,month_start', ignoreDuplicates: true
            })
          : query.update({note_text: draft}).eq('owner_id', user.id).eq('month_start', month).eq('note_text', previous);
        const row = result(await write.select('note_text').maybeSingle());
        if (!row) throw new Error('This note changed elsewhere. Refresh checklist and notes before saving your draft again.');
        if (disposed) return;
        notes.set(month, row.note_text);
        if (noteDrafts.get(month) === draft) noteDrafts.delete(month);
        cafeMessage.textContent = 'Note saved.';
      });
    };
    noteArea.append(form);
  }

  void loadTasks().catch(error => {
    if (!disposed) message.textContent = cafeMessage.textContent = error.message;
  });
  void loadNotes().catch(error => {
    if (!disposed) cafeMessage.textContent = error.message;
  });
  return {
    dispose() {
      disposed = true;
      root.replaceChildren();
      cafe.replaceChildren();
      privateDay.replaceChildren();
      privateDay.parentNode.hidden = true;
    },
    refreshCapacity: renderAssigned,
    async refreshTasks() {
      if (busy || polling || root.contains(document.activeElement)) return;
      polling = true;
      try {
        await loadTasks(message, true);
      } catch {
        // The manual refresh action can surface connection errors.
      } finally {
        polling = false;
      }
    },
    selectDate(day) {
      calendarDay = day;
      currentDate = day;
      workDate.value = day;
      renderSchedule();
      const month = day.slice(0, 7) + '-01';
      if (month !== personalMonth) {
        personalMonth = month;
        cafeMessage.textContent = '';
        renderChecklist();
        renderNote();
      }
    }
  };
}
