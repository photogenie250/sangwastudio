-- ============================================================
-- SDMS — keep each term's final marks when a new term starts
--
-- Marks (students.current_marks) are a single live number that
-- start_new_term() resets to 40. Incidents and likes were already
-- kept per term, but the final marks of the term that just ended
-- were overwritten — so Term 1's evaluation could never be looked
-- at again once Term 2 began.
--
-- This migration:
--   1. Adds term_student_marks: one row per (term, student) holding
--      the marks that student ended the term with, plus the class
--      they were in at the time.
--   2. Updates start_new_term() to save those rows for the term
--      being left BEFORE the reset. Nothing is reset or saved at any
--      other moment — the reset only happens when you switch terms.
--   3. The function runs as ONE transaction: if saving the marks fails
--      for any reason, nothing is reset.
-- ============================================================

-- Append-only: every switch ADDS rows, nothing is ever overwritten
-- or deleted. If a term is left more than once (e.g. next school
-- year's Term 1, or a switch undone by mistake), each time is kept
-- as its own saved batch; the app shows the most recent one.
create table if not exists public.term_student_marks (
  id uuid primary key default gen_random_uuid(),
  term text not null check (term in ('term1', 'term2', 'term3')),
  student_id uuid not null references public.students(id) on delete cascade,
  class_id uuid references public.classes(id) on delete set null,
  marks integer not null,
  saved_at timestamptz not null default now()
);

-- If an earlier version of this migration already created the table
-- with (term, student_id) as its key, convert it to append-only.
alter table public.term_student_marks drop constraint if exists term_student_marks_pkey;
alter table public.term_student_marks add column if not exists id uuid default gen_random_uuid();
update public.term_student_marks set id = gen_random_uuid() where id is null;
alter table public.term_student_marks alter column id set not null;
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.term_student_marks'::regclass and contype = 'p'
  ) then
    alter table public.term_student_marks add primary key (id);
  end if;
end $$;

create index if not exists idx_term_student_marks_term on public.term_student_marks (term, saved_at desc);
create index if not exists idx_term_student_marks_class on public.term_student_marks (term, class_id);

alter table public.term_student_marks enable row level security;

drop policy if exists "Active staff can view term marks" on public.term_student_marks;
create policy "Active staff can view term marks"
  on public.term_student_marks
  for select
  to authenticated
  using (
    exists (select 1 from public.profiles where id = auth.uid() and status = 'active')
  );
-- No insert/update/delete policies: rows are written only by the
-- security-definer start_new_term() below.

create or replace function public.start_new_term(p_term text)
returns table (previous_term text, new_term text, students_reset bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
  v_previous_term text;
  v_reset_count bigint;
begin
  v_role := public.current_user_role();

  if v_role is null or v_role not in ('administrator', 'head_teacher') then
    raise exception 'Only an administrator or head teacher can start a new term.';
  end if;

  if p_term not in ('term1', 'term2', 'term3') then
    raise exception 'Invalid term: %. Must be term1, term2 or term3.', p_term;
  end if;

  select current_term into v_previous_term from public.school_settings where id = 1;

  -- Keep the term being left: save every active student's final marks
  -- BEFORE they are reset.
  insert into public.term_student_marks (term, student_id, class_id, marks, saved_at)
  select v_previous_term, s.id, s.class_id, s.current_marks, now()
  from public.students s
  where s.status = 'active';

  update public.school_settings
  set current_term = p_term, updated_at = now(), updated_by = auth.uid()
  where id = 1;

  update public.students
  set current_marks = 40
  where status = 'active';

  get diagnostics v_reset_count = row_count;

  return query select v_previous_term, p_term, v_reset_count;
end;
$$;

comment on function public.start_new_term(text) is
  'Admin/head_teacher only. Saves every active student''s final marks for the term being left (term_student_marks), then switches school_settings.current_term and resets active students'' marks to 40. Old incidents/likes are kept, stamped with their term.';

grant execute on function public.start_new_term(text) to authenticated;
