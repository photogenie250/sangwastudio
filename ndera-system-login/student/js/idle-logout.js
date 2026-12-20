// Auto log-out of the student/parent dashboard after a period of inactivity.
// 10 minutes with no touch / click / key / scroll -> signed out.
// A warning with a "Komeza" (Continue) button shows for the last minute.
const IDLE_MS = 10 * 60 * 1000;   // total idle time allowed
const WARN_MS = 60 * 1000;        // warning shown during the last minute
const FLAG_KEY = 'sdms-idle-logout';

let lastActivity = Date.now();
let warnEl = null;
let warnCount = null;
let done = false;

function buildWarning() {
  warnEl = document.createElement('div');
  warnEl.setAttribute('role', 'alertdialog');
  warnEl.setAttribute('aria-live', 'assertive');
  warnEl.hidden = true;
  warnEl.style.cssText = 'position:fixed;left:12px;right:12px;bottom:max(12px,env(safe-area-inset-bottom,0px));' +
    'z-index:9999;max-width:420px;margin:0 auto;padding:14px 16px;border-radius:14px;' +
    'background:#1f2937;color:#fff;box-shadow:0 8px 28px rgba(0,0,0,.35);' +
    'font:500 14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:flex;gap:12px;align-items:center;justify-content:space-between;';
  const txt = document.createElement('span');
  txt.innerHTML = 'Urasohoka mu masegonda <b></b> kubera umutekano w\'amakuru y\'uyumunyeshuri!';
  warnCount = txt.querySelector('b');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Komeza';
  btn.style.cssText = 'flex:none;border:0;border-radius:10px;padding:9px 16px;font:inherit;font-weight:700;' +
    'background:#fff;color:#111827;cursor:pointer;';
  btn.addEventListener('click', markActive);
  warnEl.append(txt, btn);
  document.body.appendChild(warnEl);
}

function markActive() {
  if (done) return;
  lastActivity = Date.now();
  if (warnEl) warnEl.hidden = true;
}

let lastMove = 0;
function onMove() {                       // throttle mousemove
  const now = Date.now();
  if (now - lastMove > 1000) { lastMove = now; markActive(); }
}

function logoutNow() {
  if (done) return;
  done = true;
  try { sessionStorage.setItem(FLAG_KEY, '1'); } catch (_) {}
  window.dispatchEvent(new Event('sdms-logout'));   // handled by parent-dashboard.js
}

function tick() {
  if (done) return;
  const idle = Date.now() - lastActivity;   // wall-clock: also catches a sleeping phone / background tab
  if (idle >= IDLE_MS) return logoutNow();
  if (idle >= IDLE_MS - WARN_MS) {
    if (!warnEl) buildWarning();
    warnCount.textContent = String(Math.max(1, Math.ceil((IDLE_MS - idle) / 1000)));
    warnEl.hidden = false;
  }
}

['mousedown', 'keydown', 'touchstart', 'wheel', 'scroll', 'click'].forEach((ev) =>
  window.addEventListener(ev, markActive, { passive: true, capture: true }));
window.addEventListener('mousemove', onMove, { passive: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
window.addEventListener('pageshow', tick);
setInterval(tick, 1000);
