// ============================================================
// SDMS — Reports logic
// ============================================================
import { supabase } from './supabase-client.js';
import { startInactivityLogout } from './inactivity-logout.js';
import { applyRoleNav } from './role-nav.js';
import { getCurrentTerm, TERM_LABELS } from './term.js';

const userNameEl = document.getElementById('user-name');
const userRoleEl = document.getElementById('user-role');
const logoutBtn = document.getElementById('logout-btn');

const commonOffensesBody = document.getElementById('common-offenses-body');
const repeatOffendersBody = document.getElementById('repeat-offenders-body');
const reportTermSelect = document.getElementById('report-term-select');
const reportTermNote = document.getElementById('report-term-note');

const likesBody = document.getElementById('likes-body');
const likesSummary = document.getElementById('likes-summary');
const exportLikesBtn = document.getElementById('export-likes-btn');

const rangeForm = document.getElementById('range-form');
const rangeStart = document.getElementById('range-start');
const rangeEnd = document.getElementById('range-end');
const rangeSummary = document.getElementById('range-summary');
const rangeBody = document.getElementById('range-body');

const permissionRangeForm = document.getElementById('permission-range-form');
const permissionRangeStart = document.getElementById('permission-range-start');
const permissionRangeEnd = document.getElementById('permission-range-end');
const permissionRangeSummary = document.getElementById('permission-range-summary');
const permissionRangeBody = document.getElementById('permission-range-body');

// ------------------------------------------------------------
// Session guard
// ------------------------------------------------------------
async function requireSession() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) {
    window.location.href = '../';
    return null;
  }

  const { data: profile, error } = await supabase
    .from('profiles')
    .select('role, status, first_name, last_name')
    .eq('id', session.user.id)
    .single();

  if (error || !profile || profile.status !== 'active') {
    await supabase.auth.signOut();
    window.location.href = '../';
    return null;
  }

  return profile;
}

function renderIdentity(profile) {
  userNameEl.textContent = `${profile.first_name} ${profile.last_name}`.trim() || 'User';
  userRoleEl.textContent = profile.role.replace('_', ' ');
  return applyRoleNav(profile.role);
}

logoutBtn.addEventListener('click', async () => {
  await supabase.auth.signOut();
  window.location.href = '../';
});

// Auto sign-out after 5 minutes of inactivity, same protection as
// the parent portal — guards against a shared/office computer being
// left signed in and unattended.
startInactivityLogout({
  timeoutMs: 5 * 60 * 1000,
  onTimeout: async () => {
    await supabase.auth.signOut();
    window.location.href = '../';
  },
});

// ------------------------------------------------------------
// Most common offenses
//
// p_term is null (→ "Current term" in the dropdown) by default,
// which the RPC treats as "use whatever term is active right now"
// — see get_current_term() / migration 0018_term_history_reports.
// Picking a specific term looks back at that term's data instead;
// nothing is ever deleted when a new term starts (migration
// 0015_academic_terms.sql), so past terms stay fully queryable.
// ------------------------------------------------------------
async function loadCommonOffenses(term) {
  commonOffensesBody.innerHTML = `<tr><td colspan="4" class="data-table__empty">Loading…</td></tr>`;
  const { data, error } = await supabase.rpc('get_most_common_offenses', { p_limit: 10, p_term: term || null });

  if (error || !data) {
    console.error('Failed to load common offenses:', error);
    commonOffensesBody.innerHTML = `<tr><td colspan="4" class="data-table__empty">Could not load this report.</td></tr>`;
    return;
  }

  if (data.length === 0) {
    commonOffensesBody.innerHTML = `<tr><td colspan="4" class="data-table__empty">No incidents recorded yet.</td></tr>`;
    return;
  }

  commonOffensesBody.innerHTML = data.map((o) => `
    <tr>
      <td>${escapeHtml(o.offense_title)}</td>
      <td>${escapeHtml(o.category_name)}</td>
      <td>${o.times_recorded}</td>
      <td class="data-table__deduction">−${o.total_deductions}</td>
    </tr>
  `).join('');
}

// ------------------------------------------------------------
// Top repeated offenders
// ------------------------------------------------------------
async function loadRepeatOffenders(term) {
  repeatOffendersBody.innerHTML = `<tr><td colspan="4" class="data-table__empty">Loading…</td></tr>`;
  const { data, error } = await supabase.rpc('get_top_repeated_offenders', { p_limit: 10, p_term: term || null });

  if (error || !data) {
    console.error('Failed to load repeat offenders:', error);
    repeatOffendersBody.innerHTML = `<tr><td colspan="4" class="data-table__empty">Could not load this report.</td></tr>`;
    return;
  }

  if (data.length === 0) {
    repeatOffendersBody.innerHTML = `<tr><td colspan="4" class="data-table__empty">No incidents recorded yet.</td></tr>`;
    return;
  }

  // A past term shows the marks saved when it ended, not today's marks.
  if (term && term !== await getCurrentTerm()) {
    const { data: saved, error: savedError } = await supabase
      .from('term_student_marks')
      .select('student_id, marks')
      .eq('term', term)
      .in('student_id', data.map((s) => s.student_id))
      .order('saved_at', { ascending: false });
    const marks = new Map();
    if (!savedError) saved.forEach((r) => { if (!marks.has(r.student_id)) marks.set(r.student_id, r.marks); });
    data.forEach((s) => { s.current_marks = marks.get(s.student_id) ?? '\u2014'; });
  }

  repeatOffendersBody.innerHTML = data.map((s) => `
    <tr>
      <td>${escapeHtml(s.full_name)}</td>
      <td>${escapeHtml(s.class_name ?? 'Unassigned')}</td>
      <td>${s.total_incidents}</td>
      <td>${s.current_marks}</td>
    </tr>
  `).join('');
}

// ------------------------------------------------------------
// Students ranked by likes — whole school
//
// Likes are term-scoped (student_likes.term) and are deleted when a
// student loses marks (see js/students.js), so this ranking only
// ever contains students whose likes are still standing. Follows the
// Term selector above; "Current term" resolves to the active term.
// Rows are fetched in pages of 1000 because Supabase caps a single
// request at 1000 rows and a whole school can exceed that.
// ------------------------------------------------------------
const PAGE_SIZE = 1000;
let likesRanking = [];       // full ranked list for the selected term
let likesRankingTerm = '';   // term the list above was built for

async function fetchAllRows(buildQuery) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await buildQuery().range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

async function buildLikesRanking(term) {
  const resolvedTerm = term || await getCurrentTerm();

  const likes = await fetchAllRows(() =>
    supabase.from('student_likes').select('id, student_id').eq('term', resolvedTerm).order('id')
  );

  const counts = new Map();
  likes.forEach((l) => counts.set(l.student_id, (counts.get(l.student_id) ?? 0) + 1));

  if (counts.size === 0) return { term: resolvedTerm, ranked: [] };

  const students = await fetchAllRows(() =>
    supabase
      .from('students')
      .select('id, student_number, first_name, last_name, gender, current_marks, classes ( class_name )')
      .eq('status', 'active')
      .order('id')
  );

  // Likes are only "active" while the student still has full marks.
  // For the current term we enforce that here too (marks are a live
  // balance, so this can't be applied to past terms), as a safety net
  // on top of the database cleanup in migration 0021.
  const isCurrentTerm = resolvedTerm === await getCurrentTerm();

  // Misconduct on record in the selected term (non-voided incidents)
  // also disqualifies a student, for ANY term — so a past term's
  // ranking never lists someone who was disciplined that term, even
  // though marks are only a live balance and can't prove it.
  const incidents = await fetchAllRows(() =>
    supabase.from('incidents').select('id, student_id').eq('term', resolvedTerm).eq('is_voided', false).order('id')
  );
  const withMisconduct = new Set(incidents.map((i) => i.student_id));

  const ranked = students
    .filter((s) => counts.has(s.id))
    .filter((s) => !withMisconduct.has(s.id))
    .filter((s) => !isCurrentTerm || Number(s.current_marks) === 40)
    .map((s) => ({
      student_number: s.student_number,
      first_name: s.first_name,
      last_name: s.last_name,
      class_name: s.classes?.class_name ?? 'Unassigned',
      current_marks: s.current_marks,
      like_count: counts.get(s.id),
    }))
    .sort((a, b) =>
      b.like_count - a.like_count ||
      a.class_name.localeCompare(b.class_name) ||
      a.last_name.localeCompare(b.last_name) ||
      a.first_name.localeCompare(b.first_name)
    );

  // Competition ranking: equal likes share a rank (1, 2, 2, 4 …).
  ranked.forEach((s, i) => {
    s.rank = i > 0 && s.like_count === ranked[i - 1].like_count ? ranked[i - 1].rank : i + 1;
  });

  return { term: resolvedTerm, ranked };
}

async function loadLikesRanking(term) {
  exportLikesBtn.disabled = true;
  likesBody.innerHTML = `<tr><td colspan="5" class="data-table__empty">Loading…</td></tr>`;

  try {
    const { term: resolvedTerm, ranked } = await buildLikesRanking(term);
    likesRanking = ranked;
    likesRankingTerm = resolvedTerm;

    likesSummary.hidden = false;
    likesSummary.innerHTML = `<strong>${ranked.length}</strong> student${ranked.length === 1 ? '' : 's'} with likes in ${TERM_LABELS[resolvedTerm]}.`;

    if (ranked.length === 0) {
      likesBody.innerHTML = `<tr><td colspan="5" class="data-table__empty">No likes recorded in this term yet.</td></tr>`;
      return;
    }

    likesBody.innerHTML = ranked.slice(0, 10).map((s) => `
      <tr>
        <td>${s.rank}</td>
        <td>${escapeHtml(s.first_name)} ${escapeHtml(s.last_name)}</td>
        <td>${escapeHtml(s.student_number)}</td>
        <td>${escapeHtml(s.class_name)}</td>
        <td>${s.like_count}</td>
      </tr>
    `).join('');
    exportLikesBtn.disabled = false;
  } catch (err) {
    console.error('Failed to load likes ranking:', err);
    likesRanking = [];
    likesSummary.hidden = true;
    likesBody.innerHTML = `<tr><td colspan="5" class="data-table__empty">Could not load this report.</td></tr>`;
  }
}

exportLikesBtn.addEventListener('click', () => {
  if (likesRanking.length === 0) return;

  const headers = ['Rank', 'Student SDMS', 'First name', 'Last name', 'Class', 'Likes', 'Current marks'];
  const rows = likesRanking.map((s) => [
    s.rank, s.student_number, s.first_name, s.last_name, s.class_name, s.like_count, s.current_marks,
  ]);

  const sheet = XLSX.utils.aoa_to_sheet([
    [`Students ranked by likes — whole school (${TERM_LABELS[likesRankingTerm]})`],
    [],
    headers,
    ...rows,
  ]);
  sheet['!cols'] = [{ wch: 6 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 18 }, { wch: 8 }, { wch: 14 }];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Likes ranking');
  XLSX.writeFile(workbook, `students-ranked-by-likes-${likesRankingTerm}-${new Date().toISOString().slice(0, 10)}.xlsx`);
});

reportTermSelect.addEventListener('change', async () => {
  const term = reportTermSelect.value;
  const label = term ? TERM_LABELS[term] : TERM_LABELS[await getCurrentTerm()] + ' (current)';
  reportTermNote.textContent = `Showing the offense and repeat-offender reports below for ${label}. Old terms' data isn't deleted when a new term starts — pick a term above to look back.`;
  await Promise.all([loadCommonOffenses(term), loadRepeatOffenders(term), loadLikesRanking(term)]);
});

// ------------------------------------------------------------
// Date-range report
// ------------------------------------------------------------
rangeForm.addEventListener('submit', async (e) => {
  e.preventDefault();

  const start = rangeStart.value;
  const end = rangeEnd.value;

  if (!start || !end) return;

  if (start > end) {
    rangeSummary.hidden = false;
    rangeSummary.textContent = 'The start date must be before the end date.';
    return;
  }

  rangeBody.innerHTML = `<tr><td colspan="7" class="data-table__empty">Loading…</td></tr>`;

  const { data, error } = await supabase.rpc('get_incidents_by_date_range', {
    p_start_date: start,
    p_end_date: end,
  });

  if (error) {
    console.error('Failed to load date range report:', error);
    rangeBody.innerHTML = `<tr><td colspan="7" class="data-table__empty">Could not load this report.</td></tr>`;
    rangeSummary.hidden = true;
    return;
  }

  if (!data || data.length === 0) {
    rangeBody.innerHTML = `<tr><td colspan="7" class="data-table__empty">No incidents in this date range.</td></tr>`;
    rangeSummary.hidden = false;
    rangeSummary.innerHTML = `<strong>0</strong> incidents found.`;
    return;
  }

  const totalDeductions = data.reduce((sum, row) => sum + row.deduction_applied, 0);
  rangeSummary.hidden = false;
  rangeSummary.innerHTML = `<strong>${data.length}</strong> incidents found · <strong>${totalDeductions}</strong> total points deducted.`;

  rangeBody.innerHTML = data.map((row) => `
    <tr>
      <td>${formatDate(row.incident_date)}</td>
      <td>${escapeHtml(row.student_name)}</td>
      <td>${escapeHtml(row.class_name ?? 'Unassigned')}</td>
      <td>${escapeHtml(row.offense_title)}</td>
      <td>${escapeHtml(row.category_name)}</td>
      <td class="data-table__deduction">−${row.deduction_applied}</td>
      <td>${escapeHtml(row.teacher_name)}</td>
    </tr>
  `).join('');
});

// ------------------------------------------------------------
// Permission requests by date range — e.g. set From/To to the
// term's start/end for a full-term list of students who got
// permission (or a single day for a daily check).
// ------------------------------------------------------------
permissionRangeForm.addEventListener('submit', async (e) => {
  e.preventDefault();

  const start = permissionRangeStart.value;
  const end = permissionRangeEnd.value;

  if (!start || !end) return;

  if (start > end) {
    permissionRangeSummary.hidden = false;
    permissionRangeSummary.textContent = 'The start date must be before the end date.';
    return;
  }

  permissionRangeBody.innerHTML = `<tr><td colspan="6" class="data-table__empty">Loading…</td></tr>`;

  const { data, error } = await supabase.rpc('get_permission_requests_by_date_range', {
    p_start_date: start,
    p_end_date: end,
  });

  if (error) {
    console.error('Failed to load permission requests range report:', error);
    permissionRangeBody.innerHTML = `<tr><td colspan="6" class="data-table__empty">Could not load this report.</td></tr>`;
    permissionRangeSummary.hidden = true;
    return;
  }

  if (!data || data.length === 0) {
    permissionRangeBody.innerHTML = `<tr><td colspan="6" class="data-table__empty">No permission requests in this date range.</td></tr>`;
    permissionRangeSummary.hidden = false;
    permissionRangeSummary.innerHTML = `<strong>0</strong> requests found.`;
    return;
  }

  const approvedCount = data.filter((row) => row.status === 'approved').length;
  permissionRangeSummary.hidden = false;
  permissionRangeSummary.innerHTML = `<strong>${data.length}</strong> requests found · <strong>${approvedCount}</strong> approved.`;

  permissionRangeBody.innerHTML = data.map((row) => `
    <tr>
      <td>${formatDate(row.request_date)}</td>
      <td>${escapeHtml(row.student_name)}</td>
      <td>${escapeHtml(row.class_name ?? 'Unassigned')}</td>
      <td><span class="status-badge status-badge--${escapeHtml(row.status)}">${escapeHtml(row.status)}</span></td>
      <td>${escapeHtml(row.reason ?? '—')}</td>
      <td>${escapeHtml(row.staff_note ?? '—')}</td>
    </tr>
  `).join('');
});

// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------
function formatDate(isoDate) {
  if (!isoDate) return '—';
  return new Date(isoDate).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

function firstAndLastOfMonth() {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return [first.toISOString().slice(0, 10), last.toISOString().slice(0, 10)];
}

// ------------------------------------------------------------
// Boot
// ------------------------------------------------------------
(async function init() {
  const profile = await requireSession();
  if (!profile) return;

  if (!renderIdentity(profile)) return;

  const [firstOfMonth, lastOfMonth] = firstAndLastOfMonth();
  rangeStart.value = firstOfMonth;
  rangeEnd.value = lastOfMonth;

  await Promise.all([loadCommonOffenses(), loadRepeatOffenders(), loadLikesRanking()]);
})();
