begin;

create table public.calendar_email_queue (
  id uuid primary key default gen_random_uuid(),
  scope text not null,
  deduplication_key text not null,
  payload jsonb,
  created_at timestamptz not null default now(),
  retry_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (scope, deduplication_key)
);
create index calendar_email_queue_pending on public.calendar_email_queue (scope, created_at)
  where sent_at is null;

create table public.calendar_email_alert_state (
  scope text primary key,
  observed_at timestamptz not null,
  active_keys text[] not null
);

alter table public.calendar_email_queue enable row level security;
alter table public.calendar_email_alert_state enable row level security;
revoke all on public.calendar_email_queue, public.calendar_email_alert_state
  from public, anon, authenticated, service_role;
grant select, update (sent_at, payload) on public.calendar_email_queue to service_role;

create function public.calendar_email_snapshot()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'observed_at', statement_timestamp(),
    'availability', coalesce((
      select jsonb_agg(jsonb_build_object('day', a.date, 'minutes', a.available_minutes, 'status', a.status) order by a.date)
      from public.availability_days a
    ), '[]'::jsonb),
    'accepted', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'deadline', t.deadline, 'created_at', t.created_at,
        'remaining_minutes', t.remaining_minutes, 'task_text', t.task_text) order by t.deadline, t.id)
      from public.tasks t join public.calendar_members m on t.owner_id = m.user_id and m.role = 'owner'
      where t.assignment_status = 'accepted'
    ), '[]'::jsonb),
    'recipients', coalesce((
      select jsonb_agg(lower(u.email) order by lower(u.email))
      from public.calendar_members m join auth.users u on u.id = m.user_id
      where m.role = 'teammate' and u.email_confirmed_at is not null
        and (u.banned_until is null or u.banned_until <= now())
    ), '[]'::jsonb)
  );
$$;

create function public.queue_calendar_email(
  mail_scope text, weekly_key text, weekly_mail jsonb, observed timestamptz,
  risks jsonb, alert_mail jsonb, alert_links text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  previous public.calendar_email_alert_state%rowtype;
  fresh_lines text;
begin
  perform pg_advisory_xact_lock(hashtextextended('caty-email:' || mail_scope, 0));

  -- Expired payloads can no longer be retried safely with Resend.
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

  select * into previous from public.calendar_email_alert_state where scope = mail_scope;
  if previous.observed_at >= observed then return; end if;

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

create function public.claim_calendar_email(mail_scope text)
returns table(id uuid, payload jsonb) language sql security definer set search_path = '' as $$
  with next_mail as (
    select q.id from public.calendar_email_queue q
    where q.scope = mail_scope and q.sent_at is null and q.payload is not null
      and q.retry_at <= now()
      and q.created_at > now() - case when mail_scope = 'test' then interval '15 minutes' else interval '23 hours' end
    order by q.created_at, q.id
    limit 1 for update skip locked
  )
  update public.calendar_email_queue q set retry_at = now() + interval '5 minutes'
    from next_mail where q.id = next_mail.id returning q.id, q.payload;
$$;

revoke all on function public.calendar_email_snapshot(),
  public.queue_calendar_email(text,text,jsonb,timestamptz,jsonb,jsonb,text),
  public.claim_calendar_email(text) from public, anon, authenticated;
grant execute on function public.calendar_email_snapshot(),
  public.queue_calendar_email(text,text,jsonb,timestamptz,jsonb,jsonb,text),
  public.claim_calendar_email(text) to service_role;

commit;
