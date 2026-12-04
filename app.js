const $=id=>document.getElementById(id);const names=['December','January','February','March','April','May'];const brews=['Cinnamon & fairy lights','Quiet winter cocoa','Strawberry mocha','Matcha mornings','Iced caramel','Petrichor & vanilla'];let month=0,selected=1;const read=(k,f)=>{try{return JSON.parse(localStorage.getItem('cozy:'+k))??f}catch{return f}};const save=(k,v)=>{try{localStorage.setItem('cozy:'+k,JSON.stringify(v))}catch{}};const date=(m,d)=>new Date(2026,11+m,d);const key=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;

const showTime = minutes => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? hours + 'h' + (rest ? ' ' + rest + 'm' : '') : rest ? rest + 'm' : '0h';
};
const quotes = ['One little thing at a time, little human.', 'Even little paws make progress.',
  'Your best is enough. Focus on what is in front of you.', 'A little progress is worth celebrating.'];

function selectDay(day) {
  selected = day;
  render();
  window.dispatchEvent(new CustomEvent('caty-select-day', {detail: key(date(month, selected))}));
}

function go(nextMonth) {
  month = nextMonth;
  selectDay(1);
}

function render() {
  const days = window.catyAvailability;
  const first = date(month, 1);
  const last = date(month + 1, 0).getDate();
  const chosen = date(month, selected);
  const selectedKey = key(chosen);
  const monday = date(month, selected - (chosen.getDay() + 6) % 7);
  document.body.dataset.season = month;
  document.querySelector('.calendar').dataset.selectedDay = selectedKey;
  $('month').textContent = names[month] + ' ' + first.getFullYear();
  $('brew').textContent = brews[month];
  $('prev').disabled = month === 0;
  $('next').disabled = month === names.length - 1;
  $('months').replaceChildren(...names.map((name, index) => {
    const button = document.createElement('button');
    button.textContent = name.slice(0, 3);
    button.className = index === month ? 'active' : '';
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
    button.setAttribute('aria-label', day + ' ' + names[month] + ', ' + label);
    button.onclick = () => selectDay(day);
    cells.push(button);
    if (row) {
      configured++;
      total += row.available_minutes;
      if (row.available_minutes > 0) available++;
    }
  }
  $('days').replaceChildren(...cells);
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

function hat(){let winter=month<2; $('hat').innerHTML=winter?`<path d="M60 84Q55 32 94 32Q128 32 137 84Z" fill="${month===0?'#ad6057':'#82977a'}"/><rect x="55" y="76" width="86" height="13" rx="6" fill="#f0d8b9"/><circle cx="94" cy="30" r="10" fill="#f0d8b9"/><path d="M132 129q17 9 30-3l3 11q-17 13-32 1z" fill="#ad6057"/><rect x="153" y="135" width="12" height="22" rx="3" fill="#ad6057"/>`:month===2?'<path d="M120 76l-18-12v24l18-12 18-12v24z" fill="#bd7789"/>':month===3?'<circle cx="125" cy="76" r="12" fill="#e5a6b7"/><circle cx="125" cy="76" r="5" fill="#f7d78a"/>':month===4?'<path d="M65 82Q70 40 100 42Q127 42 135 82Z" fill="#e4c47f"/><ellipse cx="100" cy="83" rx="57" ry="8" fill="#d5ae68"/>':'<path d="M59 88Q48 42 97 42Q145 42 142 88L130 81Q100 55 70 87Z" fill="#e4c47f"/>'}
$('appearance').value=read('appearance','auto');function appearance(){let hour=+new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'numeric',hourCycle:'h23'}).format(new Date());let a=$('appearance').value;document.body.classList.toggle('dark',a==='dark'||a==='auto'&&(hour>=18||hour<6));save('appearance',a)}$('appearance').onchange=appearance;appearance();setInterval(appearance,60000);for(let i=0;i<60;i++){let r=document.createElement('div');r.className='drop';r.style.left=(i*37%100)+'%';r.style.animationDelay=-(i%17)/10+'s';$('rain').append(r)}
window.addEventListener('caty-availability', render);
render();
window.addEventListener('caty-availability',render);
