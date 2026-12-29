-- Already applied to production on 2026-12-27.
create or replace function public.start_new_term(p_term text)
returns table(previous_term text, new_term text, students_reset bigint)
language plpgsql security definer set search_path = public as $$
declare v_role text; v_prev text; v_count bigint;
begin
  v_role := public.current_user_role();
  if v_role is null or v_role not in ('administrator', 'head_teacher') then
    raise exception 'Only an administrator or head teacher can start a new term.';
  end if;
  if p_term not in ('term1', 'term2', 'term3') then
    raise exception 'Invalid term: %. Must be term1, term2 or term3.', p_term;
  end if;
  select current_term into v_prev from public.school_settings where id = 1 for update;
  if v_prev = p_term then
    raise exception 'The school is already in %.', p_term;
  end if;

  insert into public.term_student_marks (term, student_id, class_id, marks, saved_at)
  select v_prev, s.id, s.class_id, s.current_marks, now()
  from public.students s where s.status = 'active';

  update public.school_settings
  set current_term = p_term, updated_at = now(), updated_by = auth.uid()
  where id = 1;

  update public.students s
  set current_marks = greatest(0, 40 - coalesce((
    select sum(i.deduction_applied) from public.incidents i
    where i.student_id = s.id and i.term = p_term and not i.is_voided), 0))
  where s.status = 'active';
  get diagnostics v_count = row_count;

  return query select v_prev, p_term, v_count;
end $$;

revoke execute on function public.get_class_standing(date), public.get_permission_requests_by_date_range(date, date), public.permission_authorizes_student(uuid, date), public.reb_planner_purge_raw_output() from public, anon;
grant execute on function public.get_class_standing(date), public.get_permission_requests_by_date_range(date, date), public.permission_authorizes_student(uuid, date) to authenticated, service_role;
grant execute on function public.reb_planner_purge_raw_output() to service_role;
