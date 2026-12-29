// Student / parent dashboard — read-only view driven by the
// parent_portal_* RPCs, authenticated by SDMS number + password.
import { supabase, SESSION_KEY } from './supabase-client.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (d) => { try { return new Date(d).toLocaleDateString('en-GB'); } catch { return ''; } };

function getSession() {
  try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch { return null; }
}
export function logout() {
  try { sessionStorage.removeItem(SESSION_KEY); } catch (_) {}
  window.location.replace('../');
}
window.addEventListener('sdms-logout', logout);

function fail(msg) {
  $('loading-state').hidden = true;
  $('content').hidden = true;
  $('error-message').textContent = msg;
  $('error-state').hidden = false;
}

const STATUS_LABEL = { permission: 'Afite uruhushya', active: 'Ari ku ishuri', suspended: 'Yahagaritswe', graduated: 'Yarangije' };

function showMarks(value, max) {
  const known = value !== null && value !== undefined;
  const pct = known ? Math.max(0, Math.min(100, Math.round((value / max) * 100))) : 0;
  const shown = known ? value : '\u2014';
  $('marks-pct').textContent = known ? pct + '%' : '\u2014';
  $('marks-bar').style.width = pct + '%';
  $('marks-fraction').textContent = `${shown} / ${max}`;
  $('behavior-title').textContent = `Amanota y'imyitwarire (${shown}/${max})`;
}

function showIncidents(incidents) {
  $('incidents-table').hidden = !incidents.length;
  $('incidents-empty-state').hidden = !!incidents.length;
  $('incidents-body').innerHTML = incidents.map((i) => `
      <tr${i.is_voided ? ' style="opacity:.55;text-decoration:line-through"' : ''}>
        <td>${fmtDate(i.incident_date)}</td>
        <td>${esc(i.offense_title || '\u2014')}</td>
        <td>${i.is_voided ? '0' : '-' + esc(i.deduction_applied)}</td>
        <td>${esc(i.is_voided ? (i.voided_reason || 'Yakuweho') : (i.comment || ''))}</td>
      </tr>`).join('');
}

// Lets a student look at earlier terms. View only: it never changes the school's term.
function setupTermPicker(current, live) {
  const terms = ['term1', 'term2', 'term3'];
  const at = terms.indexOf(current);
  if (at < 0) return;
  const label = (t) => `Igihembwe cya ${terms.indexOf(t) + 1}`;
  $('hero-term').textContent = label(current);
  const select = $('term-select');
  select.innerHTML = terms.slice(0, at + 1).reverse()
    .map((t) => `<option value="${t}">${label(t)}</option>`).join('');
  $('term-picker').hidden = at === 0;

  select.addEventListener('change', async () => {
    const chosen = select.value;
    if (chosen === current) {
      showMarks(live.marks, live.max);
      showIncidents(live.incidents);
      return;
    }
    const { data, error } = await supabase.rpc('parent_portal_term_records', {
      p_student_number: live.num, p_password: live.password, p_term: chosen,
    });
    if (select.value !== chosen) return; // a newer choice was made meanwhile
    if (error || !data?.found) {
      select.value = current;
      showMarks(live.marks, live.max);
      showIncidents(live.incidents);
      alert('Ntibishobotse kubona amakuru y\'icyo gihembwe. Ongera ugerageze.');
      return;
    }
    showMarks(data.marks, live.max);
    showIncidents(data.incidents);
  });
}

async function init() {
  const session = getSession();
  if (!session?.password) { logout(); return; } // also clears an old year-of-birth session
  const { student_number: num, password } = session;

  const [lookup, likes, ann, photo, perms, term, acad] = await Promise.all([
    supabase.rpc('parent_portal_lookup', { p_student_number: num, p_password: password }),
    supabase.rpc('parent_portal_likes', { p_student_number: num }),
    supabase.rpc('parent_portal_announcements', { p_student_number: num }),
    supabase.rpc('parent_portal_photo', { p_student_number: num }),
    supabase.rpc('parent_portal_permission_requests', { p_student_number: num, p_password: password }),
    supabase.rpc('get_current_term'),
    supabase.rpc('parent_portal_academics', { p_student_number: num, p_password: password }),
  ]);

  if (lookup.error) return fail('Ntibishobotse guhuza na seriveri. Ongera ugerageze nyuma.');
  const data = lookup.data;
  if (!data || !data.found) {
    try { sessionStorage.removeItem(SESSION_KEY); } catch (_) {}
    return fail('Amakuru yawe ntabwo yabonetse. Subira kwinjira.');
  }

  const s = data.student;
  const initials = ((s.first_name || '')[0] || '') + ((s.last_name || '')[0] || '');
  $('student-name').textContent = `${s.first_name} ${s.last_name}`;
  $('student-meta').textContent = `SDMS: ${s.student_number}`;
  $('student-avatar-initials').textContent = initials.toUpperCase() || '—';
  $('topbar-avatar').textContent = initials.toUpperCase() || '—';
  $('student-status').textContent = STATUS_LABEL[s.status] || s.status || '—';
  $('hero-class').textContent = s.class_name;

  const url = photo.data && photo.data.found ? photo.data.photo_url : null;
  if (url) {
    for (const id of ['student-avatar-img', 'topbar-avatar-img']) { $(id).src = url; $(id).hidden = false; }
    $('student-avatar-initials').hidden = true; $('topbar-avatar').hidden = true;
  }

  // Marks
  const max = s.max_marks || 40;
  $('marks-value').textContent = Number(s.current_marks ?? 0);
  showMarks(s.current_marks, max);

  // Likes
  if (likes.data && likes.data.found) $('likes-count').textContent = likes.data.likes_count;

  // Letter warning
  if (data.letter_eligible) {
    $('letter-count-text').textContent = `Umwana afite amakosa ${data.incident_count_active}.`;
    $('letter-card').hidden = false;
  }

  // Incidents (current term)
  showIncidents(data.incidents || []);
  setupTermPicker(term.data, { num, password, max, marks: s.current_marks, incidents: data.incidents || [] });

  // Academic results (percentage + place in class — per term)
  const TERM_LABEL = { term1: 'Term 1', term2: 'Term 2', term3: 'Term 3' };
  const fmtNum = (n) => String(Number(n)).replace(/\.0+$/, '');
  const TERM_ORDER = { term1: 1, term2: 2, term3: 3 };
  // Newest first: latest year, then latest term (the RPC lists terms oldest-first within a year).
  const results = ((acad.data && acad.data.found && acad.data.results) || []).slice().sort((a, b) =>
    String(b.academic_year).localeCompare(String(a.academic_year)) ||
    (TERM_ORDER[b.term] || 0) - (TERM_ORDER[a.term] || 0));
  // Marks of every subject: EU (End of Unit) + ET (End of Term) = total, % and letter grade
  const renderSubjects = (r, open) => {
    const subs = r.subjects || [];
    if (!subs.length) return '';
    const sum = (k) => subs.reduce((a, m) => a + (Number(m[k]) || 0), 0);
    const gcls = (g) => 'grade-' + String(g || '').toLowerCase();
    const rows = subs.map((m) => `
      <div class="subject-row">
        <div class="subject-row__top">
          <span class="subject-row__name">${esc(m.subject)}</span>
          <span class="subject-row__right"><span class="subject-row__pct">${fmtNum(m.percentage)}%</span><span class="grade-badge ${gcls(m.grade)}">${esc(m.grade || '–')}</span></span>
        </div>
        <div class="subject-row__marks">
          <span><em>EU</em> <b>${fmtNum(m.eu)}</b><small>/${fmtNum(m.eu_max)}</small></span>
          <span><em>ET</em> <b>${fmtNum(m.et)}</b><small>/${fmtNum(m.et_max)}</small></span>
          <span><em>Yose</em> <b>${fmtNum(m.total)}</b><small>/${fmtNum(m.max)}</small></span>
        </div>
      </div>`).join('');
    return `
      <details class="subject-details"${open ? ' open' : ''}>
        <summary>Amanota ya buri somo</summary>
        <div class="subject-list">
          ${rows}
          <div class="subject-row subject-row--total">
            <div class="subject-row__top"><span class="subject-row__name">Igiteranyo</span><span class="subject-row__right"><span class="subject-row__pct">${fmtNum(r.percentage)}%</span></span></div>
            <div class="subject-row__marks">
              <span><em>EU</em> <b>${fmtNum(sum('eu'))}</b><small>/${fmtNum(sum('eu_max'))}</small></span>
              <span><em>ET</em> <b>${fmtNum(sum('et'))}</b><small>/${fmtNum(sum('et_max'))}</small></span>
              <span><em>Yose</em> <b>${fmtNum(sum('total'))}</b><small>/${fmtNum(sum('max'))}</small></span>
            </div>
          </div>
        </div>
        <p class="subject-legend"><b>EU</b>: Isuzuma ry'umutwe (End of Unit) · <b>ET</b>: Isuzuma risoza igihembwe (End of Term)</p>
      </details>`;
  };
  if (acad.error) {
    // Don't pretend "no marks yet" when the request actually failed.
    console.error('parent_portal_academics failed:', acad.error);
    $('academic-list').innerHTML = '<p class="dash-empty-note">Ntibishobotse kubona amanota y\'amasomo. Ongera ugerageze nyuma.</p>';
  } else
  $('academic-list').innerHTML = results.length
    ? results.map((r, i) => `
      <div class="academic-term">
        <h3 class="academic-term__name">${TERM_LABEL[r.term] || esc(r.term)} <small>· ${esc(r.academic_year)}</small></h3>
        <div class="academic-term__grid">
          <div class="academic-stat">
            <span class="academic-stat__label">Amanota ku ijana</span>
            <span class="academic-stat__value">${fmtNum(r.percentage)}%</span>
          </div>
          <div class="academic-stat">
            <span class="academic-stat__label">Umwanya mu ishuri</span>
            <span class="academic-stat__value">${r.place}<small> / ${r.class_size}</small></span>
          </div>
        </div>
        ${renderSubjects(r, i === 0)}
      </div>`).join('')
    : '<p class="dash-empty-note">Amanota y\'amasomo ntarashyirwa hano.</p>';

  // Counseling
  const cs = data.counseling_sessions || [];
  $('counseling-list').innerHTML = cs.length
    ? cs.map((c) => `<p><strong>${fmtDate(c.scheduled_date)}</strong> — ${esc(c.reason || '')} <em>(${esc(c.status)})</em></p>`).join('')
    : '<p class="dash-empty-note">Nta bujyanama buriho.</p>';

  // Announcements
  const anns = (ann.data && ann.data.announcements) || [];
  $('announce-list').innerHTML = anns.length
    ? anns.map((a) => `<article class="announce-item"><h3>${esc(a.title)}</h3><p>${esc(a.body)}</p><small>${fmtDate(a.created_at)}</small></article>`).join('')
    : '<p class="dash-empty-note">Nta matangazo ahari.</p>';
  $('notif-list').innerHTML = anns.length
    ? anns.slice(0, 5).map((a) => `<p>${esc(a.title)}</p>`).join('')
    : '<p class="dash-empty-note">Nta makuru mashya.</p>';
  $('bell-dot').hidden = !anns.length;

  // Permission requests
  const reqs = (perms.data && perms.data.requests) || [];
  if (reqs.length) {
    $('permission-list').innerHTML = reqs.map((r) =>
      `<p><strong>${fmtDate(r.created_at)}</strong> — ${esc(r.reason)} <em>(${esc(r.status)})</em>${r.staff_note ? '<br><small>' + esc(r.staff_note) + '</small>' : ''}</p>`).join('');
    $('permission-card').hidden = false;
  }

  const q = new URLSearchParams({ student_name: `${s.first_name} ${s.last_name}`, student_class: s.class_name, student_number: s.student_number });
  $('contact-link').href = '../contact/?' + q;

  $('loading-state').hidden = true;
  $('content').hidden = false;
}

init().catch((e) => { console.error(e); fail('Habaye ikibazo. Ongera ugerageze nyuma.'); });
