function extractScan(t) {
  const s = String(t == null ? '' : t).trim();
  const m = s.match(/[?&]scan=([^&#\s]+)/i);
  if (m) { try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; } }
  return s;
}
function onCode(text) {
  const code = extractScan(text);
  const now = Date.now();
  if (state.seen[code] && now - state.seen[code] < 8000) return;   // same badge held in front of the camera
  state.seen[code] = now;
  submit(code);
}
$('manualForm').onsubmit = e => { e.preventDefault(); const v = $('manual').value.trim(); if (v) { submit(v); $('manual').value = ''; } };

/* ---------- send (queued, works offline) ---------- */
function submit(code) {
  if (!state.project) { flash('ERROR', 'Pick a project first', '', ''); beep(true); return; }
  state.queue.push({
    uid: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    code, project: state.project, t: Date.now(), device: state.device,
    lat: state.pos ? +state.pos.latitude.toFixed(6) : null, lng: state.pos ? +state.pos.longitude.toFixed(6) : null,
    acc: state.pos ? state.pos.accuracy : null,
  });
  LS.set('queue', state.queue);
  beep(false);
  flash('QUEUED', '✓ Scanned', code, 'Recording…', 900);
  flush();
}
async function flush() {
  if (state.sending || !state.queue.length) { updateStatus(); return; }
  state.sending = true; updateStatus();
  const batch = state.queue.slice(0, 50);
  try {
    const r = await api({ action: 'scan', pin: state.pin, scans: batch });
    if (!r.ok) { if (r.error === 'WRONG_PIN') { state.sending = false; showSetup('PIN was changed. Enter the new PIN.'); return; } throw new Error(r.error); }
    const done = new Set(r.results.map(x => x.uid));
    state.queue = state.queue.filter(s => !done.has(s.uid)); LS.set('queue', state.queue);
    r.results.forEach(addRecent);
    const last = r.results[r.results.length - 1];
    if (last) showServer(last);
  } catch (e) {
    flash('QUEUED', 'Saved on phone', '', 'No signal – will upload automatically (' + state.queue.length + ' waiting)', 2500);
  }
  state.sending = false; updateStatus();
  if (state.queue.length) setTimeout(flush, 1500);
}
window.addEventListener('online', flush);
setInterval(flush, 20000);

/* ---------- UI ---------- */
const LABEL = { IN: 'TIME IN', OUT: 'TIME OUT', TRANSFER: 'PROJECT CHANGED', DUPLICATE: 'ALREADY SCANNED', ERROR: 'NOT RECORDED' };
function showServer(x) {
  const t = new Date(x.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  let sub = (x.project || '') + ' · ' + t;
  if (x.hours != null) sub += ' · ' + x.hours.toFixed(2) + ' h';
  if (x.msg) sub += '\n' + x.msg;
  flash(x.action, LABEL[x.action] || x.action, x.name || x.empId, sub, 1800);
  if (x.action === 'ERROR') beep(true);
}
let fTimer;
function flash(cls, big, name, sub, ms) {
  const f = $('flash'); f.className = cls; f.style.display = 'flex';
  $('fBig').textContent = big; $('fName').textContent = name || ''; $('fSub').textContent = sub || '';
  clearTimeout(fTimer); fTimer = setTimeout(() => { f.style.display = 'none'; }, ms || 2500);
}
function addRecent(x) {
  state.recent.unshift({ a: x.action, n: x.name || x.empId || '?', p: x.project || '', t: x.time });
  state.recent = state.recent.slice(0, 60); LS.set('recent', state.recent); renderRecent();
}
function renderRecent() {
  const today = new Date().toDateString();
  const todays = state.recent.filter(r => new Date(r.t).toDateString() === today);
  $('count').textContent = todays.filter(r => r.a === 'IN').length + ' IN · ' + todays.filter(r => r.a === 'OUT').length + ' OUT today';
  $('recent').innerHTML = state.recent.map(r =>
    '<li><span><span class="tag ' + esc(r.a) + '">' + esc(r.a) + '</span> ' + esc(r.n) + '</span><span class="muted">' + esc(r.p) + ' ' +
    new Date(r.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '</span></li>').join('') || '<li class="muted">No scans yet</li>';
}
function updateStatus() {
  $('net').textContent = navigator.onLine ? 'Online' : 'OFFLINE';
  $('pending').textContent = state.queue.length ? state.queue.length + ' waiting' : '';
}
window.addEventListener('offline', updateStatus);
let actx;
function beep(err) {
  try { navigator.vibrate && navigator.vibrate(err ? [120, 80, 120] : 60); } catch (e) {}
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = err ? 220 : 1300; g.gain.value = 0.2; o.connect(g); g.connect(actx.destination);
    o.start(); o.stop(actx.currentTime + (err ? 0.35 : 0.1));
  } catch (e) {}
}
function startGps() {
  if (!navigator.geolocation) return;
  navigator.geolocation.watchPosition(p => { state.pos = p.coords; }, () => {}, { enableHighAccuracy: true, maximumAge: 60000, timeout: 20000 });
}
function startApp() {
  $('setup').classList.add('hidden'); $('app').classList.remove('hidden');
  fillProjects(); renderRecent(); updateStatus(); startGps(); refreshProjects(); flush(); startCam();
}
if (state.pin) startApp(); else showSetup();
