import { supabase } from './supabase-client.js';
import { startInactivityLogout } from './inactivity-logout.js';
import { applyRoleNav } from './role-nav.js';


const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const when = (t) => t ? new Date(t).toLocaleString('en-GB', { timeZone: 'Africa/Kigali', dateStyle: 'medium', timeStyle: 'short' }) : 'Never';
const pct = (a, b) => b ? Math.round((a / b) * 100) + '%' : '—';
let report = null;

async function signOut() { await supabase.auth.signOut(); window.location.href = '../'; }
$('logout-btn').addEventListener('click', signOut);
startInactivityLogout({ timeoutMs: 5 * 60 * 1000, onTimeout: signOut });

function visibleStudents() {
  const f = $('filter').value;
  const weekAgo = Date.now() - 7 * 864e5;
  return report.students.filter((s) => f === 'never' ? !s.visits : f === 'week' ? s.last_login && Date.parse(s.last_login) > weekAgo : true);
}

function renderStudents() {
  const rows = visibleStudents();
  $('student-body').innerHTML = rows.length
    ? rows.map((s) => `<tr><td>${esc(s.first_name)} ${esc(s.last_name)}</td><td>${esc(s.class_name)}</td><td>${esc(s.student_number)}</td><td>${when(s.last_login)}</td><td>${s.visits}</td></tr>`).join('')
    : '<tr><td colspan="5" class="data-table__empty">No students match.</td></tr>';
}
$('filter').addEventListener('change', () => report && renderStudents());

$('export-btn').addEventListener('click', () => {
  if (!window.XLSX) return;
  const sheet = XLSX.utils.json_to_sheet(visibleStudents().map((s) => ({
    Student: `${s.first_name} ${s.last_name}`, Class: s.class_name, Code: s.student_number, 'Last login': when(s.last_login), Visits: s.visits,
  })));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Logins');
  XLSX.writeFile(book, 'student-logins.xlsx');
});

async function init() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) { window.location.href = '../'; return; }
  const { data: p } = await supabase.from('profiles').select('role, status, first_name, last_name').eq('id', session.user.id).single();
  if (!p || p.status !== 'active') return signOut();
  $('user-name').textContent = `${p.first_name} ${p.last_name}`.trim() || 'User';
  $('user-role').textContent = p.role.replace('_', ' ');
  if (!applyRoleNav(p.role)) return;
  if (p.role !== 'administrator') { window.location.href = '../dashboard-admin/'; return; }

  const { data, error } = await supabase.rpc('get_student_login_report');
  if (error) { console.error(error); $('summary').textContent = 'Could not load the login report. Refresh to try again.'; return; }
  report = data;
  $('summary').textContent = `Today: ${data.today} · Last 7 days: ${data.week} of ${data.total} (${pct(data.week, data.total)}) · Ever: ${data.ever} (${pct(data.ever, data.total)}) · `
    + (data.tracking_since ? `Recording since ${when(data.tracking_since)}` : 'No logins recorded yet');
  $('class-body').innerHTML = data.classes.map((c) => `<tr><td>${esc(c.class_name)}</td><td>${c.total}</td><td>${c.ever}</td><td>${c.week}</td><td>${pct(c.week, c.total)}</td></tr>`).join('');
  renderStudents();
  $('export-btn').disabled = false;
}
init();
