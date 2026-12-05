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
- Supabase Cron calls the secured Vercel email endpoint. The endpoint queues new deadline risks and delivers them through Resend. Monday summaries are paused by default. Production teammate alerts for shared tasks can be enabled separately. Follow [EMAIL-SETUP.md](EMAIL-SETUP.md) to enable it.
- Google Calendar uses a separate read-only OAuth connection. Access and refresh tokens are encrypted in Supabase and only read by server functions. Busy time overlapping 9 AM–6 PM Asia/Kolkata reduces daily availability; owner event overrides are stored separately.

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
4. To enable Google Calendar, configure a Google Cloud project: enable **Google Calendar API**, configure the OAuth consent screen, and create an OAuth client ID of type **Web application**. Add the exact value of `CATY_GOOGLE_REDIRECT_URI` to its authorized redirect URIs (local default: `http://localhost:3000/api/google-oauth-callback`; deployed form: `https://<your-domain>/api/google-oauth-callback`). Set `CATY_GOOGLE_CLIENT_ID`, `CATY_GOOGLE_CLIENT_SECRET`, `CATY_GOOGLE_REDIRECT_URI`, and a stable 32-byte hex `CATY_GOOGLE_TOKEN_ENCRYPTION_KEY` in `.env.local` and Vercel. Keep all four server-only. Add owner accounts as OAuth test users while the consent screen is in Testing.
5. In Vercel, set the existing calendar variables for the intended environment and configure optional mail settings. When authorized, run `npx vercel deploy` for a Preview that points to a test Supabase project. Verify the Preview before approving `npx vercel deploy --prod`.
6. If My Café shows **Import checklist and notes from this browser**, the owner can copy the original journal from the current browser and site origin. Existing matching entries and monthly notes are preserved.

## Verification

- Local verification covered the signed-out calendar and task form, owner-only controls, scheduling and notification queue behavior. Resend accepted one synthetic owner-only alert triggered through the scheduled endpoint and a disposable local queue. The sending key could not read the delivery event. Confirm inbox delivery and the hosted scheduler on Preview.
- Run `node --test tests/workload.test.mjs` for scheduling, request validation, public output, security header configuration, and mocked scheduled email delivery.
- Run `node --test tests/google-calendar.test.mjs` for event overlap, work-window clipping, all-day events, and manual overrides.
- On a disposable project with migrations 001–006, availability and owner and viewer memberships, run `supabase/verify_access.sql` and `supabase/verify_workload.sql`. Each script rolls back its fixture changes. The workload test needs fresh submission quotas.
- On an authorized preview, open a signed-out browser and check the public calendar, select a scheduled date, submit a request, and inspect its feasibility. Sign in as owner to approve it, publish a title, edit it, change availability, complete it, and delete it. Verify data and header protections using [SECURITY.md](SECURITY.md).
- Check Supabase Cron, HTTP responses, and the Resend delivery event using [EMAIL-SETUP.md](EMAIL-SETUP.md). A local test of the endpoint cannot verify the hosted scheduler.
