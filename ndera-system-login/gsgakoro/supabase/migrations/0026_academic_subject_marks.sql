-- ============================================================
-- SDMS — marks of every subject (EU + ET) shown to the student
--
-- Source: CAMIS Student Report Card. Per student, per term and
-- subject: End of Unit (EU) and End of Term (ET) marks, with their
-- maximums and the percentage exactly as printed on the report card.
-- parent_portal_academics now also returns these subject marks
-- (still protected by the login attempt limit from 0025).
-- ============================================================

create table if not exists public.academic_subject_marks (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  academic_year text not null,
  term text not null check (term in ('term1', 'term2', 'term3')),
  subject text not null,
  sort_order smallint not null,
  eu_max numeric(5,1) not null,
  et_max numeric(5,1) not null,
  eu numeric(5,1),
  et numeric(5,1),
  percentage numeric(5,1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (student_id, academic_year, term, subject)
);

create index if not exists idx_academic_subject_marks_student
  on public.academic_subject_marks (student_id, academic_year, term);

alter table public.academic_subject_marks enable row level security;
revoke all on table public.academic_subject_marks from anon;

drop policy if exists "Active staff can view subject marks" on public.academic_subject_marks;
create policy "Active staff can view subject marks"
  on public.academic_subject_marks
  for select
  to authenticated
  using (
    exists (select 1 from public.profiles where id = auth.uid() and status = 'active')
  );

-- Letter grade from the report-card scale: 80 A, 75 B, 70 C, 65 D, 60 E, 50 S, below F
create or replace function public.academic_grade(p numeric)
returns text
language sql
immutable
as $$
  select case
    when p is null then null
    when p >= 80 then 'A'
    when p >= 75 then 'B'
    when p >= 70 then 'C'
    when p >= 65 then 'D'
    when p >= 60 then 'E'
    when p >= 50 then 'S'
    else 'F'
  end;
$$;

-- Body behind the public parent_portal_academics wrapper (see 0025)
create or replace function public.parent_portal_academics_impl(p_student_number text, p_year_of_birth integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_student_id uuid;
  v_results jsonb;
begin
  select id into v_student_id
  from public.students
  where lower(student_number) = lower(p_student_number)
    and year_of_birth = p_year_of_birth
  limit 1;

  if v_student_id is null then
    return jsonb_build_object('found', false);
  end if;

  select coalesce(jsonb_agg(to_jsonb(t) order by t.academic_year desc, t.term), '[]'::jsonb)
  into v_results
  from (
    select
      r.academic_year,
      r.term,
      r.percentage,
      r.position as place,
      r.class_size,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'subject', m.subject,
          'eu', m.eu, 'et', m.et,
          'eu_max', m.eu_max, 'et_max', m.et_max,
          'total', m.eu + m.et,
          'max', m.eu_max + m.et_max,
          'percentage', m.percentage,
          'grade', public.academic_grade(m.percentage)
        ) order by m.sort_order)
        from public.academic_subject_marks m
        where m.student_id = r.student_id
          and m.academic_year = r.academic_year
          and m.term = r.term
      ), '[]'::jsonb) as subjects
    from (
      select
        ar.*,
        count(*) over (partition by ar.class_id, ar.academic_year, ar.term) as class_size
      from public.academic_results ar
    ) r
    where r.student_id = v_student_id
  ) t;

  return jsonb_build_object('found', true, 'results', v_results);
end;
$$;
revoke execute on function public.parent_portal_academics_impl(text, integer) from public, anon, authenticated;
