-- Database setup for «استعلام بالجلسات» (already applied to project eqtsihgozsuhbmhcpubh on 2026-12-11).
-- Kept here as the record of what the page relies on. Safe to re-run.

-- 1) Staff allowlist: only accounts listed here may read or add lookup results.
create table if not exists public.staff (
  user_id uuid primary key references auth.users(id) on delete cascade,
  note text,
  added_at timestamptz not null default now()
);
alter table public.staff enable row level security;  -- no policies: not readable or writable through the API

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.staff where user_id = auth.uid()) $$;
revoke all on function public.is_staff() from public, anon;
grant execute on function public.is_staff() to authenticated;

-- 2) insurance_results: who ran each lookup; staff may read and add; nobody may edit or delete via the API
alter table public.insurance_results
  add column if not exists created_by uuid default auth.uid() references auth.users(id) on delete set null;
drop policy if exists "Allow all authenticated users" on public.insurance_results;
drop policy if exists "staff can read results" on public.insurance_results;
drop policy if exists "staff can add results" on public.insurance_results;
create policy "staff can read results" on public.insurance_results
  for select to authenticated using ((select public.is_staff()));
create policy "staff can add results" on public.insurance_results
  for insert to authenticated with check ((select public.is_staff()) and created_by = (select auth.uid()));
create index if not exists insurance_results_created_at_idx on public.insurance_results (created_at desc);
create index if not exists insurance_results_id_number_idx on public.insurance_results (id_number);

-- 3) Table privileges (this project gives the API roles none by default). TRUNCATE bypasses RLS: never for API roles.
grant select, insert on public.insurance_results to authenticated;
revoke truncate, trigger, references on public.insurance_results from anon, authenticated;
revoke truncate, trigger, references on public.staff from anon, authenticated;

-- 4) Test table "notes": closed (was open to anonymous read/insert)
drop policy if exists "test: anyone can read notes" on public.notes;
drop policy if exists "test: anyone can add notes" on public.notes;
revoke all on public.notes from anon;
revoke truncate, trigger, references on public.notes from authenticated;

-- Accounts: staff sign in with a username; the page sends it as «username@staff.local» (Supabase needs an email).
-- Create the account in Authentication → Users → Add user with that address and Auto Confirm, then enable it:
--   insert into public.staff (user_id, note) select id, 'اسم الموظف' from auth.users where email = 'username@staff.local';

-- Delete: an employee on the staff list may delete only the records they created
-- (migration cq_insurance_results_delete_own). Checked in the database: own row deleted,
-- another employee's row not deleted, a removed employee cannot delete, anon refused.
grant delete on table public.insurance_results to authenticated;
drop policy if exists "staff can delete own results" on public.insurance_results;
create policy "staff can delete own results" on public.insurance_results
  for delete to authenticated
  using ((select public.is_staff()) and created_by = (select auth.uid()));
