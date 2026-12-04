# CatyCalendar

CatyCalendar shares availability and remaining weekly capacity in Asia/Kolkata. The café layout also gives the calendar owner a private monthly checklist, notes, and a work dashboard.

| Access | What you can do |
| --- | --- |
| Anyone | Browse published dates, available minutes, confirmed or tentative status, and weekly remaining capacity |
| Owner | Edit published days, manage the checklist and notes, add work, review requests, record progress, and send an owner test email |
| Teammate | Optionally sign in and submit a work request for owner review |
| Viewer | Sign in with a read-only account |

Weeks start on Monday. Remaining capacity uses today and future published minutes, including tentative availability. Accepted tasks consume capacity in deadline order. Pending and declined requests, completed work and personal checklist items consume zero capacity. An empty date indicates that availability has yet to be published for that day.

## Development

1. Copy `.env.example` to `.env.local`. Set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` using the same Supabase test project. The frontend reads these settings from `/api/calendar-config`.
2. Run `vercel dev` using the Vercel CLI and open the local address it prints. The project uses plain HTML, CSS and JavaScript with Vercel Functions.
3. For a fresh test project, apply the SQL migrations in numerical order and use `supabase/seed.sql` to load the December 2026 through May 2027 calendar. For the existing project with migrations 001–003 applied, apply and record only `202612040004_public_availability.sql` through the existing migration workflow.
4. Create confirmed Supabase Auth users and register their UUIDs in `public.calendar_members`. The database permits one owner. Add `teammate` memberships only for people invited to submit work.

If My Café shows **Import checklist and notes from this browser**, the owner can use it to copy journal data from the original calendar on that browser and origin. The import preserves existing matching entries and monthly notes.

## Verification

- Open the calendar in a signed-out browser. Select dates in different weeks and compare the published hours and weekly totals. Check that the public response contains only `days` and `weeks` with their documented fields in [SECURITY.md](SECURITY.md).
- As owner, update a day, add a task, reduce its remaining effort, then complete it. Confirm that the public weekly capacity updates. Add and prioritize a checklist item and save a monthly note. Reload, switch months, then sign out and confirm the private controls disappear while the calendar stays visible.
- With a teammate account, submit a request and confirm that the owner can accept or decline it. Verify that a pending request leaves public capacity unchanged. A viewer or unregistered account should have only the public calendar.
- Run `supabase/verify_access.sql` in the test project's SQL Editor after registering a viewer and publishing availability. The check runs in a transaction that rolls back.
- Inspect the six response headers listed in [SECURITY.md](SECURITY.md) on the Vercel preview and check the browser console for Content Security Policy errors.

Email setup and optional scheduling are documented in [EMAIL-SETUP.md](EMAIL-SETUP.md).
