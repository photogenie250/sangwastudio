// ============================================================
// SDMS — Shared sidebar role visibility
//
// The two roles actually in use on this account are teacher and
// head_teacher (administrator still exists for setup/support).
//
// - head_teacher: full access, same as administrator — sees
//   every sidebar link (including Announcements, which only
//   head_teacher/administrator can post from) and every page's
//   edit/delete controls.
// - teacher: scoped to the Students page, the Dashboard, and
//   Counseling. The only things a teacher account can do school-wide
//   are remove marks (record an incident) and like a student for
//   good behavior, both on the Students page (open a student's
//   profile, then use the panels there). The Dashboard is also
//   visible read-only, so teachers can check the day's class
//   standing (girls/boys/total per class and who has an approved
//   permission) without needing discipline-teacher/head-teacher
//   access. Counseling is visible too, but counseling.js further
//   scopes what a teacher sees there to only the case(s) assigned
//   to them (assigned_teacher_id) — a teacher does not see the
//   full eligible-students list or every logged session, only their
//   own assignment and the ability to write it up. Their sidebar
//   shows only "Dashboard", "Students" and "Counseling", and if
//   they load (or link-hop, or type in the address bar) anything
//   else, applyRoleNav sends them straight back to Students.
//
// Recording an incident is a single, system-wide flow now: there
// is no separate "Incidents" page anymore — every role records an
// incident the same way, from the student's profile on the
// Students page.
//
// discipline_teacher keeps its narrower existing scope (every
// page except Classes/Offenses/Users).
//
// This does NOT replace access control — every page still
// guards itself (and RLS is the real security boundary). This
// is UX only: it keeps a teacher from wandering into pages that
// aren't meant for their role, it isn't what actually stops them
// from reading or writing anything there.
// ============================================================

const ADMIN_ONLY_HREFS = ['../classes/', '../offenses/', '../users/'];
const HEAD_TEACHER_ONLY_HREFS = ['../announcements/'];
const FULL_ACCESS_ROLES = ['administrator', 'head_teacher'];
const TEACHER_ALLOWED_HREFS = ['../students/', '../dashboard-admin/', '../counseling/'];

// Returns true if the current page is one this role is allowed to
// be on (after hiding/trimming the sidebar to match); false if the
// caller has already been redirected away and should stop loading
// page data.
export function applyRoleNav(role) {
  const activeLink = document.querySelector('.sidebar__link--active');
  const currentHref = activeLink?.getAttribute('href') ?? null;

  // Student logins is for the administrator only.
  if (role !== 'administrator') document.querySelector('.sidebar__link[href="../logins/"]')?.remove();

  if (role === 'teacher') {
    document.querySelectorAll('.sidebar__link').forEach((link) => {
      const href = link.getAttribute('href');
      if (!TEACHER_ALLOWED_HREFS.includes(href)) link.remove();
    });

    if (currentHref && !TEACHER_ALLOWED_HREFS.includes(currentHref)) {
      window.location.href = '../students/';
      return false;
    }
    return true;
  }

  if (FULL_ACCESS_ROLES.includes(role)) return true; // nothing to hide

  document.querySelectorAll('.sidebar__link').forEach((link) => {
    const href = link.getAttribute('href');
    if (ADMIN_ONLY_HREFS.includes(href) || HEAD_TEACHER_ONLY_HREFS.includes(href)) {
      link.remove();
    }
  });
  return true;
}
