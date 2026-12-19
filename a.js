const API_URL = 'https://script.google.com/macros/s/AKfycbwAQxWejInehlq9Y1wKt0AankFicEgGmjBZNR25NgQlU9zESRdNasGP0-x7WZX5tb2e/exec';
const LS = {
  get(k, d) { try { const v = localStorage.getItem('mcmlive_' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('mcmlive_' + k, JSON.stringify(v)); } catch (e) {} },
};
const $ = id => document.getElementById(id);
const state = {
  pin: LS.get('pin', ''), device: LS.get('device', ''), project: LS.get('project', ''),
  projects: LS.get('projects', []), queue: LS.get('queue', []), recent: LS.get('recent', []),
  pos: null, scanner: null, cams: [], camIndex: LS.get('camIndex', -1), seen: {}, sending: false,
};
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

async function api(body) {
  const res = await fetch(API_URL, { method: 'POST', body: JSON.stringify(body), credentials: 'omit' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

/* ---------- setup ---------- */
function showSetup(msg) {
  stopCam();
  $('setup').classList.remove('hidden'); $('app').classList.add('hidden');
  $('pinInput').value = ''; $('deviceInput').value = state.device; $('setupMsg').textContent = msg || '';
}
$('btnSave').onclick = async () => {
  const pin = $('pinInput').value.trim();
  const device = $('deviceInput').value.trim() || ('Phone-' + Math.random().toString(36).slice(2, 6).toUpperCase());
  if (!pin) { $('setupMsg').textContent = 'Enter the PIN.'; return; }
  $('setupMsg').textContent = 'Checking…';
  try {
    const r = await api({ action: 'config', pin });
    if (!r.ok) { $('setupMsg').textContent = r.error === 'WRONG_PIN' ? 'Wrong PIN.' : ('Error: ' + r.error); return; }
    state.pin = pin; state.device = device; state.projects = r.projects;
    LS.set('pin', pin); LS.set('device', device); LS.set('projects', r.projects);
    startApp();
  } catch (e) { $('setupMsg').textContent = 'Cannot reach the server – check internet. (' + e.message + ')'; }
};
$('btnSettings').onclick = () => { if (confirm('Change PIN / device name? Waiting scans are kept.')) showSetup(); };

/* ---------- projects + search ---------- */
function fillProjects() {
  const q = ($('projSearch').value || '').trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const urlProj = new URLSearchParams(location.search).get('project');
  const list = state.projects.filter(p => words.every(w => (p.code + ' ' + p.name).toLowerCase().includes(w)));
  const want = (urlProj && !q ? urlProj : state.project) || '';
  $('project').innerHTML = '<option value="">' + (list.length ? '— Select project —' : 'No project matches') + '</option>' +
    list.map(p => '<option value="' + esc(p.code) + '">' + esc(p.code) + ' – ' + esc(p.name) + '</option>').join('');
  const keep = list.find(p => p.code.toUpperCase() === want.toUpperCase());
  $('project').value = keep ? keep.code : (q && list.length === 1 ? list[0].code : '');
  state.project = $('project').value; LS.set('project', state.project);
  showProj();
}
function showProj() {
  const p = state.projects.find(x => x.code === state.project);
  $('proj').textContent = p ? ('Scanning into: ' + p.code + ' – ' + p.name) : 'Pick a project to start scanning';
  $('proj').style.color = p ? '#1f3864' : '#d93025';
}
$('projSearch').oninput = fillProjects;
$('project').onchange = e => { state.project = e.target.value; LS.set('project', state.project); if (state.project) { $('projSearch').value = ''; fillProjects(); } else showProj(); };
async function refreshProjects() {
  try {
    const r = await api({ action: 'config', pin: state.pin });
    if (r.ok) { state.projects = r.projects; LS.set('projects', r.projects); fillProjects(); }
    else if (r.error === 'WRONG_PIN') showSetup('PIN was changed. Enter the new PIN.');
  } catch (e) {}
}

/* ---------- live camera, continuous (full-resolution frames) ---------- */
let stream = null, loopTimer = null, detector = null, busy = false;
const canvas = document.createElement('canvas'), ctx2d = canvas.getContext('2d', { willReadFrequently: true });
async function startCam() {
  try {
    await stopCam();
    const devId = state.camIndex >= 0 && state.cams[state.camIndex] ? state.cams[state.camIndex].deviceId : null;
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: devId ? { deviceId: { exact: devId }, width: { ideal: 1280 }, height: { ideal: 720 } } : { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
    const v = $('video'); v.srcObject = stream; await v.play();
    if (!detector && 'BarcodeDetector' in window) {
      try { const f = await BarcodeDetector.getSupportedFormats(); if (f.includes('qr_code')) detector = new BarcodeDetector({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13', 'data_matrix'].filter(x => f.includes(x)) }); } catch (e) {}
    }
    $('btnCam').textContent = 'Stop camera';
    loopTimer = setInterval(scanFrame, 140);
  } catch (e) {
    flash('ERROR', 'Camera blocked', '', 'Allow camera for this page (tap the 🔒 / ⓘ next to the address), then press Start camera.', 6000);
  }
}
async function scanFrame() {
  const v = $('video');
  if (busy || !v.videoWidth) return;
  busy = true;
  try {
    const vw = v.videoWidth, vh = v.videoHeight, side = Math.floor(Math.min(vw, vh) * 0.85);
    const sx = Math.floor((vw - side) / 2), sy = Math.floor((vh - side) / 2);
    const out = Math.min(side, 900);
    canvas.width = out; canvas.height = out;
    ctx2d.drawImage(v, sx, sy, side, side, 0, 0, out, out);
    let text = '';
    if (detector) {
      const r = await detector.detect(canvas);
      if (r && r.length) text = r[0].rawValue;
    } else if (window.jsQR) {
      const img = ctx2d.getImageData(0, 0, out, out);
      const r = jsQR(img.data, out, out, { inversionAttempts: 'dontInvert' });
      if (r && r.data) text = r.data;
    }
    if (text) onCode(text);
  } catch (e) {}
  busy = false;
}
async function stopCam() {
  if (loopTimer) { clearInterval(loopTimer); loopTimer = null; }
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  $('btnCam').textContent = 'Start camera';
}
$('btnCam').onclick = () => stream ? stopCam() : startCam();
$('btnFlip').onclick = async () => {
  try { const d = await navigator.mediaDevices.enumerateDevices(); state.cams = d.filter(x => x.kind === 'videoinput'); } catch (e) { return; }
  if (state.cams.length < 2) return;
  state.camIndex = (state.camIndex + 1) % state.cams.length; LS.set('camIndex', state.camIndex);
  startCam();
};
document.addEventListener('visibilitychange', () => { if (document.hidden) stopCam(); else if (state.pin && !$('app').classList.contains('hidden')) startCam(); });
