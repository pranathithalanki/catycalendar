Open the hosted CatyCalendar and sign in. The owner can edit availability,
manage assigned tasks, and save a monthly checklist and notes in Supabase.
Teammates can read availability and submit task requests. Viewers can read
availability. Accounts without a membership cannot access calendar data.

The dashboard allocates remaining effort in deadline order using today's and
future availability in the Asia/Kolkata calendar. Pending requests do not
reserve time. Confirmed and tentative availability both count.

Live verification

1. Create confirmed test users in Supabase Authentication if needed. Register
   separate teammate and viewer accounts in public.calendar_members. Leave the
   unauthorized test account out of that table.
2. In separate browser profiles, sign in as teammate and submit a task. As
   owner, use Refresh tasks and notes, accept the task with an estimate, and
   check the selected week's remaining capacity. Reduce the task's remaining
   effort, mark it complete, and reload to confirm the state persists.
3. As owner, add, prioritize, complete, and delete a checklist item. Save a note,
   switch months, and reload to confirm each month shows its saved note.
4. Check that teammates cannot edit availability or see owner tasks and notes.
   Confirm that viewers see only availability, and unauthorized accounts see
   the access-denied message. The hosted SQL Editor can run the transactional
   permission check in supabase/verify_access.sql after a viewer is registered.
