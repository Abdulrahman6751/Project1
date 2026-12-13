-- Admin panel extras (migration cq_admin_extras).
--   app_settings.prev_days   — a number with a saved successful result from the last N days counts as done
--                              when a file is uploaded again (0 = always query again);
--   app_settings.expiry_days — insurance that ends within N days is flagged «قريب الانتهاء».
--   admin_log                — who did what: hide / restore / purge a record, add / remove staff, admin rights,
--                              password reset, settings. Written by triggers; read only through admin_activity().
--   admin_staff_counts()     — lookups per employee (today, last 7 days, all).

alter table public.app_settings
  add column if not exists prev_days int not null default 30 check (prev_days between 0 and 365),
  add column if not exists expiry_days int not null default 30 check (expiry_days between 1 and 365);

drop function if exists public.admin_save_settings(int, boolean);
create or replace function public.admin_save_settings(p_wait_seconds int, p_staff_can_hide boolean, p_prev_days int, p_expiry_days int)
  returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_wait_seconds is null or p_wait_seconds < 30 or p_wait_seconds > 600 then raise exception 'مهلة الانتظار بين 30 و600 ثانية' using errcode = '22023'; end if;
  if p_prev_days is null or p_prev_days < 0 or p_prev_days > 365 then raise exception 'مدة «استُعلم سابقاً» بين 0 و365 يوماً' using errcode = '22023'; end if;
  if p_expiry_days is null or p_expiry_days < 1 or p_expiry_days > 365 then raise exception 'مدة «قريب الانتهاء» بين 1 و365 يوماً' using errcode = '22023'; end if;
  update public.app_settings set wait_seconds = p_wait_seconds, staff_can_hide = coalesce(p_staff_can_hide, true),
    prev_days = p_prev_days, expiry_days = p_expiry_days, updated_at = now(), updated_by = auth.uid() where id = 1;
end $$;

create table if not exists public.admin_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,
  action text not null,
  details jsonb not null default '{}'::jsonb
);
create index if not exists admin_log_at on public.admin_log (at desc);
alter table public.admin_log enable row level security; -- no policies: read through admin_activity() only
revoke all on table public.admin_log from anon, authenticated;

create or replace function public.log_admin_event() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare uname text;
begin
  if tg_table_name = 'insurance_results' then
    if tg_op = 'DELETE' then
      insert into public.admin_log (actor, action, details) values (auth.uid(), 'purge', jsonb_build_object('id_number', old.id_number));
    elsif old.hidden_at is null and new.hidden_at is not null then
      insert into public.admin_log (actor, action, details) values (auth.uid(), 'hide', jsonb_build_object('id_number', new.id_number));
    elsif old.hidden_at is not null and new.hidden_at is null then
      insert into public.admin_log (actor, action, details) values (auth.uid(), 'restore', jsonb_build_object('id_number', new.id_number));
    end if;
  elsif tg_table_name = 'staff' then
    select regexp_replace(u.email::text, '@staff\.local$', '') into uname from auth.users u
      where u.id = case when tg_op = 'DELETE' then old.user_id else new.user_id end;
    if tg_op = 'INSERT' then
      insert into public.admin_log (actor, action, details) values (auth.uid(), 'staff_add', jsonb_build_object('username', uname, 'is_admin', new.is_admin));
    elsif tg_op = 'DELETE' then
      insert into public.admin_log (actor, action, details) values (auth.uid(), 'staff_remove', jsonb_build_object('username', uname));
    elsif old.is_admin is distinct from new.is_admin then
      insert into public.admin_log (actor, action, details) values (auth.uid(), 'staff_admin', jsonb_build_object('username', uname, 'is_admin', new.is_admin));
    end if;
  elsif tg_table_name = 'app_settings' then
    insert into public.admin_log (actor, action, details) values (auth.uid(), 'settings', jsonb_build_object(
      'wait_seconds', new.wait_seconds, 'staff_can_hide', new.staff_can_hide, 'prev_days', new.prev_days, 'expiry_days', new.expiry_days));
  end if;
  return null;
end $$;
revoke all on function public.log_admin_event() from public, anon, authenticated;

drop trigger if exists log_results on public.insurance_results;
create trigger log_results after update of hidden_at or delete on public.insurance_results
  for each row execute function public.log_admin_event();
drop trigger if exists log_staff on public.staff;
create trigger log_staff after insert or update of is_admin or delete on public.staff
  for each row execute function public.log_admin_event();
drop trigger if exists log_settings on public.app_settings;
create trigger log_settings after update on public.app_settings
  for each row execute function public.log_admin_event();

-- the password change is not a table row of ours: log it here
create or replace function public.admin_reset_staff_password(p_user uuid, p_password text)
  returns void
  language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  if length(coalesce(p_password, '')) < 8 then raise exception 'كلمة المرور 8 أحرف على الأقل' using errcode = '22023'; end if;
  if not exists (select 1 from public.staff where user_id = p_user) then raise exception 'الحساب ليس في قائمة الموظفين' using errcode = '22023'; end if;
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now() where id = p_user;
  insert into public.admin_log (actor, action, details)
    select auth.uid(), 'staff_password', jsonb_build_object('username', regexp_replace(u.email::text, '@staff\.local$', ''))
    from auth.users u where u.id = p_user;
end $$;

create or replace function public.admin_activity(p_limit int default 200)
  returns table (at timestamptz, username text, action text, details jsonb)
  language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  return query
    select l.at, regexp_replace(u.email::text, '@staff\.local$', ''), l.action, l.details
    from public.admin_log l left join auth.users u on u.id = l.actor
    order by l.at desc limit least(greatest(coalesce(p_limit, 200), 1), 1000);
end $$;

create or replace function public.admin_staff_counts()
  returns table (user_id uuid, username text, today bigint, week bigint, total bigint, last_at timestamptz)
  language plpgsql stable security definer set search_path = ''
as $$
declare day_start timestamptz := date_trunc('day', now() at time zone 'Asia/Riyadh') at time zone 'Asia/Riyadh';
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  return query
    select s.user_id, regexp_replace(u.email::text, '@staff\.local$', ''),
      count(r.id) filter (where r.created_at >= day_start),
      count(r.id) filter (where r.created_at >= day_start - interval '6 days'),
      count(r.id), max(r.created_at)
    from public.staff s join auth.users u on u.id = s.user_id
    left join public.insurance_results r on r.created_by = s.user_id
    group by s.user_id, u.email
    order by count(r.id) filter (where r.created_at >= day_start) desc, count(r.id) desc;
end $$;

revoke all on function public.admin_save_settings(int, boolean, int, int) from public, anon;
revoke all on function public.admin_reset_staff_password(uuid, text) from public, anon;
revoke all on function public.admin_activity(int) from public, anon;
revoke all on function public.admin_staff_counts() from public, anon;
grant execute on function public.admin_save_settings(int, boolean, int, int) to authenticated;
grant execute on function public.admin_reset_staff_password(uuid, text) to authenticated;
grant execute on function public.admin_activity(int) to authenticated;
grant execute on function public.admin_staff_counts() to authenticated;
