-- Initial hours mirror info() in app.js for the six months currently shown.
-- Existing rows are kept when the seed is run again.
with academic_caps (starts_on, ends_on, hours) as (
  values
    (date '2027-02-15', date '2027-02-20', 1),
    (date '2027-03-12', date '2027-03-16', 1),
    (date '2027-03-17', date '2027-03-23', 0),
    (date '2027-03-29', date '2027-04-01', 1),
    (date '2027-04-14', date '2027-04-18', 1),
    (date '2027-04-19', date '2027-04-22', 0),
    (date '2027-04-26', date '2027-05-01', 1),
    (date '2027-05-06', date '2027-05-07', 0),
    (date '2027-05-13', date '2027-05-16', 1),
    (date '2027-05-17', date '2027-05-20', 0)
), days as (
  select date '2026-12-01' + day_offset as day
  from generate_series(0, date '2027-05-31' - date '2026-12-01') as offsets(day_offset)
), weekdays as (
  select day,
    extract(month from day)::integer as month_number,
    extract(day from day)::integer as day_number,
    extract(dow from day)::integer as weekday
  from days
), defaults as (
  select *,
    weekday = 6 and ((day_number - 1) / 7 + 1 in (2, 4)
      or (month_number = 12 and (day_number - 1) / 7 + 1 = 5)) as potential_class
  from weekdays
), baseline as (
  select *,
    case when potential_class then 1
      else (array[0, 1, 1, 1, 3, 2, 2])[weekday + 1]
    end as base_hours
  from defaults
)
insert into public.availability_days (date, available_minutes, status)
select day,
  60 * case
    when month_number = 1 then 0
    when month_number = 12 and (day_number in (5, 6) or day_number between 10 and 15 or day_number >= 25) then 0
    when month_number = 12 and day_number between 7 and 9 then 1
    when month_number = 12 and day_number between 21 and 24 then least(base_hours, 1)
    else least(base_hours, academic_caps.hours)
  end,
  case when day >= date '2027-02-01'
    then 'tentative' else 'confirmed'
  end
from baseline
left join academic_caps on day between starts_on and ends_on
on conflict (date) do nothing;
