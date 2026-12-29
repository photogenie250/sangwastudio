-- ============================================================
-- SDMS — academic results (percentage + place in class)
--
-- Until now the system only tracked BEHAVIOR marks (out of 40).
-- This adds the ACADEMIC side, taken from the CAMIS Proclamation
-- List, so each student can see per term:
--   - their academic percentage
--   - their official place (position) in class, e.g. 3 / 43
--
-- The proclamation list gives the official POSITION and PERCENTAGE
-- per student, so those are stored exactly as published (ties keep
-- the school's own numbering, e.g. 22, 22, then 24). The class size
-- shown next to the place ("of 43") is the number of students
-- loaded for that class, term and year.
--
-- Rows are kept per (student, academic year, term), so next year's
-- Term 1 never overwrites this year's.
--
-- Load a list with import_academic_results() (staff, from the app)
-- or with a seed file like 0024_import_term1_2026_27_S1A.sql
-- (SQL editor). The student portal reads through
-- parent_portal_academics(), which needs BOTH the SDMS number and
-- the year of birth, like the main portal login.
-- ============================================================

create table if not exists public.academic_results (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  class_id uuid references public.classes(id) on delete set null,
  academic_year text not null,
  term text not null check (term in ('term1', 'term2', 'term3')),
  percentage numeric(5,2) not null check (percentage >= 0 and percentage <= 100),
  position integer not null check (position >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (student_id, academic_year, term)
);

create index if not exists idx_academic_results_class_term
  on public.academic_results (class_id, academic_year, term);

alter table public.academic_results enable row level security;

drop policy if exists "Active staff can view academic results" on public.academic_results;
create policy "Active staff can view academic results"
  on public.academic_results
  for select
  to authenticated
  using (
    exists (select 1 from public.profiles where id = auth.uid() and status = 'active')
  );
-- No insert/update/delete policies: rows are written only through
-- import_academic_results() below (or by the database owner).

-- ------------------------------------------------------------
-- Load / update a class list by student number
--   p_rows: [{"student_number": "...", "percentage": 73.2, "position": 1}, ...]
-- ------------------------------------------------------------
create or replace function public.import_academic_results(
  p_academic_year text,
  p_term text,
  p_rows jsonb
)
returns table (imported integer, not_found text[])
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
  v_row jsonb;
  v_student record;
  v_imported integer := 0;
  v_missing text[] := '{}';
begin
  v_role := public.current_user_role();
  if v_role is null or v_role not in ('administrator', 'head_teacher') then
    raise exception 'Only an administrator or head teacher can import academic results.';
  end if;

  if p_term not in ('term1', 'term2', 'term3') then
    raise exception 'Invalid term: %. Must be term1, term2 or term3.', p_term;
  end if;

  for v_row in select * from jsonb_array_elements(p_rows)
  loop
    select id, class_id into v_student
    from public.students
    where lower(student_number) = lower(v_row->>'student_number')
    limit 1;

    if not found then
      v_missing := v_missing || coalesce(v_row->>'student_number', '(blank)');
      continue;
    end if;

    insert into public.academic_results (student_id, class_id, academic_year, term, percentage, position)
    values (
      v_student.id, v_student.class_id, p_academic_year, p_term,
      (v_row->>'percentage')::numeric, (v_row->>'position')::integer
    )
    on conflict (student_id, academic_year, term) do update
      set percentage = excluded.percentage,
          position = excluded.position,
          class_id = excluded.class_id,
          updated_at = now();

    v_imported := v_imported + 1;
  end loop;

  return query select v_imported, v_missing;
end;
$$;

grant execute on function public.import_academic_results(text, text, jsonb) to authenticated;

-- ------------------------------------------------------------
-- Student portal: this student's results, newest first
-- ------------------------------------------------------------
create or replace function public.parent_portal_academics(p_student_number text, p_year_of_birth integer)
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
      r.class_size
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

grant execute on function public.parent_portal_academics(text, integer) to anon;
