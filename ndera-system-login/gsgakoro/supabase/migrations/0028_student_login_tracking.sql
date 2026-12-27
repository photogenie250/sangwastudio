-- Student portal login tracking. Stores only who signed in and when.
-- Reloads within 30 minutes count as the same visit.
create table if not exists public.student_logins (
  id bigint generated always as identity primary key,
  student_id uuid not null references public.students(id) on delete cascade,
  logged_at timestamptz not null default now()
);
create index if not exists idx_student_logins_student on public.student_logins (student_id, logged_at desc);
create index if not exists idx_student_logins_at on public.student_logins (logged_at);
alter table public.student_logins enable row level security;  -- no policies: functions only
revoke all on public.student_logins from anon, authenticated;

create or replace function public.parent_portal_lookup(p_student_number text, p_year_of_birth integer)
returns json language plpgsql security definer set search_path = public as $$
declare v_status text := public.portal_credentials_status(p_student_number, p_year_of_birth);
begin
  if v_status = 'locked' then return json_build_object('found', false, 'locked', true); end if;
  if v_status <> 'ok' then return json_build_object('found', false); end if;
  begin  -- tracking must never block a student from signing in
    insert into public.student_logins (student_id)
    select s.id from public.students s
    where lower(s.student_number) = lower(trim(p_student_number))
      and s.year_of_birth = p_year_of_birth
      and not exists (select 1 from public.student_logins l
                      where l.student_id = s.id and l.logged_at > now() - interval '30 minutes')
    limit 1;
  exception when others then
    raise warning 'student login not recorded: %', sqlerrm;
  end;
  return public.parent_portal_lookup_impl(p_student_number, p_year_of_birth);
end $$;

create or replace function public.get_student_login_report()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Africa/Kigali')::date;
begin
  if coalesce(public.current_user_role(), '') <> 'administrator' then
    raise exception 'Only an administrator can view student logins.';
  end if;
  return (
    with s as (
      select st.id, st.first_name, st.last_name, st.student_number,
             coalesce(c.class_name, 'Unassigned') as class_name,
             max(l.logged_at) as last_login, count(l.id) as visits
      from students st
      left join classes c on c.id = st.class_id
      left join student_logins l on l.student_id = st.id
      where st.status = 'active'
      group by st.id, c.class_name
    )
    select jsonb_build_object(
      'tracking_since', (select min(logged_at) from student_logins),
      'total', (select count(*) from s),
      'ever', (select count(*) from s where visits > 0),
      'week', (select count(*) from s where (last_login at time zone 'Africa/Kigali')::date > v_today - 7),
      'today', (select count(*) from s where (last_login at time zone 'Africa/Kigali')::date = v_today),
      'classes', (select coalesce(jsonb_agg(to_jsonb(x) order by x.class_name), '[]') from (
          select class_name, count(*) total, count(*) filter (where visits > 0) ever,
                 count(*) filter (where (last_login at time zone 'Africa/Kigali')::date > v_today - 7) week
          from s group by class_name) x),
      'students', (select coalesce(jsonb_agg(to_jsonb(y) order by y.class_name, y.last_name, y.first_name), '[]') from (
          select class_name, first_name, last_name, student_number, last_login, visits from s) y)
    )
  );
end $$;
revoke all on function public.get_student_login_report() from public, anon;
grant execute on function public.get_student_login_report() to authenticated;
