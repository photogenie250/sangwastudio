// ============================================================
// SDMS — Evaluation
// Insert / correct mark sheets by class, and export them to
// Excel (a single class, or every class in one workbook).
// ============================================================
import { supabase } from './supabase-client.js';
import { startInactivityLogout } from './inactivity-logout.js';
import { applyRoleNav } from './role-nav.js';
import { getCurrentTerm, TERM_LABELS } from './term.js';

const userNameEl = document.getElementById('user-name');
const userRoleEl = document.getElementById('user-role');
const logoutBtn = document.getElementById('logout-btn');
const readonlyNotice = document.getElementById('readonly-notice');

const classSelect = document.getElementById('eval-class-select');
const termInput = document.getElementById('eval-term-input');
const termViewSelect = document.getElementById('eval-term-view');
const emptyState = document.getElementById('eval-empty-state');
const evalSheet = document.getElementById('eval-sheet');
const sheetTitle = document.getElementById('eval-sheet-title');
const sheetBody = document.getElementById('eval-sheet-body');
const evalBanner = document.getElementById('eval-banner');

const statCount = document.getElementById('eval-stat-count');
const statAverage = document.getElementById('eval-stat-average');
const statBelow = document.getElementById('eval-stat-below');

const saveBtn = document.getElementById('save-marks-btn');
const exportClassBtn = document.getElementById('export-class-btn');
const exportAllBtn = document.getElementById('export-all-btn');

const LOW_MARKS_THRESHOLD = 28;
const FULL_MARKS = 40;

// ------------------------------------------------------------
// Evaluation rule (applied per class, on the raw current_marks):
//   - Class average = mean of the class's marks.
//   - A student who never lost marks (40), or who lost marks but is
//     still ABOVE the class average, is evaluated at the class average.
//   - A student at or below the class average keeps their own marks;
//     those marks stay on the evaluation sheet only.
// Stored current_marks are never changed by this — it only decides
// the "Evaluated marks" shown on the sheet and in the Excel export.
// ------------------------------------------------------------
function classAverage(students) {
  if (!students.length) return 0;
  const total = students.reduce((sum, s) => sum + (Number(s.current_marks) || 0), 0);
  return total / students.length;
}

function evaluateStudent(student, average) {
  const marks = Number(student.current_marks) || 0;
  const lostNone = marks >= FULL_MARKS;
  if (lostNone || marks > average) {
    return { evaluated: average, basis: lostNone ? 'Full marks → class average' : 'Above average → class average' };
  }
  return { evaluated: marks, basis: 'At/below average → own marks (sheet only)' };
}

function fmt(n) {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

let canEdit = false;
let classesCache = [];
let currentClass = null;
let studentsCache = [];      // rows currently loaded for the selected class
let dirtyIds = new Set();    // student ids with an unsaved marks change
let currentTermValue = null; // e.g. 'term2' — the live term
let viewingTerm = '';        // '' = live marks; otherwise a past term's saved marks

// A past term is a saved record (taken when the next term started), so
// it is view/export only. Only the live current term can be edited.
function isViewingSnapshot() {
  return viewingTerm !== '' && viewingTerm !== currentTermValue;
}

// Loads the marks rows for a class (or all classes when classId is
// null) in the shape the sheet needs, from live marks or from the
// term's saved snapshot.
async function fetchSheetRows(classId) {
  if (!isViewingSnapshot()) {
    let q = supabase
      .from('students')
      .select('id, student_number, first_name, last_name, status, current_marks, class_id')
      .order('first_name')
      .order('last_name');
    if (classId) q = q.eq('class_id', classId);
    return q;
  }

  // Saved marks are append-only: a term can have more than one saved
  // batch (e.g. next year's Term 1). Read newest first, in pages of
  // 1000 (the per-request cap), and keep each student's latest row.
  const saved = [];
  for (let from = 0; ; from += 1000) {
    const { data: page, error: pageError } = await supabase
      .from('term_student_marks')
      .select('id, student_id, marks, class_id, saved_at, student:students ( id, student_number, first_name, last_name, status )')
      .eq('term', viewingTerm)
      .order('saved_at', { ascending: false })
      .order('id')
      .range(from, from + 999);
    if (pageError) return { data: null, error: pageError };
    saved.push(...(page ?? []));
    if (!page || page.length < 1000) break;
  }

  const seen = new Set();
  const latest = saved.filter((r) => {
    if (seen.has(r.student_id)) return false;
    seen.add(r.student_id);
    return true;
  });
  const data = classId ? latest.filter((r) => r.class_id === classId) : latest;
  const error = null;
  const rows = data
    .filter((r) => r.student)
    .map((r) => ({ ...r.student, current_marks: r.marks, class_id: r.class_id }))
    .sort((a, b) => a.first_name.localeCompare(b.first_name) || a.last_name.localeCompare(b.last_name));
  return { data: rows, error: null };
}

// ------------------------------------------------------------
// Session guard — any active, authenticated role can view;
// only administrators, teachers, and discipline teachers can save.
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
// Classes dropdown
// ------------------------------------------------------------
async function loadClasses() {
  const { data, error } = await supabase
    .from('classes')
    .select('id, class_name, level, academic_year')
    .order('academic_year', { ascending: false })
    .order('class_name');

  if (error || !data) {
    showBanner('Could not load the class list.', 'error');
    return;
  }

  classesCache = data;
  classSelect.innerHTML = '<option value="">Select a class…</option>' +
    data.map((c) => `<option value="${c.id}">${escapeHtml(c.class_name)} · ${escapeHtml(c.academic_year)}</option>`).join('');
}

classSelect.addEventListener('change', async () => {
  const id = classSelect.value;
  if (!id) {
    currentClass = null;
    emptyState.hidden = false;
    evalSheet.hidden = true;
    return;
  }

  currentClass = classesCache.find((c) => c.id === id) || null;
  await loadMarkSheet(id);
});

termViewSelect.addEventListener('change', async () => {
  viewingTerm = termViewSelect.value;
  if (isViewingSnapshot()) termInput.value = TERM_LABELS[viewingTerm];
  else termInput.value = TERM_LABELS[currentTermValue] ?? '';
  if (currentClass) await loadMarkSheet(currentClass.id);
});

// ------------------------------------------------------------
// Mark sheet — load students for the selected class
// ------------------------------------------------------------
async function loadMarkSheet(classId) {
  emptyState.hidden = true;
  evalSheet.hidden = false;
  evalBanner.hidden = true;
  dirtyIds.clear();
  saveBtn.disabled = true;
  sheetBody.innerHTML = `<tr><td colspan="7" class="data-table__empty">Loading…</td></tr>`;

  const { data, error } = await fetchSheetRows(classId);

  if (error || !data) {
    sheetBody.innerHTML = `<tr><td colspan="7" class="data-table__empty">Could not load this class.</td></tr>`;
    return;
  }

  studentsCache = data;
  const termNote = isViewingSnapshot() ? ` · ${TERM_LABELS[viewingTerm]} (saved)` : '';
  sheetTitle.textContent = (currentClass ? `Mark sheet — ${currentClass.class_name}` : 'Mark sheet') + termNote;
  if (isViewingSnapshot() && data.length === 0) {
    showBanner(`No saved marks for ${TERM_LABELS[viewingTerm]} in this class yet. They are saved automatically when the next term is started.`, 'error');
  }
  renderSheet();
  renderSummary();
}

function renderSheet() {
  if (studentsCache.length === 0) {
    sheetBody.innerHTML = `<tr><td colspan="7" class="data-table__empty">No students in this class yet.</td></tr>`;
    return;
  }

  const avg = classAverage(studentsCache);
  sheetBody.innerHTML = studentsCache.map((s, i) => {
    const ev = evaluateStudent(s, avg);
    return `
    <tr data-id="${s.id}">
      <td class="eval-row-index">${i + 1}</td>
      <td>${escapeHtml(s.student_number)}</td>
      <td>${escapeHtml(s.first_name)} ${escapeHtml(s.last_name)}</td>
      <td><span class="status-badge${s.status !== 'active' ? ' status-badge--' + s.status : ''}">${escapeHtml(s.status)}</span></td>
      <td>
        <input
          type="number"
          class="eval-marks-input${s.current_marks < LOW_MARKS_THRESHOLD ? ' eval-marks-input--low' : ''}"
          data-id="${s.id}"
          value="${s.current_marks}"
          min="0"
          step="1"
          ${canEdit && !isViewingSnapshot() ? '' : 'disabled'}
        >
      </td>
      <td class="eval-evaluated" data-evaluated-for="${s.id}">${fmt(ev.evaluated)}</td>
      <td class="eval-basis" data-basis-for="${s.id}">${escapeHtml(ev.basis)}</td>
    </tr>
  `;
  }).join('');

  sheetBody.querySelectorAll('.eval-marks-input').forEach((input) => {
    input.addEventListener('input', onMarksInputChange);
  });
}

function onMarksInputChange(e) {
  const id = e.target.dataset.id;
  const value = Number(e.target.value);
  const student = studentsCache.find((s) => s.id === id);
  if (!student) return;

  const original = student._original ?? student.current_marks;
  student._original = original;

  const row = e.target.closest('tr');
  if (Number.isFinite(value) && value !== original) {
    dirtyIds.add(id);
    row.classList.add('eval-row--dirty');
  } else {
    dirtyIds.delete(id);
    row.classList.remove('eval-row--dirty');
  }

  e.target.classList.toggle('eval-marks-input--low', Number.isFinite(value) && value < LOW_MARKS_THRESHOLD);
  student.current_marks = Number.isFinite(value) ? value : student.current_marks;

  saveBtn.disabled = dirtyIds.size === 0;
  refreshEvaluatedCells();
  renderSummary();
}

// Class average moves whenever any mark changes, so every row's
// evaluated marks are recomputed (without re-rendering the inputs,
// which would steal focus while typing).
function refreshEvaluatedCells() {
  const avg = classAverage(studentsCache);
  studentsCache.forEach((s) => {
    const ev = evaluateStudent(s, avg);
    const evalCell = sheetBody.querySelector(`[data-evaluated-for="${s.id}"]`);
    const basisCell = sheetBody.querySelector(`[data-basis-for="${s.id}"]`);
    if (evalCell) evalCell.textContent = fmt(ev.evaluated);
    if (basisCell) basisCell.textContent = ev.basis;
  });
}

function renderSummary() {
  const count = studentsCache.length;
  statCount.textContent = count;

  if (count === 0) {
    statAverage.textContent = '—';
    statBelow.textContent = '—';
    return;
  }

  const total = studentsCache.reduce((sum, s) => sum + (Number(s.current_marks) || 0), 0);
  statAverage.textContent = (total / count).toFixed(1);
  statBelow.textContent = studentsCache.filter((s) => Number(s.current_marks) < LOW_MARKS_THRESHOLD).length;
}

// ------------------------------------------------------------
// Save changes — insert/update the marks that were edited
// ------------------------------------------------------------
saveBtn.addEventListener('click', async () => {
  if (dirtyIds.size === 0) return;

  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving…';

  const updates = [...dirtyIds].map((id) => {
    const student = studentsCache.find((s) => s.id === id);
    return supabase.from('students').update({ current_marks: student.current_marks }).eq('id', id);
  });

  const results = await Promise.all(updates);
  const failed = results.filter((r) => r.error);

  saveBtn.textContent = 'Save changes';

  if (failed.length > 0) {
    showBanner(`Saved most rows, but ${failed.length} failed to update. Please retry.`, 'error');
  } else {
    showBanner(`Saved marks for ${dirtyIds.size} student${dirtyIds.size === 1 ? '' : 's'}.`, 'success');
  }

  dirtyIds.clear();
  sheetBody.querySelectorAll('.eval-row--dirty').forEach((row) => row.classList.remove('eval-row--dirty'));
  studentsCache.forEach((s) => { s._original = s.current_marks; });
  saveBtn.disabled = true;
});

function showBanner(message, kind) {
  evalBanner.textContent = message;
  evalBanner.className = `inline-banner inline-banner--${kind}`;
  evalBanner.hidden = false;
}

// ------------------------------------------------------------
// Export — current class mark sheet to Excel
// ------------------------------------------------------------
exportClassBtn.addEventListener('click', () => {
  if (!currentClass || studentsCache.length === 0) return;
  const workbook = buildWorkbookForClasses([{ cls: currentClass, students: studentsCache }]);
  const label = termInput.value.trim();
  const filename = `mark-sheet-${slugify(currentClass.class_name)}${label ? '-' + slugify(label) : ''}-${todayStamp()}.xlsx`;
  XLSX.writeFile(workbook, filename);
});

// ------------------------------------------------------------
// Export — every class, one sheet per class, in one workbook
// ------------------------------------------------------------
exportAllBtn.addEventListener('click', async () => {
  exportAllBtn.disabled = true;
  exportAllBtn.textContent = 'Preparing…';

  try {
    if (classesCache.length === 0) await loadClasses();

    const { data: allStudents, error } = await fetchSheetRows(null);

    if (error || !allStudents) {
      showBanner('Could not load students for export.', 'error');
      return;
    }

    const groups = classesCache
      .map((cls) => ({ cls, students: allStudents.filter((s) => s.class_id === cls.id) }))
      .filter((g) => g.students.length > 0);

    if (groups.length === 0) {
      showBanner('No students found to export.', 'error');
      return;
    }

    const workbook = buildWorkbookForClasses(groups);
    const label = termInput.value.trim();
    const filename = `mark-sheets-all-classes${label ? '-' + slugify(label) : ''}-${todayStamp()}.xlsx`;
    XLSX.writeFile(workbook, filename);
  } finally {
    exportAllBtn.disabled = false;
    exportAllBtn.textContent = 'Export all classes';
  }
});

function buildWorkbookForClasses(groups) {
  const workbook = XLSX.utils.book_new();
  const usedNames = new Set();

  groups.forEach(({ cls, students }) => {
    const headers = ['#', 'Student SDMS', 'First name', 'Last name', 'Status', 'Marks', 'Evaluated marks', 'Basis'];
    const avg = classAverage(students);
    const rows = students.map((s, i) => {
      const ev = evaluateStudent(s, avg);
      return [
      i + 1,
      s.student_number,
      s.first_name,
      s.last_name,
      s.status,
      s.current_marks,
      Number(ev.evaluated.toFixed(1)),
      ev.basis,
    ];
    });

    const sheet = XLSX.utils.aoa_to_sheet([
      [`Mark sheet — ${cls.class_name} (${cls.academic_year})`],
      [`Class average: ${avg.toFixed(1)}`],
      headers,
      ...rows,
    ]);
    sheet['!cols'] = [{ wch: 4 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 12 }, { wch: 8 }, { wch: 16 }, { wch: 40 }];

    const sheetName = uniqueSheetName(cls.class_name, usedNames);
    XLSX.utils.book_append_sheet(workbook, sheet, sheetName);
  });

  return workbook;
}

function uniqueSheetName(name, usedNames) {
  // Excel sheet names: max 31 chars, no : \ / ? * [ ]
  let base = (name || 'Class').replace(/[:\\/?*[\]]/g, ' ').trim().slice(0, 31) || 'Class';
  let candidate = base;
  let suffix = 2;
  while (usedNames.has(candidate)) {
    candidate = `${base.slice(0, 28)} ${suffix}`;
    suffix += 1;
  }
  usedNames.add(candidate);
  return candidate;
}

function slugify(str) {
  return str.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

function todayStamp() {
  return new Date().toISOString().slice(0, 10);
}

// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

// ------------------------------------------------------------
// Boot
// ------------------------------------------------------------
(async function init() {
  const profile = await requireSession();
  if (!profile) return;

  if (!renderIdentity(profile)) return;

  canEdit = profile.role === 'administrator' || profile.role === 'discipline_teacher' || profile.role === 'head_teacher';
  if (!canEdit) {
    readonlyNotice.hidden = false;
  }

  // Default the evaluation label to the current term, so a new term
  // starts with its own label (marks have just been reset to 40 too).
  currentTermValue = await getCurrentTerm();
  termInput.value = TERM_LABELS[currentTermValue] ?? '';

  await loadClasses();
})();
