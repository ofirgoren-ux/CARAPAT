// =====================================================================
// CARAPAT – אפליקציית ניהול רכב משותף
// כל הכללים העסקיים נאכפים בבסיס הנתונים (supabase/schema.sql).
// הקובץ הזה אחראי על התצוגה ועל שליחת הפעולות.
// =====================================================================

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const sb = window.__CARAPAT_CLIENT__ || createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ---------------------------------------------------------------------
// מצב האפליקציה
// ---------------------------------------------------------------------
const state = {
  me: null,
  profiles: new Map(),
  bookings: [],
  vehicle: null,
  notifications: [],
  day: startOfDay(new Date()),
  view: 'day',
  filter: 'all',
  channel: null,
  loadedRange: null,
};

const DAY_START_HOUR = 6;
const DAY_END_HOUR = 23;
const ACTIVE = ['confirmed', 'needs_driver'];
const VISIBLE = ['confirmed', 'needs_driver', 'pending_admin'];

const CLASS_INFO = {
  operational: { label: 'מבצעי', emoji: '🟠', badge: 'operational-badge' },
  personal: { label: 'אישי', emoji: '🟣', badge: 'personal-badge' },
  unplanned: { label: 'בלת"מ', emoji: '🔴', badge: 'urgent-badge' },
};
const STATUS_LABEL = {
  confirmed: 'מאושר',
  needs_driver: 'ממתין לנהג',
  pending_admin: '⏳ ממתין למנהל',
  rejected: 'לא אושרה',
  cancelled: 'בוטל',
};
const ERRORS = {
  NOT_REGISTERED: 'יש להשלים הרשמה',
  PHONE_TAKEN: 'מספר הטלפון כבר רשום במערכת',
  PHONE_INVALID: 'מספר הטלפון לא תקין',
  NOT_A_DRIVER: 'רק נהג מורשה יכול לבצע פעולה זו',
  DRIVER_INVALID: 'הנהג שנבחר אינו נהג מורשה',
  IN_PAST: 'אי אפשר להזמין זמן שכבר עבר',
  BAD_TIME: 'שעת הסיום חייבת להיות אחרי שעת ההתחלה',
  NOT_AVAILABLE: 'הנסיעה כבר לא זמינה לפעולה הזו',
  FORBIDDEN: 'אין לך הרשאה לפעולה הזו',
  NOT_APPROVER: 'רק בעל תפקיד יכול לבצע פעולה זו',
  NOT_PENDING: 'הבקשה כבר טופלה',
  VEHICLE_BUSY: 'הרכב עדיין רשום אצל נהג אחר',
  LAST_APPROVER: 'חייב להישאר לפחות בעל תפקיד אחד',
  EMPTY: 'יש למלא תיאור',
  ALREADY_REGISTERED: 'המשתמש כבר רשום',
};

// ---------------------------------------------------------------------
// כלי עזר
// ---------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function addMinutes(d, n) { return new Date(d.getTime() + n * 60000); }
function startOfWeek(d) { return addDays(startOfDay(d), -startOfDay(d).getDay()); }
function sameDay(a, b) { return startOfDay(a).getTime() === startOfDay(b).getTime(); }
const pad = (n) => String(n).padStart(2, '0');
function fmtHM(d) { d = new Date(d); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function fmtDate(d) { d = new Date(d); return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`; }
function fmtShortDate(d) { d = new Date(d); return `${d.getDate()}.${d.getMonth() + 1}`; }
const DAY_NAMES = ['א\'', 'ב\'', 'ג\'', 'ד\'', 'ה\'', 'ו\'', 'ש\''];
const DAY_FULL = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
function toDateInput(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function fromInputs(dateStr, timeStr) {
  const [y, m, dd] = dateStr.split('-').map(Number);
  const [h, mi] = timeStr.split(':').map(Number);
  return new Date(y, m - 1, dd, h, mi, 0, 0);
}
function durationText(min) {
  const h = Math.floor(min / 60), m = min % 60;
  const hText = h === 0 ? '' : h === 1 ? 'שעה' : h === 2 ? 'שעתיים' : `${h} שעות`;
  if (!m) return hText;
  if (!h) return `${m} דק'`;
  if (m === 30) return `${hText} וחצי`;
  return `${hText} ו-${m} דק'`;
}
function name(id) { const p = state.profiles.get(id); return p ? `${p.first_name} ${p.last_name}` : ''; }
function firstName(id) { const p = state.profiles.get(id); return p ? p.first_name : ''; }

function errText(err) {
  const msg = (err && (err.message || err.error_description || String(err))) || '';
  for (const code of Object.keys(ERRORS)) if (msg.includes(code)) return ERRORS[code];
  if (/rate limit/i.test(msg)) return 'נשלחו יותר מדי בקשות. נסה שוב בעוד כמה דקות';
  if (/expired|invalid/i.test(msg) && /otp|token/i.test(msg)) return 'הקוד שגוי או שפג תוקפו';
  return 'משהו השתבש: ' + msg;
}

async function rpc(fn, args = {}) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw error;
  return data;
}

let toastTimer;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 4000);
}

// חלון קופץ כללי. actions: [{label, value, cls}] – מחזיר את הערך שנבחר (או null)
function modal(html, actions) {
  return new Promise((resolve) => {
    const box = $('modal-box');
    box.innerHTML = `${html}<div class="modal-actions">${actions.map((a, i) =>
      `<button class="${a.cls || 'choice-btn'}" data-i="${i}">${esc(a.label)}</button>`).join('')}</div>`;
    $('modal').classList.remove('hidden');
    box.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => {
      const a = actions[Number(b.dataset.i)];
      const value = typeof a.value === 'function' ? a.value(box) : a.value;
      $('modal').classList.add('hidden');
      resolve(value);
    }));
  });
}
const confirmModal = (text, ok = 'אישור') =>
  modal(`<p class="modal-text">${text}</p>`, [{ label: ok, value: true, cls: 'cta-submit' }, { label: 'ביטול', value: false }]);

async function callUser(id) {
  try {
    const phone = await rpc('get_phone', { p_user: id });
    if (phone) window.location.href = `tel:${phone}`;
  } catch (e) { toast(errText(e)); }
}

// ---------------------------------------------------------------------
// ניווט בין מסכים
// ---------------------------------------------------------------------
function show(screenId) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === screenId));
  const inApp = $(screenId).classList.contains('app-screen');
  $('bottom-nav').classList.toggle('hidden', !inApp);
  $('tab-home').classList.toggle('active', screenId !== 'schedule-screen');
  $('tab-schedule').classList.toggle('active', screenId === 'schedule-screen');
  if (screenId === 'notifications-screen') openNotifications();
  if (screenId === 'profile-screen') renderProfile();
  if (screenId === 'schedule-screen') renderSchedule();
  $(screenId).scrollTop = 0;
}

document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go) { show(go.dataset.go); return; }
  const book = e.target.closest('[data-book]');
  if (book) { openBooking(book.dataset.book ? new Date(book.dataset.book) : null); return; }
  const act = e.target.closest('[data-act]');
  if (act) handleAction(act.dataset.act, act.dataset.id, act);
});

// ---------------------------------------------------------------------
// כניסה והרשמה
// ---------------------------------------------------------------------
let authEmail = '';

$('auth-send').addEventListener('click', async () => {
  authEmail = $('auth-email').value.trim().toLowerCase();
  $('auth-error').textContent = '';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(authEmail)) { $('auth-error').textContent = 'כתובת מייל לא תקינה'; return; }
  $('auth-send').disabled = true;
  const { error } = await sb.auth.signInWithOtp({ email: authEmail, options: { shouldCreateUser: true } });
  $('auth-send').disabled = false;
  if (error) { $('auth-error').textContent = errText(error); return; }
  $('auth-email-step').classList.add('hidden');
  $('auth-code-step').classList.remove('hidden');
  $('auth-code').focus();
});

$('auth-verify').addEventListener('click', async () => {
  const token = $('auth-code').value.replace(/\s/g, '');
  $('auth-error').textContent = '';
  $('auth-verify').disabled = true;
  const { error } = await sb.auth.verifyOtp({ email: authEmail, token, type: 'email' });
  $('auth-verify').disabled = false;
  if (error) { $('auth-error').textContent = errText(error); return; }
  await afterLogin();
});

$('auth-back').addEventListener('click', () => {
  $('auth-code-step').classList.add('hidden');
  $('auth-email-step').classList.remove('hidden');
});

$('reg-submit').addEventListener('click', async () => {
  $('reg-error').textContent = '';
  const first = $('reg-first').value.trim(), last = $('reg-last').value.trim(), phone = $('reg-phone').value.trim();
  if (!first || !last || !phone) { $('reg-error').textContent = 'יש למלא שם פרטי, שם משפחה וטלפון'; return; }
  try {
    const lic = licenseValue('reg');
    if (lic === null) { $('reg-error').textContent = 'יש לבחור אם יש לך רישיון נהיגה מתאים'; return; }
    await rpc('register_profile', { p_first: first, p_last: last, p_phone: phone, p_has_license: lic });
    await afterLogin();
  } catch (e) { $('reg-error').textContent = errText(e); }
});

// ---------------------------------------------------------------------
// בחירת רישיון נהיגה (יש / אין)
// ---------------------------------------------------------------------
const LICENSE_NOTE = {
  yes: 'אפשר לנהוג ברכב, לאשר בקשות נהיגה ולהתנדב בלוח "מחפשות נהג".',
  no: 'אפשר להזמין את הרכב, וכל הזמנה ממתינה לאישור של נהג מורשה.',
};
function setLicense(pre, has) {
  $(pre + '-license').querySelectorAll('[data-lic]').forEach((b) => {
    const on = has !== null && (b.dataset.lic === 'yes') === has;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  $(pre + '-license-note').textContent = has === null ? '' : LICENSE_NOTE[has ? 'yes' : 'no'];
}
function licenseValue(pre) {
  const on = $(pre + '-license').querySelector('[data-lic].active');
  return on ? on.dataset.lic === 'yes' : null;
}
$('reg-license').addEventListener('click', (e) => {
  const b = e.target.closest('[data-lic]');
  if (b) { setLicense('reg', b.dataset.lic === 'yes'); $('reg-error').textContent = ''; }
});
// בפרופיל הבחירה נשמרת מיד
$('pf-license').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-lic]');
  if (!b) return;
  const has = b.dataset.lic === 'yes';
  if (has === !!state.me.is_driver) return;
  const me = state.me;
  try {
    // נהג חדש מקבל עדכונים על נסיעות שמחפשות נהג כברירת מחדל
    await rpc('update_my_profile', { p_first: me.first_name, p_last: me.last_name, p_phone: me.phone,
                                     p_has_license: has, p_notify: has ? true : me.notify_driver_needed !== false });
    await loadAll();
    renderProfile();
    toast(has ? 'סומנת כנהג מורשה ✓' : 'הסימון כנהג מורשה הוסר');
  } catch (err) { toast(errText(err)); }
});

// עדכונים על נסיעות שמחפשות נהג – מוצג רק לנהג מורשה, ונשמר מיד
$('pf-notify').addEventListener('change', async () => {
  const me = state.me, on = $('pf-notify').checked;
  try {
    await rpc('update_my_profile', { p_first: me.first_name, p_last: me.last_name, p_phone: me.phone,
                                     p_has_license: !!me.is_driver, p_notify: on });
    await loadAll();
    toast(on ? 'תקבל עדכונים על נסיעות שמחפשות נהג' : 'לא תקבל עדכונים על נסיעות שמחפשות נהג');
  } catch (err) { $('pf-notify').checked = !on; toast(errText(err)); }
});

async function afterLogin() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { show('auth-screen'); return; }
  const me = await rpc('my_profile');
  if (!me) { show('register-screen'); return; }
  state.me = me;
  await loadAll();
  subscribe();
  show('home-screen');
}

// ---------------------------------------------------------------------
// טעינת נתונים ועדכונים בזמן אמת
// ---------------------------------------------------------------------
function neededRange() {
  const today = startOfDay(new Date());
  const ws = startOfWeek(state.day);
  const from = new Date(Math.min(today.getTime(), ws.getTime()));
  const to = new Date(Math.max(addDays(today, 2).getTime(), addDays(ws, 8).getTime()));
  return { from, to };
}

async function loadAll() {
  try { await rpc('expire_stale'); } catch (_) { /* לא קריטי */ }
  const { from, to } = neededRange();
  const [profiles, bookings, vehicle, notifications, me] = await Promise.all([
    sb.from('profiles').select('id, first_name, last_name, is_driver, is_approver'),
    sb.from('bookings').select('*').in('status', VISIBLE)
      .lt('start_time', to.toISOString()).gt('end_time', addDays(from, -1).toISOString())
      .order('start_time'),
    rpc('vehicle_status'),
    sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(50),
    rpc('my_profile'),
  ]);
  if (profiles.error) throw profiles.error;
  if (bookings.error) throw bookings.error;
  state.profiles = new Map(profiles.data.map((p) => [p.id, p]));
  state.bookings = bookings.data;
  state.vehicle = vehicle;
  state.notifications = notifications.data || [];
  state.me = me || state.me;
  state.loadedRange = { from, to };
  renderAll();
}

let reloadTimer;
function scheduleReload() { clearTimeout(reloadTimer); reloadTimer = setTimeout(() => loadAll().catch(console.error), 300); }

function subscribe() {
  if (state.channel) return;
  state.channel = sb.channel('carapat')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'bookings' }, scheduleReload)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'vehicle_state' }, scheduleReload)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${state.me.id}` }, scheduleReload)
    .subscribe();
  // סטטוסים שתלויים בשעון (רכב בשימוש, ביטול אוטומטי) מתעדכנים כל דקה
  setInterval(scheduleReload, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleReload(); });
}

// ---------------------------------------------------------------------
// תצוגה – כרטיסים
// ---------------------------------------------------------------------
function isMine(b) { return b.requester_id === state.me.id || b.driver_id === state.me.id; }

function bookingCard(b) {
  const me = state.me;
  const now = new Date();
  const ci = CLASS_INFO[b.classification];
  const cardCls = b.status === 'needs_driver' ? 'pending' : b.status === 'pending_admin' ? 'pending-admin' : b.classification;
  const badgeCls = b.status === 'needs_driver' ? 'warning-badge' : b.status === 'pending_admin' ? 'admin-badge' : ci.badge;
  const urgent = b.urgency === 'high' && b.classification !== 'unplanned' ? ' • 🔥 דחוף' : '';
  const start = new Date(b.start_time), end = new Date(b.end_time);
  const ended = end <= now && !b.checked_out_at;

  const lines = [];
  lines.push(`<span class="person-name">${esc(b.purpose_title)}</span>`);
  const who = [`מזמין: ${esc(name(b.requester_id))}`];
  if (b.driver_id && b.driver_id !== b.requester_id) who.push(`נהג: ${esc(name(b.driver_id))}`);
  if (!b.driver_id && b.requested_driver_id) who.push(`ממתין לאישור ${esc(name(b.requested_driver_id))}`);
  lines.push(`<span class="meta-line">${who.join(' · ')}</span>`);
  if (b.original_end_time) lines.push(`<span class="meta-line">✂️ קוצר (במקור עד ${fmtHM(b.original_end_time)})</span>`);
  if (b.original_start_time) lines.push(`<span class="meta-line">✂️ נדחה (במקור מ-${fmtHM(b.original_start_time)})</span>`);
  if (b.status === 'pending_admin' && b.conflicts_with_id) {
    const c = state.bookings.find((x) => x.id === b.conflicts_with_id);
    if (c) lines.push(`<span class="meta-line">חופף ל: ${esc(c.purpose_title)} (${esc(name(c.requester_id))}, ${fmtHM(c.start_time)}-${fmtHM(c.end_time)})</span>`);
  }
  if (b.checked_out_at && !b.checked_in_at) lines.push(`<span class="meta-line">🚗 יצא ב-${fmtHM(b.checked_out_at)}</span>`);

  const btns = [];
  if (b.driver_id && b.driver_id !== me.id) btns.push(`<button class="btn-call-small" data-act="call" data-id="${b.driver_id}">📞 נהג: ${esc(firstName(b.driver_id))}</button>`);
  if (b.requester_id !== me.id && b.requester_id !== b.driver_id) btns.push(`<button class="btn-call-small" data-act="call" data-id="${b.requester_id}">📞 מזמין: ${esc(firstName(b.requester_id))}</button>`);
  if (b.status === 'needs_driver' && me.is_driver && b.requester_id !== me.id) btns.push(`<button class="btn-volunteer" data-act="volunteer" data-id="${b.id}">🙋 אני אנהג</button>`);
  if (b.status === 'needs_driver' && b.requested_driver_id === me.id) btns.push(`<button class="choice-btn small" data-act="decline" data-id="${b.id}">לא יכול/ה</button>`);
  if (b.status === 'confirmed' && b.driver_id === me.id && !b.checked_in_at) {
    const carElsewhere = state.vehicle && state.vehicle.in_use && state.vehicle.booking_id !== b.id;
    if (!b.checked_out_at && !carElsewhere && end > now && start - now < 3 * 3600000) btns.push(`<button class="btn-approve" data-act="checkout" data-id="${b.id}">🚗 יצאתי</button>`);
    if (b.checked_out_at || (start <= now && end > now)) btns.push(`<button class="btn-approve" data-act="checkin" data-id="${b.id}">🅿️ חזרתי</button>`);
  }
  if (b.status === 'pending_admin' && me.is_approver) {
    btns.push(`<button class="btn-approve" data-act="decide-trim" data-id="${b.id}">✓ אשר וקצר קודמת</button>`);
    btns.push(`<button class="btn-approve" data-act="decide-cancel" data-id="${b.id}">✓ אשר ובטל קודמת</button>`);
    btns.push(`<button class="choice-btn small" data-act="decide-reject" data-id="${b.id}">✕ דחה</button>`);
  }
  if ((b.requester_id === me.id || me.is_approver) && !ended && !b.checked_in_at && !b.checked_out_at) {
    btns.push(`<button class="choice-btn small" data-act="cancel" data-id="${b.id}">✕ בטל</button>`);
  }

  return `
    <div class="timeline-card ${cardCls}${isMine(b) ? ' mine' : ''}">
      <div class="time-col">
        <span class="date">${fmtDate(start)}</span>
        <span class="hours">${fmtHM(start)}-${fmtHM(end)}</span>
        <span class="date">${durationText(Math.round((end - start) / 60000))}</span>
      </div>
      <div class="info-col">
        <span class="task-badge ${badgeCls}">${ci.emoji} ${ci.label} • ${STATUS_LABEL[b.status]}${urgent}</span>
        ${lines.join('')}
        ${btns.length ? `<div class="action-row">${btns.join('')}</div>` : ''}
      </div>
    </div>`;
}

function freeCard(from, to) {
  return `
    <div class="timeline-card free-slot">
      <div class="time-col">
        <span class="date">${fmtDate(from)}</span>
        <span class="hours">${fmtHM(from)}-${fmtHM(to)}</span>
      </div>
      <div class="info-col">
        <button class="btn-book-slot" data-book="${from.toISOString()}"><span class="slot-plus">+</span> הזמן רכב</button>
      </div>
    </div>`;
}

// פריטי יום: הזמנות + משבצות פנויות (בין 06:00 ל-23:00, ובהיום – רק מעכשיו)
function dayItems(day, filter = 'all') {
  const dayStart = new Date(day); dayStart.setHours(DAY_START_HOUR, 0, 0, 0);
  const dayEnd = new Date(day); dayEnd.setHours(DAY_END_HOUR, 0, 0, 0);
  const now = new Date();
  const dayBookings = state.bookings
    .filter((b) => new Date(b.start_time) < addDays(startOfDay(day), 1) && new Date(b.end_time) > startOfDay(day))
    .sort((a, b) => new Date(a.start_time) - new Date(b.start_time));

  const items = [];
  const pastDay = startOfDay(day) < startOfDay(now);
  if (!pastDay && (filter === 'all' || filter === 'free')) {
    let cursor = dayStart;
    if (sameDay(day, now) && now > cursor) cursor = new Date(Math.ceil(now.getTime() / 900000) * 900000);
    const occupying = dayBookings.filter((b) => ACTIVE.includes(b.status));
    for (const b of occupying) {
      const s = new Date(b.start_time), e = new Date(b.end_time);
      if (s - cursor >= 15 * 60000 && cursor < dayEnd) items.push({ t: cursor, html: freeCard(cursor, new Date(Math.min(s, dayEnd))) });
      if (e > cursor) cursor = e;
    }
    if (dayEnd - cursor >= 15 * 60000) items.push({ t: cursor, html: freeCard(cursor, dayEnd) });
  }
  for (const b of dayBookings) {
    if (filter === 'free') continue;
    if (filter === 'needs_driver' && b.status !== 'needs_driver') continue;
    if (filter === 'pending_admin' && b.status !== 'pending_admin') continue;
    if (filter === 'mine' && !isMine(b)) continue;
    items.push({ t: new Date(b.start_time), html: bookingCard(b) });
  }
  return items.sort((a, b) => a.t - b.t).map((i) => i.html).join('');
}

// ---------------------------------------------------------------------
// מסך הבית
// ---------------------------------------------------------------------
function renderHome() {
  const me = state.me, v = state.vehicle || {};
  $('home-greeting').textContent = `שלום ${me.first_name}`;

  let card;
  if (v.in_use) {
    const callBtn = v.holder_id && v.holder_id !== me.id
      ? `<button class="btn-call" data-act="call" data-id="${v.holder_id}">📞 ${esc(v.holder_name)}</button>`
      : `<div class="status-time">הרכב אצלך</div>`;
    card = `
      <div class="status-badge ${v.overdue ? 'late' : 'busy'}">${v.overdue ? '⚠️ באיחור' : '🔴 הרכב בנסיעה'}</div>
      <div class="status-title">${esc(v.purpose_title)}</div>
      <div class="status-time">${v.overdue ? 'היה אמור לחזור ב-' : 'חוזר ב-'}<strong>${fmtHM(v.expected_return)}</strong></div>
      ${callBtn}`;
  } else {
    card = `
      <div class="status-badge">🟢 הרכב פנוי</div>
      <div class="status-title">${esc(v.parking_location || '')}</div>
      <div class="status-time">דלק: <strong>${esc(v.fuel_level || '')}</strong></div>`;
  }
  if (v.has_open_issue) card += `<div class="issue-flag">⚠️ דווחה תקלה ברכב</div>`;
  $('vehicle-card').innerHTML = card;

  const now = new Date();
  const needDriver = state.bookings.filter((b) => b.status === 'needs_driver' && new Date(b.end_time) > now);
  const pending = state.bookings.filter((b) => b.status === 'pending_admin');
  let banners = '';
  if (needDriver.length) banners += `
    <div class="driver-alert-banner" data-act="filter" data-id="needs_driver">
      <span>🛞 ${needDriver.length === 1 ? 'נסיעה אחת מחפשת' : needDriver.length + ' נסיעות מחפשות'} נהג</span><span class="link-text">לצפייה ◄</span>
    </div>`;
  if (me.is_approver && pending.length) banners += `
    <div class="driver-alert-banner admin-banner" data-act="filter" data-id="pending_admin">
      <span>⏳ ${pending.length === 1 ? 'בקשה אחת ממתינה' : pending.length + ' בקשות ממתינות'} להחלטתך</span><span class="link-text">לטיפול ◄</span>
    </div>`;
  $('home-banners').innerHTML = banners;

  $('home-day-title').textContent = `הפעילות היום · ${DAY_FULL[now.getDay()]} ${fmtShortDate(now)}`;
  $('home-list').innerHTML = dayItems(now) || '<div class="empty-note">אין פעילות היום</div>';

  const unread = state.notifications.filter((n) => !n.read_at).length;
  $('bell-count').textContent = unread;
  $('bell-count').classList.toggle('hidden', !unread);
}

// ---------------------------------------------------------------------
// מסך הלו"ז
// ---------------------------------------------------------------------
function renderSchedule() {
  const ws = startOfWeek(state.day);
  $('week-label').textContent = `${fmtShortDate(ws)} – ${fmtShortDate(addDays(ws, 6))}`;
  $('view-toggle').textContent = state.view === 'day' ? 'יומי ✓ | שבועי' : 'יומי | שבועי ✓';

  const today = startOfDay(new Date());
  $('week-strip').innerHTML = [...Array(7)].map((_, i) => {
    const d = addDays(ws, i);
    const busy = state.bookings.some((b) => ACTIVE.includes(b.status) && sameDay(b.start_time, d));
    const cls = ['day-pill', sameDay(d, state.day) ? 'active' : '', sameDay(d, today) ? 'today' : '', busy ? 'has-trips' : ''].join(' ');
    return `<div class="${cls}" data-act="day" data-id="${d.toISOString()}">${DAY_NAMES[i]}<br>${d.getDate()}</div>`;
  }).join('');

  const nNeed = state.bookings.filter((b) => b.status === 'needs_driver').length;
  const nPend = state.bookings.filter((b) => b.status === 'pending_admin').length;
  const filters = [
    ['all', 'הכל'], ['mine', 'שלי'],
    ['needs_driver', `🛞 מחפשות נהג${nNeed ? ` (${nNeed})` : ''}`],
    ['pending_admin', `⏳ ממתין למנהל${nPend ? ` (${nPend})` : ''}`],
    ['free', 'פנוי'],
  ];
  $('filter-group').innerHTML = filters.map(([k, l]) =>
    `<button class="choice-btn ${state.filter === k ? 'active' : ''} ${k === 'needs_driver' ? 'warning-tab' : ''}" data-act="filter" data-id="${k}">${l}</button>`).join('');

  let html = '';
  if (state.view === 'day') {
    html = dayItems(state.day, state.filter);
  } else {
    for (let i = 0; i < 7; i++) {
      const d = addDays(ws, i);
      if (d < today && state.filter === 'free') continue;
      const items = dayItems(d, state.filter);
      if (items) html += `<div class="day-header">${DAY_FULL[d.getDay()]} ${fmtShortDate(d)}</div>${items}`;
    }
  }
  $('schedule-list').innerHTML = html || '<div class="empty-note">אין פריטים להצגה</div>';
}

$('view-toggle').addEventListener('click', () => { state.view = state.view === 'day' ? 'week' : 'day'; renderSchedule(); });
$('week-prev').addEventListener('click', () => changeDay(addDays(state.day, -7)));
$('week-next').addEventListener('click', () => changeDay(addDays(state.day, 7)));

function changeDay(d) {
  state.day = startOfDay(d);
  const { from, to } = neededRange();
  const r = state.loadedRange;
  if (!r || from < r.from || to > r.to) loadAll().catch((e) => toast(errText(e)));
  renderSchedule();
}

// ---------------------------------------------------------------------
// פעולות מכרטיסים
// ---------------------------------------------------------------------
async function handleAction(act, id, el) {
  const b = state.bookings.find((x) => x.id === id);
  try {
    switch (act) {
      case 'call': return callUser(id);
      case 'day': state.day = startOfDay(new Date(id)); state.view = 'day'; return renderSchedule();
      case 'filter':
        state.filter = id;
        if ($('schedule-screen').classList.contains('active')) return renderSchedule();
        state.view = 'week'; return show('schedule-screen');
      case 'volunteer':
        if (!await confirmModal(`לשבץ אותך כנהג לנסיעה "${esc(b.purpose_title)}" (${fmtHM(b.start_time)}-${fmtHM(b.end_time)})?`, 'אני אנהג')) return;
        await rpc('volunteer_driver', { p_id: id }); toast('שובצת כנהג ✓'); break;
      case 'decline':
        await rpc('decline_driver_request', { p_id: id }); toast('הבקשה הועברה ללוח "מחפשות נהג"'); break;
      case 'cancel':
        if (!await confirmModal(`לבטל את הנסיעה "${esc(b.purpose_title)}"? הזמן יתפנה לאחרים.`, 'בטל נסיעה')) return;
        await rpc('cancel_booking', { p_id: id }); toast('הנסיעה בוטלה'); break;
      case 'decide-trim':
      case 'decide-cancel':
      case 'decide-reject': {
        const decision = { 'decide-trim': 'trim', 'decide-cancel': 'cancel_other', 'decide-reject': 'reject' }[act];
        const text = {
          trim: 'לאשר את הבקשה ולקצר את ההזמנה הקודמת כך שלא תחפוף? בעליה יקבלו עדכון.',
          cancel_other: 'לאשר את הבקשה ולבטל את ההזמנה הקודמת? בעליה יקבלו עדכון שמישהו אחר מחכה לרכב.',
          reject: 'לדחות את הבקשה? המזמין יקבל עדכון שהבקשה לא אושרה.',
        }[decision];
        if (!await confirmModal(text)) return;
        await rpc('admin_decide', { p_id: id, p_decision: decision }); toast('ההחלטה נשמרה ✓'); break;
      }
      case 'checkout':
        await rpc('check_out', { p_id: id }); toast('נסיעה טובה! 🚗'); break;
      case 'checkin': {
        const v = state.vehicle || {};
        const res = await modal(`
          <p class="modal-text">החזרת את הרכב? עדכן איפה הוא חונה וכמה דלק נשאר.</p>
          <label class="form-label">חניה</label>
          <input class="input-solid" id="m-parking" value="${esc(v.parking_location || '')}">
          <label class="form-label">דלק</label>
          <select class="input-solid" id="m-fuel">${['מלא', '3/4', '1/2', '1/4', 'שמורה'].map((f) =>
            `<option ${f === v.fuel_level ? 'selected' : ''}>${f}</option>`).join('')}</select>`,
          [{ label: '🅿️ חזרתי', cls: 'cta-submit', value: (box) => ({ p: box.querySelector('#m-parking').value, f: box.querySelector('#m-fuel').value }) },
           { label: 'ביטול', value: null }]);
        if (!res) return;
        await rpc('check_in', { p_id: id, p_parking: res.p, p_fuel: res.f }); toast('תודה! הרכב סומן כפנוי'); break;
      }
      default: return;
    }
    await loadAll();
  } catch (e) { toast(errText(e)); }
}

// ---------------------------------------------------------------------
// טופס הזמנה
// ---------------------------------------------------------------------
const form = { duration: 60, custom: false, classification: 'operational', urgency: 'low' };
const DURATIONS = [[30, '30 דק\''], [60, 'שעה'], [120, 'שעתיים'], [180, '3 שעות'], [0, 'עד שעה…']];

function openBooking(at) {
  const now = new Date();
  let start = at ? new Date(at) : new Date(Math.ceil(now.getTime() / 900000) * 900000);
  if (start < now) start = new Date(Math.ceil(now.getTime() / 900000) * 900000);
  $('bk-date').value = toDateInput(start);
  $('bk-start').value = fmtHM(start);
  Object.assign(form, { duration: 60, custom: false, classification: 'operational', urgency: 'low' });
  $('bk-purpose').value = '';
  $('bk-error').textContent = '';

  const me = state.me;
  const drivers = [...state.profiles.values()].filter((p) => p.is_driver && p.id !== me.id)
    .sort((a, b) => a.first_name.localeCompare(b.first_name, 'he'));
  $('bk-driver').innerHTML =
    (me.is_driver ? '<option value="self">אני הנהג</option>' : '') +
    '<option value="pool">🚗 חפש נהג פנוי בקבוצה</option>' +
    drivers.map((p) => `<option value="${p.id}">${esc(p.first_name + ' ' + p.last_name)} (שלח בקשת אישור)</option>`).join('');
  $('bk-driver-note').textContent = me.is_driver ? '' : '* הזמן נתפס טנטטיבית עד שנהג מאשר. אם אף נהג לא יאשר עד שעת ההתחלה – הנסיעה תתבטל.';
  renderBookingForm();
  show('booking-screen');
}

function bookingTimes() {
  const start = fromInputs($('bk-date').value, $('bk-start').value || '00:00');
  let end;
  if (form.custom) {
    end = fromInputs($('bk-date').value, $('bk-end').value || $('bk-start').value);
    if (end <= start) end = addDays(end, 1);
  } else end = addMinutes(start, form.duration);
  return { start, end };
}

function renderBookingForm() {
  $('bk-durations').innerHTML = DURATIONS.map(([m, l]) => {
    const active = (m === 0 && form.custom) || (!form.custom && m === form.duration);
    return `<button class="choice-btn ${active ? 'active' : ''}" data-dur="${m}">${l}</button>`;
  }).join('');
  $('bk-end-row').classList.toggle('hidden', !form.custom);

  $('bk-class').innerHTML = Object.entries(CLASS_INFO).map(([k, c]) =>
    `<button class="choice-btn ${form.classification === k ? 'active-' + k : ''}" data-cls="${k}">${c.emoji} ${c.label}</button>`).join('');

  const locked = form.classification === 'unplanned';
  if (locked) form.urgency = 'high';
  $('bk-urgency').innerHTML = [['low', '🟢 רגילה'], ['high', '🔥 גבוהה']].map(([k, l]) =>
    `<button class="choice-btn ${form.urgency === k ? (k === 'low' ? 'active-green' : 'active-unplanned') : ''}" data-urg="${k}" ${locked ? 'disabled' : ''}>${l}</button>`).join('');
  $('bk-urgency-note').textContent = locked
    ? 'בלת"מ הוא תמיד בדחיפות גבוהה ותופס את הרכב מיד, גם אם הזמן תפוס.'
    : 'הדחיפות מוצגת לכולם ועוזרת למנהל להחליט כשיש חפיפה.';

  const { start, end } = bookingTimes();
  $('bk-return').textContent = `⏱️ ${durationText(Math.round((end - start) / 60000))} · שעת חזרה: ${fmtHM(end)}${sameDay(start, end) ? '' : ' (למחרת)'}`;

  // תצוגה מקדימה: מה יקרה בגלל חפיפה
  const overlaps = state.bookings.filter((b) => ACTIVE.includes(b.status) &&
    new Date(b.start_time) < end && new Date(b.end_time) > start);
  const note = $('bk-conflict');
  if (overlaps.length) {
    const list = overlaps.map((b) => `"${esc(b.purpose_title)}" של ${esc(name(b.requester_id))} (${fmtHM(b.start_time)}-${fmtHM(b.end_time)})`).join(', ');
    note.innerHTML = locked
      ? `🔥 הזמן חופף ל-${list}. הבלת"מ יתפוס את הרכב מיד, וההזמנה הקיימת תקוצר או תבוטל.`
      : `⏳ הזמן חופף ל-${list}. הבקשה תועבר להחלטת מנהל.`;
    note.classList.remove('hidden');
  } else note.classList.add('hidden');
}

$('booking-screen').addEventListener('click', (e) => {
  const d = e.target.closest('[data-dur]');
  if (d) { const m = Number(d.dataset.dur); form.custom = m === 0; if (m) form.duration = m;
    if (form.custom && !$('bk-end').value) $('bk-end').value = fmtHM(addMinutes(bookingTimes().start, 60));
    return renderBookingForm(); }
  const c = e.target.closest('[data-cls]');
  if (c) {
    form.classification = c.dataset.cls;
    if (form.classification === 'unplanned') {
      const now = new Date(); $('bk-date').value = toDateInput(now); $('bk-start').value = fmtHM(now);
    }
    return renderBookingForm();
  }
  const u = e.target.closest('[data-urg]');
  if (u && !u.disabled) { form.urgency = u.dataset.urg; return renderBookingForm(); }
});
['bk-date', 'bk-start', 'bk-end'].forEach((id) => $(id).addEventListener('change', renderBookingForm));

$('bk-submit').addEventListener('click', async () => {
  $('bk-error').textContent = '';
  const purpose = $('bk-purpose').value.trim();
  if (!purpose) { $('bk-error').textContent = 'יש למלא תיאור קצר'; return; }
  const { start, end } = bookingTimes();
  const dv = $('bk-driver').value;
  const mode = dv === 'self' ? 'self' : dv === 'pool' ? 'pool' : 'specific';
  $('bk-submit').disabled = true;
  try {
    const res = await rpc('create_booking', {
      p_start: start.toISOString(), p_end: end.toISOString(),
      p_classification: form.classification, p_urgency: form.urgency,
      p_purpose: purpose, p_driver_mode: mode, p_driver: mode === 'specific' ? dv : null,
    });
    await loadAll();
    show('home-screen');
    if (res.status === 'pending_admin') {
      await modal('<p class="modal-text">⏳ קיימת חפיפה עם הזמנה אחרת. הבקשה נשלחה לאישור מנהל, ותקבל עדכון כשתתקבל החלטה.</p>', [{ label: 'הבנתי', value: true, cls: 'cta-submit' }]);
    } else if (form.classification === 'unplanned' && res.holder_id) {
      const go = await modal(`<p class="modal-text">🔥 הבלת"מ נרשם ותפס את הרכב. הרכב כרגע אצל <strong>${esc(name(res.holder_id))}</strong> – כדאי להתקשר כדי לתאם את החזרתו.</p>`,
        [{ label: `📞 התקשר ל${firstName(res.holder_id)}`, value: true, cls: 'btn-call' }, { label: 'אחר כך', value: false }]);
      if (go) callUser(res.holder_id);
    } else if (res.status === 'needs_driver') {
      toast('הזמן נתפס – ממתין לאישור נהג');
    } else toast('ההזמנה אושרה ✓');
  } catch (e) { $('bk-error').textContent = errText(e); }
  finally { $('bk-submit').disabled = false; }
});

// ---------------------------------------------------------------------
// התראות
// ---------------------------------------------------------------------
async function openNotifications() {
  const list = state.notifications;
  $('notif-list').innerHTML = list.length ? list.map((n) => `
    <div class="notif-item ${n.read_at ? '' : 'unread'}">
      <div>${esc(n.message)}</div>
      <div class="meta-line">${fmtDate(n.created_at)} ${fmtHM(n.created_at)}</div>
    </div>`).join('') : '<div class="empty-note">אין עדכונים</div>';
  if (list.some((n) => !n.read_at)) {
    try { await rpc('mark_notifications_read'); } catch (_) { /* לא קריטי */ }
    state.notifications.forEach((n) => { n.read_at = n.read_at || new Date().toISOString(); });
    renderHome();
  }
}

// ---------------------------------------------------------------------
// פרופיל
// ---------------------------------------------------------------------
function renderProfile() {
  const me = state.me, v = state.vehicle || {};
  $('pf-name').textContent = `${me.first_name} ${me.last_name}`;
  $('pf-roles').innerHTML = (me.is_driver ? '<span class="role-tag">🛞 נהג מורשה</span>' : '<span class="role-tag">מזמין</span>') +
    (me.is_approver ? '<span class="role-tag">🛡️ בעל תפקיד</span>' : '');
  $('pf-first').value = me.first_name;
  $('pf-last').value = me.last_name;
  $('pf-phone').value = me.phone || '';
  setLicense('pf', !!me.is_driver);
  $('pf-notify').checked = me.notify_driver_needed !== false;
  $('pf-notify-row').classList.toggle('hidden', !me.is_driver);
  $('pf-error').textContent = '';
  $('pf-vehicle').innerHTML = `<span>חניה: <strong>${esc(v.parking_location || '')}</strong></span><span>דלק: <strong>${esc(v.fuel_level || '')}</strong></span>` +
    (v.has_open_issue ? '<span class="issue-flag">⚠️ יש תקלה פתוחה</span>' : '');
  $('pf-clear-issue').classList.toggle('hidden', !(me.is_approver && v.has_open_issue));
  $('pf-admin').classList.toggle('hidden', !me.is_approver);
  if (me.is_approver) renderUsers();
}

async function renderUsers() {
  try {
    const users = await rpc('admin_list_users');
    $('pf-users').innerHTML = users.map((u) => `
      <div class="user-row">
        <div><strong>${esc(u.first_name)} ${esc(u.last_name)}</strong><div class="meta-line" dir="ltr">${esc(u.email || '')}</div></div>
        <label class="check-row small"><input type="checkbox" data-role="driver" data-id="${u.id}" ${u.is_driver ? 'checked' : ''}> נהג</label>
        <label class="check-row small"><input type="checkbox" data-role="approver" data-id="${u.id}" ${u.is_approver ? 'checked' : ''}> בעל תפקיד</label>
      </div>`).join('');
  } catch (e) { $('pf-users').textContent = errText(e); }
}

$('pf-users').addEventListener('change', async (e) => {
  const cb = e.target.closest('[data-role]');
  if (!cb) return;
  const row = cb.closest('.user-row');
  const drv = row.querySelector('[data-role="driver"]').checked;
  const apr = row.querySelector('[data-role="approver"]').checked;
  try {
    await rpc('admin_set_roles', { p_user: cb.dataset.id, p_is_driver: drv, p_is_approver: apr });
    toast('התפקידים עודכנו ✓');
    await loadAll();
    renderProfile();
  } catch (err) { cb.checked = !cb.checked; toast(errText(err)); }
});

$('pf-save').addEventListener('click', async () => {
  $('pf-error').textContent = '';
  try {
    await rpc('update_my_profile', {
      p_first: $('pf-first').value, p_last: $('pf-last').value, p_phone: $('pf-phone').value,
      p_has_license: !!state.me.is_driver, p_notify: state.me.notify_driver_needed !== false,
    });
    await loadAll();
    renderProfile();
    toast('הפרטים נשמרו ✓');
  } catch (e) { $('pf-error').textContent = errText(e); }
});

$('pf-issue').addEventListener('click', async () => {
  const text = await modal(`
    <p class="modal-text">⚠️ מה הבעיה ברכב? בעלי התפקיד יקבלו עדכון.</p>
    <textarea class="input-solid" id="m-issue" rows="3"></textarea>`,
    [{ label: 'שלח דיווח', cls: 'cta-submit', value: (box) => box.querySelector('#m-issue').value.trim() }, { label: 'ביטול', value: null }]);
  if (!text) return;
  try { await rpc('report_issue', { p_description: text }); toast('הדיווח נשלח ✓'); await loadAll(); renderProfile(); }
  catch (e) { toast(errText(e)); }
});

$('pf-clear-issue').addEventListener('click', async () => {
  try { await rpc('admin_clear_issue'); await loadAll(); renderProfile(); toast('התקלה סומנה כמטופלת'); }
  catch (e) { toast(errText(e)); }
});

$('pf-logout').addEventListener('click', async () => {
  await sb.auth.signOut();
  window.location.reload();
});

// ---------------------------------------------------------------------
// הפעלה
// ---------------------------------------------------------------------
function renderAll() {
  renderHome();
  if ($('schedule-screen').classList.contains('active')) renderSchedule();
}

// ---------------------------------------------------------------------
// התקנה למסך הבית
// ---------------------------------------------------------------------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

function isIOS() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function isInstalled() {
  return window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
}
function iosHintDismissed() { try { return localStorage.getItem('ios_hint_dismissed') === '1'; } catch (_) { return false; } }

function renderIOSInstall() {
  const show = isIOS() && !isInstalled() && !iosHintDismissed();
  document.querySelectorAll('[data-ios-install]').forEach((el) => {
    el.classList.toggle('hidden', !show);
    if (!show) return;
    el.innerHTML = `
      <button class="ios-close" data-ios-close aria-label="סגירה">✕</button>
      <div class="ios-title"><img src="icons/icon-192.png" alt=""> הוסיפו את "רכב ענפי" למסך הבית</div>
      <ol class="ios-steps">
        <li>לוחצים על כפתור השיתוף <span class="ios-share">⬆︎</span> בתחתית או בראש הדפדפן</li>
        <li>גוללים ובוחרים <strong>"הוסף למסך הבית"</strong></li>
        <li>לוחצים <strong>"הוסף"</strong>, ופותחים את האפליקציה מהסמל החדש</li>
      </ol>
      <div class="ios-note">רק כך אפשר לקבל התראות באייפון. אחרי ההוספה נכנסים מהסמל ומתחברים פעם אחת עם המייל.</div>`;
  });
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-ios-close]')) return;
  try { localStorage.setItem('ios_hint_dismissed', '1'); } catch (_) { /* לא קריטי */ }
  renderIOSInstall();
});

(async function init() {
  renderIOSInstall();
  if (SUPABASE_URL.includes('YOUR_PROJECT_ID') && !window.__CARAPAT_CLIENT__) {
    $('loading-screen').querySelector('.sub-note').textContent =
      'האפליקציה עדיין לא מחוברת לבסיס הנתונים. יש להשלים את ההגדרות בקובץ config.js (ראו docs/SETUP.md).';
    return;
  }
  try { await afterLogin(); }
  catch (e) {
    console.error(e);
    show('auth-screen');
  }
  sb.auth.onAuthStateChange((event) => { if (event === 'SIGNED_OUT') window.location.reload(); });
})();
