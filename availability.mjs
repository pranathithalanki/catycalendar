import {mountTaskWorkspace} from './tasks.mjs';

const panel = document.querySelector('#availability-account');
const message = document.querySelector('#availability-message');
const signIn = document.querySelector('#availability-sign-in');
const signOut = document.querySelector('#availability-sign-out');
const account = document.querySelector('#availability-user');
const editor = document.querySelector('#availability-editor');
const date = document.querySelector('#availability-date');
const minutes = document.querySelector('#availability-minutes');
const certainty = document.querySelector('#availability-certainty');
const save = editor.querySelector('button');
const calendar = document.querySelector('.calendar');
const workspace = document.querySelector('#task-workspace');
let client;
let taskWorkspace;
let days = new Map();
let selectedDate = calendar.dataset.selectedDay;
let version = 0;
let saving = false;

function showCalendar(rows) {
  days = new Map(rows.map(row => [row.date, row]));
  window.catyAvailability = new Map(rows.map(row => [row.date, row.available_minutes]));
  window.catyAvailabilityStatus = new Map(rows.map(row => [row.date, row.status]));
  window.dispatchEvent(new Event('caty-availability'));
  calendar.hidden = false;
  taskWorkspace?.refreshCapacity?.();
}

function clearCalendar() {
  taskWorkspace?.dispose();
  taskWorkspace = undefined;
  calendar.hidden = true;
  editor.hidden = true;
  days.clear();
  window.catyAvailability = null;
  window.catyAvailabilityStatus = null;
  window.dispatchEvent(new Event('caty-availability'));
}

function fillEditor(day) {
  const row = days.get(day);
  date.textContent = day || '';
  minutes.value = row?.available_minutes ?? '';
  certainty.value = row?.status ?? '';
  save.disabled = saving || !row;
}

async function refresh(success = '') {
  const current = ++version;
  clearCalendar();
  signIn.hidden = true;
  signOut.hidden = true;
  account.textContent = '';
  message.textContent = 'Checking access…';

  try {
    const {data: {session}, error: sessionError} = await client.auth.getSession();
    if (sessionError) throw sessionError;
    if (current !== version) return;
    if (!session) {
      signIn.hidden = false;
      message.textContent = success || 'Sign in to view your shared calendar.';
      return;
    }

    const {data: {user}, error: userError} = await client.auth.getUser();
    if (userError || !user) throw userError ?? new Error('Missing user');
    if (current !== version) return;
    signOut.hidden = false;
    const {data: member, error: memberError} = await client.from('calendar_members')
      .select('role').eq('user_id', user.id).maybeSingle();
    if (memberError) throw memberError;
    if (current !== version) return;
    if (!['owner', 'viewer', 'teammate'].includes(member?.role)) {
      message.textContent = 'This account has no calendar access.';
      return;
    }

    const {data: rows, error} = await client.from('availability_days')
      .select('date,available_minutes,status').order('date');
    if (error) throw error;
    if (current !== version) return;
    account.textContent = user.email + ' (' + member.role + ')';
    showCalendar(rows);
    editor.hidden = member.role !== 'owner';
    fillEditor(selectedDate);
    taskWorkspace = mountTaskWorkspace(client, user, member.role, workspace, () =>
      [...days.values()].map(row => ({day: row.date, minutes: row.available_minutes})), selectedDate);
    message.textContent = [success, rows.length ? '' : 'No availability dates have been configured.'].filter(Boolean).join(' ');
  } catch {
    if (current !== version) return;
    signIn.hidden = false;
    signOut.hidden = false;
    message.textContent = 'Could not load the shared calendar. Sign in again or reload to retry.';
  }
}

window.addEventListener('caty-select-day', event => {
  selectedDate = event.detail;
  fillEditor(selectedDate);
  taskWorkspace?.selectDate?.(selectedDate);
});

signIn.onsubmit = async event => {
  event.preventDefault();
  const button = signIn.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  message.textContent = 'Signing in…';
  try {
    const {error} = await client.auth.signInWithPassword({
      email: signIn.elements.email.value.trim(),
      password: signIn.elements.password.value
    });
    if (error) throw error;
    signIn.reset();
    await refresh('Signed in.');
  } catch {
    signIn.elements.password.value = '';
    message.textContent = 'Sign-in failed. Check your credentials and try again.';
  } finally {
    button.disabled = false;
  }
};

signOut.onclick = async () => {
  ++version;
  clearCalendar();
  signIn.hidden = true;
  account.textContent = '';
  signOut.disabled = true;
  try {
    const {error} = await client.auth.signOut({scope: 'local'});
    if (error) throw error;
    await refresh('Signed out.');
  } catch {
    message.textContent = 'Could not sign out. Try again.';
  } finally {
    signOut.disabled = false;
  }
};

editor.onsubmit = async event => {
  event.preventDefault();
  const day = selectedDate;
  const previous = days.get(day);
  if (!previous || saving) return;
  saving = true;
  const current = version;
  save.disabled = true;
  message.textContent = 'Saving availability…';
  try {
    const {data: row, error} = await client.from('availability_days')
      .update({available_minutes: Number(minutes.value), status: certainty.value})
      .eq('date', day).eq('available_minutes', previous.available_minutes)
      .eq('status', previous.status).select('date,available_minutes,status').maybeSingle();
    if (current !== version) return;
    if (error) throw error;
    if (!row) {
      await refresh();
      if (!editor.hidden) message.textContent = 'Availability changed elsewhere. Review the latest values and try again.';
      return;
    }
    days.set(day, row);
    showCalendar([...days.values()]);
    fillEditor(selectedDate);
    message.textContent = 'Availability saved for ' + day + '.';
  } catch {
    if (current === version) message.textContent = 'Could not save availability. Try again.';
  } finally {
    saving = false;
    save.disabled = !days.has(selectedDate);
  }
};

async function connect() {
  try {
    const response = await fetch('./api/calendar-config', {cache: 'no-store'});
    if (!response.ok || !window.supabase) throw new Error('Connection unavailable');
    const {projectUrl, publishableKey} = await response.json();
    client = window.supabase.createClient(projectUrl, publishableKey, {
      auth: {detectSessionInUrl: false}
    });
    client.auth.onAuthStateChange(event => {
      if (event === 'SIGNED_OUT' && !signOut.disabled) {
        ++version;
        clearCalendar();
        setTimeout(refresh, 0);
      }
    });
    await refresh();
  } catch {
    message.textContent = 'Shared availability requires a configured CatyCalendar server.';
  }
}

panel.hidden = false;
connect();
