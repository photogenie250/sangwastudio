-- ============================================================
-- Import: CAMIS Proclamation List — GS GAKORO, Term 1, 2026/2027, S1A
-- (43 students; source: ProclamationList_GS_GAKORO_Term_1_2026_27_S1A.pdf)
--
-- Run AFTER 0023_academic_results.sql, in the Supabase SQL editor.
--
-- Students are matched BY NAME, EXACT matches only. Names are compared
-- ignoring capital letters, punctuation, extra spaces and the ORDER
-- of the words, so "ISHIMWE PACIFIQUE" matches a student saved as
-- first_name "Pacifique" + last_name "Ishimwe".
-- The words must be exactly the same: a name with an extra or missing
-- word (e.g. a middle name) is NOT matched. If a name matches two or
-- more students it is NOT saved either. Everything not saved shows up
-- under not_matched. Safe to run again (it updates the same rows).
--
-- The result has 2 columns:
--   imported      how many students were saved
--   not_matched   list names with no / more than one exact match
-- ============================================================

create or replace function public.name_tokens(p_name text)
returns text[]
language sql
immutable
as $$
  select coalesce(array_agg(t order by t), '{}'::text[])
  from (
    select distinct regexp_split_to_table(
      lower(regexp_replace(coalesce(p_name, ''), '[^[:alpha:][:space:]]', '', 'g')),
      '\s+'
    ) as t
  ) x
  where t <> '';
$$;

with list(student_name, percentage, position) as (
  values
    ('ISHIMWE PACIFIQUE', 73.2, 1),
    ('ISHIMWE FORTUNEE', 69, 2),
    ('YEZAKUZWE HERVE', 68.2, 3),
    ('NIYOMPANO FABRICE', 66.7, 4),
    ('MUHIRE JEAN BOSCO', 66.3, 5),
    ('GANZA FABRICE', 66.2, 6),
    ('IRADUKUNDA JEAN D''AMOUR', 64.4, 7),
    ('UWIDUHAYE Chanceline', 63.3, 8),
    ('BISIMWA MUNEZERO Prince', 62.2, 9),
    ('UWINEZA MARIE CLAIRE', 61, 10),
    ('UWIMPAYE GAUDENCE', 60.3, 11),
    ('MURINDA NZIZA KAREB', 59.9, 12),
    ('IZIBYOSE Eric', 58.4, 13),
    ('UWIRINGIYIMANA JOSIANE', 58.3, 14),
    ('IGIRIMBABAZI SONIA', 57.7, 15),
    ('NIYITURINDA CHANCE', 57.2, 16),
    ('MUTUYIMANA CLAUDINE', 56, 17),
    ('IRANSUBIJE BEATRICE', 55.7, 18),
    ('Micomyiza Jules', 55.2, 19),
    ('TWUZURUMWUKAWERA Elie', 55.1, 20),
    ('NIYOMUGANGA IMARAGAHINDA WILSON', 54.6, 21),
    ('IRASUBIZA DAVID', 54.4, 22),
    ('NIYONSENGA Charles', 54.4, 22),
    ('UWIHOREYE CLAUDETTE', 54.3, 24),
    ('MUNEZERO INNOCENT', 54.1, 25),
    ('MUGISHA YVAN VILLA', 53.6, 26),
    ('UWIRINGIYIMANA SOLANGE', 53.6, 26),
    ('UWIZEYIMANA JOSELYNE', 53.5, 28),
    ('KABAGAMBE RUKUNDO GEOFERY', 52.9, 29),
    ('TUYISHIME ANITHA', 52.5, 30),
    ('NDACYAYISABA ERIC', 51.7, 31),
    ('TUYIZERE BLAISE', 51.4, 32),
    ('UWERA SANDRINE', 51.1, 33),
    ('AMASHIMWE HENRIETTE', 50.7, 34),
    ('IMANIRANZI THERESE SOUVENIR', 50.4, 35),
    ('NIZEYIMANA CHRISTINE', 50.3, 36),
    ('IGIRANEZA ZAWADI', 49.5, 37),
    ('UWAMAHORO VALENTINE', 49.4, 38),
    ('MUKESHIMANA DIVINE', 48.9, 39),
    ('UWIMPUHWE SERAPHINE', 48.6, 40),
    ('UWAMARIYA SOLEIL', 47.9, 41),
    ('KWIZERA Emile', 45.7, 42),
    ('UMURERWA BEATRICE', 41.9, 43)
),
l as (
  select student_name, percentage, position, public.name_tokens(student_name) as lt
  from list
),
cand as (
  select
    l.student_name, l.percentage, l.position,
    s.id as student_id, s.class_id, s.student_number,
    s.first_name || ' ' || s.last_name as db_name,
    c.class_name,
    1 as quality
  from l
  join public.students s on true
  cross join lateral (select public.name_tokens(s.first_name || ' ' || s.last_name) as st) n
  left join public.classes c on c.id = s.class_id
  where n.st = l.lt
),
best as (
  select c.*,
    count(*) over (partition by c.student_name, c.position) as n_same
  from cand c
  where c.quality = (
    select min(c2.quality) from cand c2
    where c2.student_name = c.student_name and c2.position = c.position
  )
),
picked as (
  select distinct on (student_id) *
  from best
  where n_same = 1
  order by student_id, quality, position
),
ins as (
  insert into public.academic_results
    (student_id, class_id, academic_year, term, percentage, position)
  select student_id, class_id, '2026/2027', 'term1', percentage, position
  from picked
  on conflict (student_id, academic_year, term) do update
    set percentage = excluded.percentage,
        position = excluded.position,
        class_id = excluded.class_id,
        updated_at = now()
  returning 1
)
select
  (select count(*) from ins) as imported,
  (select jsonb_agg(l.student_name order by l.position)
     from l
     where not exists (
       select 1 from picked p
       where p.student_name = l.student_name and p.position = l.position
     )) as not_matched;
