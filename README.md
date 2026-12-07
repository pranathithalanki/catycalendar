# CatyCalendar

CatyCalendar gives collaborators one place to see when work can fit and submit requests without an account. The owner reviews requests, manages deadlines and effort, and keeps a private café checklist and monthly notes.

| Access | What you can do |
| --- | --- |
| Public | Read published availability, daily allocations, weekly capacity, and shared work. Submit a task request from the main page with your name, description, estimated hours and minutes, and deadline. |
| Owner | Edit availability, add accepted work directly, accept or decline pending requests, edit descriptions and deadlines, manage visibility, update remaining effort, complete or delete work, manage private café data, and send a test email. |

New public requests are pending and hold no capacity. Acceptance is shown in the owner's workload. Visitors see accepted or completed work only when its owner supplies a public title. A public request receipt confirms submission and shows projected feasibility. It does not provide a tracking page.

## Architecture

- The frontend uses plain HTML, CSS and JavaScript. Supabase Auth signs in the owner and Supabase row-level security protects private tables and writes.
- Vercel Functions expose public connection configuration and the workload API. The workload API publishes a fixed projection and calls a restricted Supabase function to validate and record anonymous requests. The service key stays on the server.
- PostgreSQL stores availability in `availability_days`, membership in `calendar_members`, work and checklist entries in `tasks`, and private notes in `monthly_notes`. `calendar_public_submissions` records recent request fingerprints and quotas. The email queue and alert-state tables track scheduled work and deduplication.
- Task and availability changes trigger deadline-risk checks and Gmail delivery through the secured Vercel endpoint. Supabase Cron retries queued mail and sends the Monday summary. Production teammate alerts can be enabled separately. Follow [EMAIL-SETUP.md](EMAIL-SETUP.md) to configure it.
- Google Calendar and Gmail use the existing Google OAuth client. Access and refresh tokens are encrypted in Supabase and only read by server functions. Calendar access is read-only; Gmail access is limited to sending mail.

## Scheduling and privacy

Weeks start Monday in Asia/Kolkata. The allocator starts with today and future published working minutes, including tentative availability. It schedules accepted work in deadline order through each due date. Earlier work uses those minutes first. Work that does not fit produces a shortfall. Pending requests are projected against the time remaining after accepted work and reserve nothing. Recalculation after approval can change other tasks' feasibility.

Click a calendar date to see work scheduled for that day, deadlines falling on that day, allocated effort and free capacity. Public tasks expose their title, deadlines, effort, progress, and risk. Private work contributes combined allocated time to the calendar. The owner can clear a public title to make the work private again. This is a forward plan and does not retain historical allocations.

## Local setup and deployment

1. Copy `.env.example` to `.env.local`. Fill in `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and the server-only `CATY_SUPABASE_SECRET` for the same development project. Add the email settings in [EMAIL-SETUP.md](EMAIL-SETUP.md) to use real mail.
2. Run `npx vercel dev` and open the local address shown. For a fresh Supabase test project, apply the migrations in order and optionally use `supabase/seed.sql` to load the December 2026 through May 2027 calendar. Create a confirmed Auth user and register its UUID in `public.calendar_members` as the single owner.
3. For the existing project, link the intended Supabase project and confirm that the dry run lists `202612050002_calendar_members_service_role_read.sql` (plus `202612050001_google_calendar.sql` if it has not yet been applied, and any other pending migrations).

   ```powershell
   supabase link --project-ref <project-ref>
   supabase migration list --remote
   supabase db push --dry-run --remote
   supabase db push --remote
   ```

   These commands use Supabase CLI v3 or newer. With CLI v2, use `--linked` where the commands use `--remote`. If the dry run lists an earlier migration, reconcile the recorded history before proceeding. Coordinate migration 006 with the app release because it retires the old submission endpoint. [Supabase migration deployment](https://supabase.com/docs/guides/deployment/database-migrations)
4. For Google Calendar and Gmail, use the existing Google Cloud project and OAuth client. Enable **Google Calendar API** and **Gmail API**, and request `calendar.events.readonly` plus `gmail.send`. Keep the existing server-only OAuth settings and encryption key. After the update, the owner must connect Google again to approve Gmail sending.
5. In Vercel, set the existing calendar and email variables for the intended environment. When authorized, run `npx vercel deploy` for a Preview that points to a test Supabase project. Verify the Preview before approving `npx vercel deploy --prod`.
6. If My Café shows **Import checklist and notes from this browser**, the owner can copy the original journal from the current browser and site origin. Existing matching entries and monthly notes are preserved.

## Verification

- Local verification covered the signed-out calendar and task form, owner-only controls, scheduling and notification queue behavior. Confirm Gmail delivery and the hosted scheduler on Preview.
- Run `node --test tests/workload.test.mjs` for scheduling, request validation, public output, security header configuration, and mocked scheduled email delivery.
- Run `node --test tests/google-calendar.test.mjs tests/gmail.test.mjs` for Google Calendar, Gmail delivery, OAuth scopes, and event-trigger requests.
- On a disposable project with migrations 001–006, availability and owner and viewer memberships, run `supabase/verify_access.sql` and `supabase/verify_workload.sql`. Each script rolls back its fixture changes. The workload test needs fresh submission quotas.
- On an authorized preview, open a signed-out browser and check the public calendar, select a scheduled date, submit a request, and inspect its feasibility. Sign in as owner to approve it, publish a title, edit it, change availability, complete it, and delete it. Verify data and header protections using [SECURITY.md](SECURITY.md).
- Check Supabase Cron, HTTP responses, and the Gmail Sent folder using [EMAIL-SETUP.md](EMAIL-SETUP.md). A local test of the endpoint cannot verify the hosted scheduler.
