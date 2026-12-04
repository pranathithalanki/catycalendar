begin;

-- Expose a fixed projection. The underlying tables keep their existing policies.
create function public.calendar_public_availability()
returns jsonb language sql stable security definer set search_path = '' as $$
  with committed as (
    select coalesce(sum(t.remaining_minutes), 0) as minutes
    from public.tasks t
    join public.calendar_members m on m.user_id = t.owner_id and m.role = 'owner'
    where t.assignment_status = 'accepted'
  ), weeks as (
    select date_trunc('week', a.date::timestamp)::date as week_start,
      sum(case when a.date >= (now() at time zone 'Asia/Kolkata')::date
        then a.available_minutes else 0 end) as minutes
    from public.availability_days a
    group by 1
  ), cumulative as (
    select w.*, sum(w.minutes) over (order by w.week_start) as cumulative_minutes
    from weeks w
  ), capacity as (
    -- The allocator fills future availability from the earliest day forward.
    -- Weekly totals are the difference between unallocated minutes at each boundary.
    select w.week_start,
      greatest(w.cumulative_minutes - c.minutes, 0) -
      greatest(w.cumulative_minutes - w.minutes - c.minutes, 0) as remaining_minutes
    from cumulative w cross join committed c
  )
  select jsonb_build_object(
    'days', coalesce((select jsonb_agg(jsonb_build_object(
      'date', a.date, 'available_minutes', a.available_minutes, 'status', a.status
    ) order by a.date) from public.availability_days a), '[]'::jsonb),
    'weeks', coalesce((select jsonb_agg(jsonb_build_object(
      'week_start', c.week_start, 'remaining_minutes', c.remaining_minutes
    ) order by c.week_start) from capacity c), '[]'::jsonb)
  );
$$;

revoke all on function public.calendar_public_availability() from public, anon, authenticated;
grant execute on function public.calendar_public_availability() to anon, authenticated;

commit;
