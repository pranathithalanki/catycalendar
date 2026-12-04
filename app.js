const $=id=>document.getElementById(id);const months = new Intl.DateTimeFormat('en', {month: 'long'});const brews=['Cinnamon & fairy lights','Quiet winter cocoa','Strawberry mocha','Matcha mornings','Iced caramel','Petrichor & vanilla'];let month=0,selected=1;const read=(k,f)=>{try{return JSON.parse(localStorage.getItem('cozy:'+k))??f}catch{return f}};const save=(k,v)=>{try{localStorage.setItem('cozy:'+k,JSON.stringify(v))}catch{}};const date=(m,d)=>new Date(2026,11+m,d);const key=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;

const showTime = minutes => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? hours + 'h' + (rest ? ' ' + rest + 'm' : '') : rest ? rest + 'm' : '0h';
};
const quotes = ['One little thing at a time, little human.', 'Even little paws make progress.',
  'Your best is enough. Focus on what is in front of you.', 'A little progress is worth celebrating.'];

function selectDay(day, focus = false) {
  selected = day;
  render();
  if (focus) $('days').querySelector('[aria-pressed="true"]')?.focus();
  window.dispatchEvent(new CustomEvent('caty-select-day', {detail: key(date(month, selected))}));
}

function go(nextMonth) {
  month = nextMonth;
  selectDay(1);
}

function render() {
  const focusedDate = document.activeElement?.dataset.calendarDay;
  const focusedMonth = document.activeElement?.dataset.calendarMonth;
  const days = window.catyAvailability;
  const season = ((month % 6) + 6) % 6;
  const first = date(month, 1);
  const last = date(month + 1, 0).getDate();
  const chosen = date(month, selected);
  const selectedKey = key(chosen);
  const monday = date(month, selected - (chosen.getDay() + 6) % 7);
  document.body.dataset.season = season;
  document.querySelector('.calendar').dataset.selectedDay = selectedKey;
  $('calendar-jump').value = selectedKey;
  $('month').textContent = months.format(first) + ' ' + first.getFullYear();
  $('brew').textContent = brews[season];
  $('prev').disabled = first.getFullYear() === 1900 && first.getMonth() === 0;
  $('next').disabled = first.getFullYear() === 9999 && first.getMonth() === 11;
  const firstTab = Math.floor(month / 6) * 6;
  $('months').replaceChildren(...Array.from({length: 6}, (_, offset) => {
    const index = firstTab + offset;
    const tab = date(index, 1);
    const button = document.createElement('button');
    button.textContent = months.format(tab).slice(0, 3);
    button.className = index === month ? 'active' : '';
    button.dataset.calendarMonth = index;
    button.disabled = tab.getFullYear() < 1900 || tab.getFullYear() > 9999;
    button.setAttribute('aria-label', months.format(tab) + ' ' + tab.getFullYear());
    button.setAttribute('aria-pressed', String(index === month));
    button.onclick = () => go(index);
    return button;
  }));

  const cells = Array.from({length: (first.getDay() + 6) % 7}, () => document.createElement('div'));
  let total = 0;
  let available = 0;
  let configured = 0;
  for (let day = 1; day <= last; day++) {
    const row = days?.get(key(date(month, day)));
    const button = document.createElement('button');
    button.className = 'day' + (row ? ' h' + Math.ceil(row.available_minutes / 60) : '') +
      (day === selected ? ' selected' : '');
    const number = document.createElement('b');
    number.textContent = day;
    const hours = document.createElement('span');
    hours.textContent = row ? showTime(row.available_minutes) : '—';
    button.append(number, hours);
    const label = row ? hours.textContent + ', ' + row.status : 'No availability data';
    button.dataset.calendarDay = key(date(month, day));
    button.setAttribute('aria-label', day + ' ' + months.format(first) + ', ' + label);
    button.setAttribute('aria-pressed', String(day === selected));
    button.onclick = () => selectDay(day, true);
    cells.push(button);
    if (row) {
      configured++;
      total += row.available_minutes;
      if (row.available_minutes > 0) available++;
    }
  }
  $('days').replaceChildren(...cells);
  if (focusedDate) $('days').querySelector('[data-calendar-day="' + focusedDate + '"]')?.focus();
  if (focusedMonth) $('months').querySelector('[data-calendar-month="' + focusedMonth + '"]')?.focus();
  $('total').textContent = configured ? showTime(total) : '—';
  $('count').textContent = configured ? available : '—';
  const remaining = window.catyWeeklyCapacity?.get(key(monday));
  $('weekly').textContent = remaining === undefined ? '—' : showTime(remaining);
  $('date').textContent = chosen.toLocaleDateString('en-IN', {weekday: 'long', day: 'numeric', month: 'long'});
  const row = days?.get(selectedKey);
  $('event').textContent = row ? (row.status === 'confirmed' ? 'Confirmed' : 'Tentative') : 'No availability published';
  $('hours').textContent = row ? showTime(row.available_minutes) : '—';
  $('quote').textContent = quotes[selected % quotes.length];
  hat();
}

$('prev').onclick = () => go(month - 1);
$('next').onclick = () => go(month + 1);
function jumpTo(day) {
  if (!/^(?:19\d{2}|[2-9]\d{3})-\d{2}-\d{2}$/.test(day)) return;
  const [year, targetMonth, targetDay] = day.split('-').map(Number);
  month = (year - 2027) * 12 + targetMonth;
  selectDay(targetDay);
}
$('calendar-jump').onchange = event => {
  if (event.target.validity.valid) jumpTo(event.target.value);
};


function hat(){const month = Number(document.body.dataset.season); let winter=month<2; $('hat').innerHTML=winter?`<path d="M60 84Q55 32 94 32Q128 32 137 84Z" fill="${month===0?'#ad6057':'#82977a'}"/><rect x="55" y="76" width="86" height="13" rx="6" fill="#f0d8b9"/><circle cx="94" cy="30" r="10" fill="#f0d8b9"/><path d="M132 129q17 9 30-3l3 11q-17 13-32 1z" fill="#ad6057"/><rect x="153" y="135" width="12" height="22" rx="3" fill="#ad6057"/>`:month===2?'<path d="M120 76l-18-12v24l18-12 18-12v24z" fill="#bd7789"/>':month===3?'<circle cx="125" cy="76" r="12" fill="#e5a6b7"/><circle cx="125" cy="76" r="5" fill="#f7d78a"/>':month===4?'<path d="M65 82Q70 40 100 42Q127 42 135 82Z" fill="#e4c47f"/><ellipse cx="100" cy="83" rx="57" ry="8" fill="#d5ae68"/>':'<path d="M59 88Q48 42 97 42Q145 42 142 88L130 81Q100 55 70 87Z" fill="#e4c47f"/>'}
$('appearance').value=read('appearance','auto');function appearance(){let hour=+new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'numeric',hourCycle:'h23'}).format(new Date());let a=$('appearance').value;document.body.classList.toggle('dark',a==='dark'||a==='auto'&&(hour>=18||hour<6));save('appearance',a)}$('appearance').onchange=appearance;appearance();setInterval(appearance,60000);for(let i=0;i<60;i++){let r=document.createElement('div');r.className='drop';r.style.left=(i*37%100)+'%';r.style.animationDelay=-(i%17)/10+'s';$('rain').append(r)}
window.addEventListener('caty-availability', render);
render();
window.addEventListener('caty-availability',render);
