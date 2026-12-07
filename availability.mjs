import {mountTaskWorkspace} from './tasks.mjs';
import {notifyDeadlineChange} from './email-notify.mjs';
import {renderPublicWorkload, renderPublicDay} from './workload.mjs';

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
const publicMessage = document.querySelector('#calendar-data-message');
const workspace = document.querySelector('#task-workspace');
const publicRequest = document.querySelector('#task-request');
const privateWorkspace = document.querySelector('#private-workspace');
const cafe = document.querySelector('#my-cafe');
const cafeContent = document.querySelector('#cafe-content');
const testEmail = document.querySelector('#calendar-test-email');
const emailMessage = document.querySelector('#calendar-email-message');
const googleIntegration = document.querySelector('#google-calendar-integration');
const googleMessage = document.querySelector('#google-calendar-message');
const googleConnect = document.querySelector('#google-calendar-connect');
const googleDisconnect = document.querySelector('#google-calendar-disconnect');
const googleEvents = document.querySelector('#google-calendar-events');
let client;
let taskWorkspace;
let days = new Map();
let selectedDate = calendar.dataset.selectedDay;
let version = 0;
let saving = false;
let role;
let workload;
let publicVersion = 0;

function showAccount() {
  const owner = role === 'owner';
  editor.hidden = cafe.hidden = cafeContent.hidden = testEmail.hidden = !owner;
  privateWorkspace.hidden = !owner;
  publicRequest.hidden = owner;
  googleIntegration.hidden = !owner;
}

function eventRange() {
  const dates = [...days.keys()].sort();
  if (dates.length) return [dates[0], dates.at(-1)];
  const start = new Date(), end = new Date(start); end.setDate(end.getDate() + 90);
  return [start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)];
}

async function loadGoogleEvents() {
  if (role !== 'owner') return;
  const [start, end] = eventRange();
  try {
    const {data: {session}} = await client.auth.getSession();
    const response = await fetch('./api/google-calendar?start=' + start + '&end=' + end, {headers: {Authorization: 'Bearer ' + session.access_token}, cache: 'no-store'});
    const result = await response.json();
    if (!response.ok) throw new Error(result.message);
    googleConnect.hidden = result.connected;
    googleDisconnect.hidden = !result.connected;
    googleMessage.textContent = result.connected ? 'Connected. Events during 9 AM–6 PM Asia/Kolkata reduce daily availability.' : 'Connect your primary Google Calendar to block busy time.';
    googleEvents.replaceChildren();
    if (!result.connected) return;
    if (!result.events.length) { const empty = document.createElement('p'); empty.textContent = 'No events in the published availability range.'; googleEvents.append(empty); return; }
    for (const item of result.events) {
      const row = document.createElement('p'), label = document.createElement('span'), toggle = document.createElement('button');
      label.textContent = item.date + ' · ' + item.title + (item.allDay ? ' · All day' : '');
      toggle.type = 'button'; toggle.textContent = item.overridden ? 'Restore block' : 'Do not block';
      toggle.onclick = async () => {
        toggle.disabled = true;
        try {
          const {data: {session}} = await client.auth.getSession();
          const response = await fetch('./api/google-calendar', {method: 'POST', headers: {Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json'}, body: JSON.stringify({action: 'override', eventId: item.id, date: item.date, overridden: !item.overridden})});
          const result = await response.json(); if (!response.ok) throw new Error(result.message);
          googleMessage.textContent = result.message; await refreshPublic(); await loadGoogleEvents();
        } catch (error) { googleMessage.textContent = error.message || 'Could not update this event.'; }
        finally { toggle.disabled = false; }
      };
      row.append(label, document.createTextNode(' '), toggle); googleEvents.append(row);
    }
  } catch (error) { googleMessage.textContent = error.message || 'Could not load Google Calendar.'; }
}

async function refreshPublic() {
  const current = ++publicVersion;
  try {
    const response = await fetch('./api/calendar-workload', {cache: 'no-store'});
    if (!response.ok) throw new Error('Availability unavailable');
    const payload = await response.json();
    if (current !== publicVersion) return;
    const changed = JSON.stringify(payload) !== JSON.stringify(workload);
    if (!changed) {
      publicMessage.textContent = payload.warning || (days.size ? '' : 'No availability has been published.');
      return;
    }
    const nextDays = new Map(payload.days.map(row => [row.date, row]));
    const nextWeeks = new Map(payload.weeks.map(row => [row.week_start, row.remaining_minutes]));
    const previous = days.get(selectedDate);
    const selected = nextDays.get(selectedDate);
    const availabilityChanged = workload?.today !== payload.today || nextDays.size !== days.size ||
      payload.days.some(row => days.get(row.date)?.available_minutes !== row.available_minutes);
    const calendarChanged = JSON.stringify(payload.days) !== JSON.stringify(workload?.days) ||
      JSON.stringify(payload.weeks) !== JSON.stringify(workload?.weeks);
    workload = payload;
    days = nextDays;
    window.catyAvailability = days;
    window.catyWeeklyCapacity = nextWeeks;
    if (calendarChanged) window.dispatchEvent(new Event('caty-availability'));
    if (previous?.available_minutes !== selected?.available_minutes || previous?.status !== selected?.status) {
      fillEditor(selectedDate);
    }
    renderPublicWorkload(workload);
    renderPublicDay(workload, selectedDate);
    if (availabilityChanged) taskWorkspace?.refreshCapacity?.();
    publicMessage.textContent = payload.warning || (days.size ? '' : 'No availability has been published.');
  } catch {
    if (current === publicVersion) {
      publicMessage.textContent = days.size ? 'Could not refresh availability. Reload to try again.'
        : 'Could not load shared availability. Reload to try again.';
    }
  }
}

function clearAccount() {
  taskWorkspace?.dispose();
  taskWorkspace = undefined;
  role = undefined;
  showAccount();
  emailMessage.textContent = '';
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
  clearAccount();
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
      message.textContent = success || 'Sign in to use your calendar account.';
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
      message.textContent = 'This account can browse public availability.';
      return;
    }

    account.textContent = user.email + ' (' + member.role + ')';
    role = member.role;
    if (role === 'owner') {
      taskWorkspace = mountTaskWorkspace(client, user, workspace, cafeContent, () =>
        [...days.values()].map(row => ({day: row.date, minutes: row.available_minutes})), selectedDate, refreshPublic);
    }
    fillEditor(selectedDate);
    showAccount();
    if (role === 'owner') void loadGoogleEvents();
    message.textContent = success;
  } catch {
    if (current !== version) return;
    signIn.hidden = false;
    signOut.hidden = false;
    message.textContent = 'Could not verify your account. Sign in again or reload to retry.';
  }
}

window.addEventListener('caty-select-day', event => {
  selectedDate = event.detail;
  renderPublicDay(workload, selectedDate);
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
  clearAccount();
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

testEmail.onclick = async () => {
  if (role !== 'owner' || testEmail.disabled) return;
  const current = version;
  testEmail.disabled = true;
  emailMessage.textContent = 'Sending test email…';
  try {
    const {data, error} = await client.auth.getSession();
    if (error || !data.session) throw new Error('Sign in again to send a test email.');
    const response = await fetch('./api/calendar-email', {
      method: 'POST', headers: {Authorization: 'Bearer ' + data.session.access_token}
    });
    const {message} = await response.json();
    if (current === version) emailMessage.textContent = message;
  } catch (error) {
    if (current === version) emailMessage.textContent = error instanceof SyntaxError || error instanceof TypeError
      ? 'Could not reach the email service. Try again.' : error.message;
  } finally {
    testEmail.disabled = false;
  }
};

editor.onsubmit = async event => {
  event.preventDefault();
  const day = selectedDate;
  const previous = days.get(day);
  if (role !== 'owner' || !previous || saving) return;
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
      await refreshPublic();
      if (current === version && role === 'owner') message.textContent = 'Availability changed elsewhere. Review the latest values and try again.';
      return;
    }
    await notifyDeadlineChange(client);
    await refreshPublic();
    if (current !== version) return;
    fillEditor(selectedDate);
    message.textContent = 'Availability saved for ' + day + '.';
  } catch {
    if (current === version) message.textContent = 'Could not save availability. Try again.';
  } finally {
    saving = false;
    save.disabled = !days.has(selectedDate);
  }
};

googleConnect.onclick = async () => {
  googleConnect.disabled = true;
  googleMessage.textContent = 'Opening Google authorization…';
  try {
    const {data: {session}} = await client.auth.getSession();
    const response = await fetch('./api/google-oauth-start', {method: 'POST', headers: {Authorization: 'Bearer ' + session.access_token}});
    const result = await response.json(); if (!response.ok) throw new Error(result.message);
    window.location.assign(result.url);
  } catch (error) { googleMessage.textContent = error.message || 'Could not start Google authorization.'; }
  finally { googleConnect.disabled = false; }
};

googleDisconnect.onclick = async () => {
  googleDisconnect.disabled = true;
  try {
    const {data: {session}} = await client.auth.getSession();
    const response = await fetch('./api/google-calendar', {method: 'POST', headers: {Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json'}, body: JSON.stringify({action: 'disconnect'})});
    const result = await response.json(); if (!response.ok) throw new Error(result.message);
    googleMessage.textContent = result.message; await refreshPublic(); await loadGoogleEvents();
  } catch (error) { googleMessage.textContent = error.message || 'Could not disconnect Google Calendar.'; }
  finally { googleDisconnect.disabled = false; }
};

async function connect() {
  try {
    const response = await fetch('./api/calendar-config', {cache: 'no-store'});
    if (!response.ok) throw new Error('Connection unavailable');
    const {projectUrl, publishableKey} = await response.json();
    if (!window.supabase) {
      message.textContent = 'Sign-in is temporarily unavailable. Reload to try again.';
      return;
    }
    client = window.supabase.createClient(projectUrl, publishableKey, {
      auth: {detectSessionInUrl: false}
    });
    client.auth.onAuthStateChange(event => {
      if (event === 'SIGNED_OUT' && !signOut.disabled) {
        ++version;
        clearAccount();
        setTimeout(refresh, 0);
      }
    });
    await refresh();
    const status = new URLSearchParams(location.search).get('google_calendar');
    if (status) {
      googleMessage.textContent = status === 'connected' ? 'Google Calendar connected.' :
        status === 'denied' ? 'Google authorization was cancelled.' : 'Google Calendar connection failed.';
      history.replaceState(null, '', location.pathname + location.hash);
    }
  } catch {
    message.textContent = 'Sign-in requires a configured CatyCalendar server.';
  }
}

showAccount();
panel.hidden = false;
void refreshPublic();
void connect();
function syncCalendar() {
  if (document.hidden) return;
  void refreshPublic();
  void taskWorkspace?.refreshTasks?.();
}
window.addEventListener('focus', syncCalendar);
window.addEventListener('focus', () => void loadGoogleEvents());
document.addEventListener('visibilitychange', syncCalendar);
setInterval(syncCalendar, 30000);
setInterval(() => void loadGoogleEvents(), 5 * 60 * 1000);
