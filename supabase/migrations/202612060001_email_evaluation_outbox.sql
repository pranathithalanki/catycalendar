begin;

-- The snapshot is called by row-level AFTER triggers. VOLATILE lets its SQL
-- statements see changes made by the command that fired those triggers.
alter function public.calendar_email_snapshot() volatile;

create table public.calendar_email_evaluation_events (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  snapshot jsonb not null,
  lease_until timestamptz,
  processed_at timestamptz,
  attempts integer not null default 0
);
create index calendar_email_evaluation_pending
  on public.calendar_email_evaluation_events (created_at)
  where processed_at is null;
alter table public.calendar_email_evaluation_events enable row level security;
revoke all on public.calendar_email_evaluation_events from public, anon, authenticated, service_role;
grant select, update (lease_until, processed_at, attempts)
  on public.calendar_email_evaluation_events to service_role;

create function public.queue_calendar_email_evaluation()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  before_row jsonb;
  after_row jsonb;
  before_status text;
  after_status text;
begin
  if tg_op <> 'INSERT' then before_row := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then after_row := to_jsonb(new); end if;

  if tg_table_name = 'availability_days' then
    if tg_op = 'UPDATE' and before_row = after_row then return null; end if;
    insert into public.calendar_email_evaluation_events(snapshot)
      values (public.calendar_email_snapshot());
    return null;
  end if;

  before_status := before_row ->> 'assignment_status';
  after_status := after_row ->> 'assignment_status';
  if (tg_op = 'INSERT' and after_status = 'accepted') or
     (tg_op = 'DELETE' and before_status = 'accepted') or
     (tg_op = 'UPDATE' and (before_status = 'accepted' or after_status = 'accepted')
       and before_row is distinct from after_row) then
    insert into public.calendar_email_evaluation_events(snapshot)
      values (public.calendar_email_snapshot());
  end if;
  return null;
end;
$$;
revoke all on function public.queue_calendar_email_evaluation() from public, anon, authenticated, service_role;

create trigger queue_availability_email_evaluation
  after insert or update or delete on public.availability_days
  for each row execute function public.queue_calendar_email_evaluation();
create trigger queue_task_email_evaluation
  after insert or update or delete on public.tasks
  for each row execute function public.queue_calendar_email_evaluation();

create function public.claim_calendar_email_evaluation_events(batch_size integer default 10)
returns table(event_id uuid, snapshot jsonb) language plpgsql security definer set search_path = '' as $$
begin
  delete from public.calendar_email_evaluation_events
    where processed_at < now() - interval '30 days';
  return query with pending as (
    select e.id from public.calendar_email_evaluation_events e
    where e.processed_at is null and (e.lease_until is null or e.lease_until <= now())
    order by e.created_at, e.id
    limit greatest(1, least(batch_size, 50))
    for update skip locked
  )
  update public.calendar_email_evaluation_events e
    set lease_until = now() + interval '5 minutes', attempts = attempts + 1
    from pending where e.id = pending.id
    returning e.id, e.snapshot;
end;
$$;

revoke all on function public.claim_calendar_email_evaluation_events(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_calendar_email_evaluation_events(integer) to service_role;

create or replace function public.queue_calendar_email(
  mail_scope text, weekly_key text, weekly_mail jsonb, observed timestamptz,
  risks jsonb, alert_mail jsonb, alert_links text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  previous public.calendar_email_alert_state%rowtype;
  fresh_lines text;
begin
  perform pg_advisory_xact_lock(hashtextextended('caty-email:' || mail_scope, 0));
  update public.calendar_email_queue set payload = null
    where scope = mail_scope and payload is not null and created_at <= now() - interval '23 hours';

  if mail_scope = 'test' then
    if not exists (select 1 from public.calendar_email_queue
      where scope = mail_scope and created_at > now() - interval '15 minutes') then
      insert into public.calendar_email_queue(scope, deduplication_key, payload)
      values (mail_scope, gen_random_uuid()::text, weekly_mail);
    end if;
    return;
  end if;

  if weekly_mail is not null then
    insert into public.calendar_email_queue(scope, deduplication_key, payload)
    values (mail_scope, weekly_key, weekly_mail) on conflict (scope, deduplication_key) do nothing;
  end if;

  -- PostgREST can pass JSONB null, which is distinct from SQL NULL.
  if risks is null or jsonb_typeof(risks) is distinct from 'object' then return; end if;

  select * into previous from public.calendar_email_alert_state where scope = mail_scope;
  if previous.observed_at > observed then return; end if;

  select string_agg(value, E'\n' order by key) into fresh_lines
    from jsonb_each_text(risks)
    where not (key = any(coalesce(previous.active_keys, array[]::text[])));
  if fresh_lines is not null then
    insert into public.calendar_email_queue(scope, deduplication_key, payload)
    values (mail_scope, 'alert-' || gen_random_uuid(),
      alert_mail || jsonb_build_object('text', fresh_lines || E'\n\n' || alert_links));
  end if;
  insert into public.calendar_email_alert_state(scope, observed_at, active_keys)
    values (mail_scope, observed, array(select jsonb_object_keys(risks)))
    on conflict (scope) do update
    set observed_at = excluded.observed_at, active_keys = excluded.active_keys;
end;
$$;

revoke all on function public.queue_calendar_email(text,text,jsonb,timestamptz,jsonb,jsonb,text)
  from public, anon, authenticated, service_role;
grant execute on function public.queue_calendar_email(text,text,jsonb,timestamptz,jsonb,jsonb,text)
  to service_role;

commit;
