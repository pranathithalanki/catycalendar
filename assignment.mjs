import {describeFeasibility, todayInCalendar} from './capacity.mjs';

const form = document.querySelector('#assignment-form');
const status = document.querySelector('#assignment-status');
const button = form.querySelector('button');
let previous;
form.elements.deadline.min = todayInCalendar();

form.onsubmit = async event => {
  event.preventDefault();
  if (button.disabled || form.hidden) return;
  const {name, description, hours, minutes, deadline} = form.elements;
  const draft = {name: name.value.trim(), description: description.value.trim(),
    hours: hours.valueAsNumber, minutes: minutes.valueAsNumber, deadline: deadline.value};
  if (deadline.value < todayInCalendar()) {
    form.elements.deadline.min = todayInCalendar();
    form.elements.deadline.reportValidity();
    return;
  }
  const signature = JSON.stringify(draft);
  if (previous?.signature !== signature) previous = {signature, id: crypto.randomUUID()};
  button.disabled = true;
  status.className = '';
  status.textContent = 'Sending request…';
  try {
    const response = await fetch('./api/calendar-workload', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({...draft, submissionId: previous.id})
    });
    const result = await response.json();
    status.textContent = result.message;
    if (response.ok) {
      status.textContent += ' Projected · ' + describeFeasibility(result.feasibility);
      status.className = result.feasibility.shortfall ? 'risk' : 'fits';
      form.reset();
      previous = undefined;
    }
  } catch {
    status.textContent = 'Could not confirm the request. Retry with the same details.';
  } finally {
    button.disabled = false;
  }
};
