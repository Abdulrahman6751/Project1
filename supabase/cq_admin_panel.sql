-- Admin panel: shared settings and figures (migration cq_admin_panel).
--   app_settings (one row): wait_seconds — how long the page waits for the extension (30–600 s),
--                           staff_can_hide — whether staff may «delete» (hide) records.
--   Staff read the settings; only the admin changes them (admin_save_settings).
--   admin_stats(): counts for the admin panel.

create table if not exists public.app_settings (
  id int primary key default 1 check (id = 1),
  wait_seconds int not null default 120 check (wait_seconds between 30 and 600),
  staff_can_hide boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);
insert into public.app_settings (id) values (1) on conflict (id) do nothing;
alter table public.app_settings enable row level security;
revoke all on table public.app_settings from anon, authenticated;
grant select on table public.app_settings to authenticated;
drop policy if exists "staff can read settings" on public.app_settings;
create policy "staff can read settings" on public.app_settings for select to authenticated using ((select public.is_staff()));

create or replace function public.admin_save_settings(p_wait_seconds int, p_staff_can_hide boolean)
  returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_wait_seconds is null or p_wait_seconds < 30 or p_wait_seconds > 600 then raise exception 'مهلة الانتظار بين 30 و600 ثانية' using errcode = '22023'; end if;
  update public.app_settings set wait_seconds = p_wait_seconds, staff_can_hide = coalesce(p_staff_can_hide, true),
    updated_at = now(), updated_by = auth.uid() where id = 1;
end $$;

-- staff may hide only while the admin allows it; the admin always may
create or replace function public.hide_results(p_ids uuid[]) returns integer
  language plpgsql volatile security definer set search_path = ''
as $$
declare n integer;
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  if not public.is_admin() and not coalesce((select staff_can_hide from public.app_settings where id = 1), true) then
    raise exception 'الحذف موقوف للموظفين من لوحة الإدارة' using errcode = '42501';
  end if;
  update public.insurance_results set hidden_at = now(), hidden_by = auth.uid()
    where id = any (p_ids) and hidden_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.admin_stats() returns jsonb
  language plpgsql stable security definer set search_path = ''
as $$
declare day_start timestamptz := date_trunc('day', now() at time zone 'Asia/Riyadh') at time zone 'Asia/Riyadh';
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  return jsonb_build_object(
    'staff',   (select count(*) from public.staff),
    'admins',  (select count(*) from public.staff where is_admin),
    'records', (select count(*) from public.insurance_results where hidden_at is null),
    'success', (select count(*) from public.insurance_results where hidden_at is null and status = 'success'),
    'failed',  (select count(*) from public.insurance_results where hidden_at is null and status <> 'success'),
    'hidden',  (select count(*) from public.insurance_results where hidden_at is not null),
    'today',   (select count(*) from public.insurance_results where created_at >= day_start));
end $$;

revoke all on function public.admin_save_settings(int, boolean) from public, anon;
revoke all on function public.admin_stats() from public, anon;
revoke all on function public.hide_results(uuid[]) from public, anon;
grant execute on function public.admin_save_settings(int, boolean) to authenticated;
grant execute on function public.admin_stats() to authenticated;
grant execute on function public.hide_results(uuid[]) to authenticated;
