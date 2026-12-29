-- Student portal: view one term's behaviour records. Read only.
create or replace function public.parent_portal_term_records(
  p_student_number text, p_year_of_birth integer, p_term text)
returns json
language plpgsql security definer set search_path = public as $$
declare v_status text; v_id uuid;
begin
  v_status := public.portal_credentials_status(p_student_number, p_year_of_birth);
  if v_status = 'locked' then return json_build_object('found', false, 'locked', true); end if;
  if v_status <> 'ok' or p_term is null or p_term not in ('term1','term2','term3') then
    return json_build_object('found', false);
  end if;

  select id into v_id from public.students
  where lower(student_number) = lower(trim(p_student_number))
    and year_of_birth = p_year_of_birth limit 1;

  return json_build_object(
    'found', true,
    'marks', case when p_term = public.get_current_term()
      then (select current_marks from public.students where id = v_id)
      else (select marks from public.term_student_marks
            where student_id = v_id and term = p_term
            order by saved_at desc limit 1) end,
    'incidents', coalesce((
      select json_agg(json_build_object(
        'incident_date', i.incident_date, 'offense_title', o.title,
        'deduction_applied', i.deduction_applied, 'comment', i.comment,
        'is_voided', i.is_voided, 'voided_reason', i.voided_reason
      ) order by i.incident_date desc)
      from public.incidents i
      left join public.offenses o on o.id = i.offense_id
      where i.student_id = v_id and i.term = p_term), '[]'::json));
end $$;

revoke execute on function public.parent_portal_term_records(text, integer, text) from public;
grant execute on function public.parent_portal_term_records(text, integer, text) to anon, authenticated;
