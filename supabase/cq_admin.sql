-- STATUS: written, not yet applied (the apply was waiting for the owner's confirmation).
-- Admin role for the insurance-check page (migration cq_staff_admin).
-- An admin is a staff member with staff.is_admin = true. Admins may:
--   * delete any record in insurance_results (others: only their own),
--   * list, create, remove and promote staff accounts, and reset their passwords,
-- all through the security-definer functions below, which check public.is_admin() first.
-- No password is stored here: create_staff / reset_staff_password hash it with bcrypt inside the database.

alter table public.staff add column if not exists is_admin boolean not null default false;

create or replace function public.is_admin() returns boolean
  language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.staff where user_id = auth.uid() and is_admin) $$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- records: own rows, or any row for an admin
drop policy if exists "staff can delete own results" on public.insurance_results;
create policy "staff can delete own results" on public.insurance_results
  for delete to authenticated
  using ((select public.is_staff()) and (created_by = (select auth.uid()) or (select public.is_admin())));

-- staff accounts --------------------------------------------------------------------------
create or replace function public.admin_list_staff()
  returns table (user_id uuid, username text, note text, is_admin boolean, added_at timestamptz, last_sign_in_at timestamptz)
  language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  return query
    select s.user_id, regexp_replace(u.email::text, '@staff\.local$', ''), s.note, s.is_admin, s.added_at, u.last_sign_in_at
    from public.staff s join auth.users u on u.id = s.user_id
    order by s.added_at;
end $$;

create or replace function public.admin_create_staff(p_username text, p_password text, p_note text default null, p_admin boolean default false)
  returns uuid
  language plpgsql volatile security definer set search_path = ''
as $$
declare v_id uuid := gen_random_uuid(); v_email text := lower(trim(p_username)) || '@staff.local';
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  if lower(trim(p_username)) !~ '^[a-z0-9._-]{3,32}$' then raise exception 'اسم المستخدم: 3 إلى 32 حرفاً إنجليزياً أو رقماً أو . _ -' using errcode = '22023'; end if;
  if length(coalesce(p_password, '')) < 8 then raise exception 'كلمة المرور 8 أحرف على الأقل' using errcode = '22023'; end if;
  if exists (select 1 from auth.users where email = v_email) then raise exception 'اسم المستخدم موجود مسبقاً' using errcode = '23505'; end if;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          confirmation_token, recovery_token, email_change_token_new, email_change,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
          extensions.crypt(p_password, extensions.gen_salt('bf')), now(), '', '', '', '',
          '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now());
  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at, last_sign_in_at)
  values (v_id::text, v_id, jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true), 'email', now(), now(), null);
  insert into public.staff (user_id, note, is_admin) values (v_id, nullif(trim(p_note), ''), coalesce(p_admin, false));
  return v_id;
end $$;

create or replace function public.admin_set_staff_admin(p_user uuid, p_admin boolean)
  returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_user = auth.uid() and not p_admin then raise exception 'لا يمكنك إزالة صلاحية المسؤول عن حسابك' using errcode = '22023'; end if;
  update public.staff set is_admin = coalesce(p_admin, false) where user_id = p_user;
end $$;

-- removes the account from the staff list (it can no longer read or save anything); the login itself stays
create or replace function public.admin_remove_staff(p_user uuid)
  returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_user = auth.uid() then raise exception 'لا يمكنك إزالة حسابك' using errcode = '22023'; end if;
  delete from public.staff where user_id = p_user;
end $$;

create or replace function public.admin_reset_staff_password(p_user uuid, p_password text)
  returns void
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  if length(coalesce(p_password, '')) < 8 then raise exception 'كلمة المرور 8 أحرف على الأقل' using errcode = '22023'; end if;
  if not exists (select 1 from public.staff where user_id = p_user) then raise exception 'الحساب ليس في قائمة الموظفين' using errcode = '22023'; end if;
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now() where id = p_user;
end $$;

revoke all on function public.admin_list_staff() from public, anon;
revoke all on function public.admin_create_staff(text, text, text, boolean) from public, anon;
revoke all on function public.admin_set_staff_admin(uuid, boolean) from public, anon;
revoke all on function public.admin_remove_staff(uuid) from public, anon;
revoke all on function public.admin_reset_staff_password(uuid, text) from public, anon;
grant execute on function public.admin_list_staff() to authenticated;
grant execute on function public.admin_create_staff(text, text, text, boolean) to authenticated;
grant execute on function public.admin_set_staff_admin(uuid, boolean) to authenticated;
grant execute on function public.admin_remove_staff(uuid) to authenticated;
grant execute on function public.admin_reset_staff_password(uuid, text) to authenticated;

-- the first admin (the account the platform owner signs in with)
update public.staff set is_admin = true
  where user_id = (select id from auth.users where email = 'abhealmalki@staff.local');
