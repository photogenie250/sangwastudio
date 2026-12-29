-- ============================================================
-- SDMS — likes only stay active while a student has full marks
--
-- Rule: a student is only in the "good behavior" likes system while
-- they still have 40/40 this term. The moment they lose marks, their
-- likes for the CURRENT term are removed.
--
-- Until now this was done only in the browser (js/students.js, right
-- after recording an incident) with a plain DELETE. Two gaps:
--   1. student_likes RLS only lets a teacher delete THEIR OWN likes,
--      so likes given by other teachers silently survived.
--   2. Marks changed any other way (e.g. the Evaluation page) never
--      cleared likes at all.
-- These triggers enforce the rule in the database for every path.
-- Past terms' likes are kept (history); only the current term's
-- likes are cleared. start_new_term() resets marks UP to 40, which
-- does not fire these triggers, so a new term starts clean.
-- ============================================================

create or replace function public.clear_likes_when_marks_lost()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.student_likes
  where student_id = new.id
    and term = public.get_current_term();
  return new;
end;
$$;

drop trigger if exists students_clear_likes_on_marks_loss on public.students;
create trigger students_clear_likes_on_marks_loss
  after update of current_marks on public.students
  for each row
  when (new.current_marks < 40 and new.current_marks is distinct from old.current_marks)
  execute function public.clear_likes_when_marks_lost();

create or replace function public.clear_likes_on_new_incident()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not new.is_voided then
    delete from public.student_likes
    where student_id = new.student_id
      and term = new.term;
  end if;
  return new;
end;
$$;

drop trigger if exists incidents_clear_likes on public.incidents;
create trigger incidents_clear_likes
  after insert on public.incidents
  for each row
  execute function public.clear_likes_on_new_incident();

-- One-time cleanup: drop current-term likes for anyone who has
-- already lost marks, so existing data matches the rule.
delete from public.student_likes sl
using public.students s
where s.id = sl.student_id
  and s.current_marks < 40
  and sl.term = public.get_current_term();
