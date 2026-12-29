-- ============================================================
-- SDMS — attempt limiting for the student/parent portal
--
-- The portal "password" is the year of birth, which is easy to
-- guess. parent_portal_lookup, parent_portal_academics and
-- parent_portal_permission_requests all check it, so each is now
-- wrapped: wrong guesses are counted per SDMS number, and after
-- 5 wrong guesses in 30 minutes (or 10 in 24 hours) that number
-- is locked — even the right year of birth is refused until the
-- window passes. Successful logins are never counted.
--
-- The original function bodies are kept unchanged, renamed to
-- *_impl and made uncallable from the public API.
-- ============================================================

create table if not exists public.portal_login_failures (
  id bigint generated always as identity primary key,
  student_key text not null,
  attempted_at timestamptz not null default now()
);
create index if not exists portal_login_failures_key_time_idx
  on public.portal_login_failures (student_key, attempted_at desc);
alter table public.portal_login_failures enable row level security;
revoke all on table public.portal_login_failures from anon, authenticated;

create or replace function public.portal_credentials_status(p_student_number text, p_year_of_birth integer)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := left(lower(trim(coalesce(p_student_number, ''))), 64);
  v_recent integer;
  v_day integer;
begin
  select count(*) filter (where attempted_at > now() - interval '30 minutes'), count(*)
    into v_recent, v_day
  from public.portal_login_failures
  where student_key = v_key and attempted_at > now() - interval '24 hours';

  if v_recent >= 5 or v_day >= 10 then
    return 'locked';
  end if;

  if exists (
    select 1 from public.students s
    where lower(s.student_number) = v_key and s.year_of_birth = p_year_of_birth
  ) then
    return 'ok';
  end if;

  insert into public.portal_login_failures (student_key) values (v_key);
  delete from public.portal_login_failures where attempted_at < now() - interval '2 days';
  return 'bad';
end;
$$;
revoke execute on function public.portal_credentials_status(text, integer) from public, anon, authenticated;

-- parent_portal_lookup (json)
alter function public.parent_portal_lookup(text, integer) rename to parent_portal_lookup_impl;
revoke execute on function public.parent_portal_lookup_impl(text, integer) from public, anon, authenticated;
create function public.parent_portal_lookup(p_student_number text, p_year_of_birth integer)
returns json language plpgsql security definer set search_path = public as $$
declare v_status text := public.portal_credentials_status(p_student_number, p_year_of_birth);
begin
  if v_status = 'locked' then return json_build_object('found', false, 'locked', true); end if;
  if v_status <> 'ok' then return json_build_object('found', false); end if;
  return public.parent_portal_lookup_impl(p_student_number, p_year_of_birth);
end; $$;
revoke execute on function public.parent_portal_lookup(text, integer) from public;
grant execute on function public.parent_portal_lookup(text, integer) to anon;

-- parent_portal_academics (jsonb)
alter function public.parent_portal_academics(text, integer) rename to parent_portal_academics_impl;
revoke execute on function public.parent_portal_academics_impl(text, integer) from public, anon, authenticated;
create function public.parent_portal_academics(p_student_number text, p_year_of_birth integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_status text := public.portal_credentials_status(p_student_number, p_year_of_birth);
begin
  if v_status = 'locked' then return jsonb_build_object('found', false, 'locked', true); end if;
  if v_status <> 'ok' then return jsonb_build_object('found', false); end if;
  return public.parent_portal_academics_impl(p_student_number, p_year_of_birth);
end; $$;
revoke execute on function public.parent_portal_academics(text, integer) from public;
grant execute on function public.parent_portal_academics(text, integer) to anon;

-- parent_portal_permission_requests (json)
alter function public.parent_portal_permission_requests(text, integer) rename to parent_portal_permission_requests_impl;
revoke execute on function public.parent_portal_permission_requests_impl(text, integer) from public, anon, authenticated;
create function public.parent_portal_permission_requests(p_student_number text, p_year_of_birth integer)
returns json language plpgsql security definer set search_path = public as $$
declare v_status text := public.portal_credentials_status(p_student_number, p_year_of_birth);
begin
  if v_status = 'locked' then return json_build_object('found', false, 'locked', true, 'requests', '[]'::json); end if;
  if v_status <> 'ok' then return json_build_object('found', false, 'requests', '[]'::json); end if;
  return public.parent_portal_permission_requests_impl(p_student_number, p_year_of_birth);
end; $$;
revoke execute on function public.parent_portal_permission_requests(text, integer) from public;
grant execute on function public.parent_portal_permission_requests(text, integer) to anon;
