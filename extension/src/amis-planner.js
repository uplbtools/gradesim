(function () {
  'use strict';
  const ORIGIN = 'https://room-tba.uplb.tools';
  const BASE = 'https://api-amis.uplb.edu.ph/api';
  const data = globalThis.GradeSimAmis;
  let pending = null;
  void chrome.storage.local.remove('amisInstructors');
  let previousToken = localStorage.getItem('auth._token.local');

  async function get(path) {
    const token = localStorage.getItem('auth._token.local');
    if (!token || token === 'false') throw new Error('Log in to AMIS, then try again.');
    const headers = { Accept: 'application/json', Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}` };
    const session = localStorage.getItem('x-session-id');
    if (session) headers['X-Session-Id'] = session;
    const response = await fetch(`${BASE}${path}`, { headers, credentials: 'include', signal: AbortSignal.timeout(30000) });
    if (response.status === 401 || response.status === 403) {
      await chrome.storage.local.remove('amisInstructors');
      throw new Error('Log in to AMIS, then try again.');
    }
    if (!response.ok) throw new Error('AMIS couldn’t load the classes. Try again.');
    return response.json();
  }

  async function fetchInstructors(term) {
    const token = localStorage.getItem('auth._token.local');
    await chrome.storage.local.remove('amisInstructors');
    const names = Object.create(null);
    for (let page = 1; ; page++) {
      const params = new URLSearchParams({ page, items: 10000, status: 'Active', by_term_type: true,
        term_id: term, course_code_like: '--', section_like: '--', class_status: '--' });
      const payload = await get(`/students/classes?${params}`);
      const envelope = payload.classes;
      if (!envelope || !Array.isArray(envelope.data)) throw new Error('AMIS returned an unfamiliar class list.');
      const last = Number(envelope.last_page);
      if (!Number.isSafeInteger(last) || last < page || last > 100) throw new Error('AMIS returned an unfamiliar page count.');
      const found = data.instructors(envelope.data, term);
      for (const [key, values] of Object.entries(found)) names[key] = [...new Set([...(names[key] || []), ...values])];
      if (page === last) break;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    if (token !== localStorage.getItem('auth._token.local')) throw new Error('Your AMIS session changed. Try again.');
    await chrome.storage.local.set({ amisInstructors: { term: String(term), fetchedAt: Date.now(), names } });
    return { ok: true };
  }

  function refresh(term) {
    if (!Number.isSafeInteger(Number(term)) || Number(term) < 1000 || Number(term) > 9999) return Promise.resolve({ ok: false, error: 'Choose a valid term.' });
    if (pending) return Promise.resolve({ ok: false, error: 'AMIS is still refreshing. Try again shortly.' });
    pending = fetchInstructors(term).catch(error => ({ ok: false, error: error.message })).finally(() => { pending = null; });
    return pending;
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type !== 'FETCH_INSTRUCTORS') return false;
    refresh(message.term).then(reply);
    return true;
  });

  setInterval(() => {
    const token = localStorage.getItem('auth._token.local');
    if (token !== previousToken) {
      previousToken = token;
      chrome.storage.local.remove('amisInstructors');
    }
    launcher.hidden = !token || token === 'false';
  }, 2000);

  function element(tag, text) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    return el;
  }
  const host = element('div');
  const root = host.attachShadow({ mode: 'closed' });
  const style = element('style');
  style.textContent = `:host{all:initial;font:14px/1.5 system-ui;color:#292524}button,a{font:inherit}button{cursor:pointer}button:focus-visible,a:focus-visible{outline:3px solid #bd8618;outline-offset:3px}.launch{position:fixed;bottom:20px;right:20px;z-index:2147483646;border:0;border-radius:8px;padding:12px 18px;background:#7b1113;color:white;box-shadow:0 4px 14px #0003}dialog{position:fixed;inset:0;width:calc(100vw - 24px);height:calc(100dvh - 24px);max-width:none;max-height:none;margin:auto;padding:0;border:0;border-radius:8px;background:#faf9f6;color:#292524}dialog::backdrop{background:#0007}.panel{display:flex;flex-direction:column;height:100%}header{display:flex;align-items:center;gap:16px;padding:10px 16px;border-bottom:1px solid #d6d3d1}header strong{margin-right:auto}header a{color:#7b1113}header button{padding:6px 12px;border:1px solid #d6d3d1;border-radius:6px;background:white}iframe{width:100%;flex:1;border:0;min-height:0}.status{margin:0;padding:6px 16px;font-size:12px} [hidden]{display:none!important}@media(max-width:600px){header{gap:8px;flex-wrap:wrap}dialog{width:100vw;height:100dvh;border-radius:0}header strong{width:100%}}`;
  root.append(style);
  const launcher = element('button', 'Open class planner');
  launcher.className = 'launch';
  launcher.hidden = !previousToken || previousToken === 'false';
  root.append(launcher);
  document.documentElement.append(host);
  let dialog;
  launcher.addEventListener('click', async () => {
    if (dialog) { dialog.showModal(); return; }
    if (launcher.disabled) return;
    launcher.disabled = true;
    const { enlisted } = await chrome.storage.local.get('enlisted').catch(() => ({}));
    let term = Math.max(...Object.keys(enlisted || {}).map(Number));
    try {
      const schedule = await get('/scheduled-features/student_enlistment?role=student');
      term = schedule.nextSchedule?.term_id || schedule.activeTerm?.term_id || term;
    } catch { /* The planner can still open with its saved term. */ }
    const url = new URL('/amis-planner', ORIGIN);
    if (Number.isSafeInteger(Number(term)) && Number(term) > 0) url.searchParams.set('term', term);
    if (enlisted?.[term]?.length) {
      const json = JSON.stringify({ v: 1, t: Number(term), s: enlisted[term] });
      const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      url.searchParams.set('plan', encoded);
    }
    dialog = element('dialog');
    dialog.setAttribute('aria-label', 'Room TBA class planner');
    const panel = element('div'); panel.className = 'panel';
    const header = element('header');
    header.append(element('strong', 'Room TBA in AMIS'));
    const progress = element('a', 'Course progress');
    progress.href = 'https://gradesim.uplb.tools/?from=extension#planner'; progress.target = '_blank'; progress.rel = 'noopener noreferrer';
    const fallback = element('a', 'Open in a new tab');
    fallback.href = url.href; fallback.target = '_blank'; fallback.rel = 'noopener noreferrer';
    const close = element('button', 'Close');
    close.addEventListener('click', () => dialog.close());
    header.append(progress, fallback, close);
    const status = element('p', 'Loading the planner. If it doesn’t appear, open it in a new tab.'); status.className = 'status';
    status.setAttribute('role', 'status');
    const frame = element('iframe');
    frame.title = 'Room TBA class planner'; frame.referrerPolicy = 'no-referrer'; frame.src = url.href;
    const onReady = event => {
      if (event.origin !== ORIGIN || event.source !== frame.contentWindow || !['ROOM_TBA_PLANNER_READY', 'ROOM_TBA_PLANNER_CLOSE'].includes(event.data?.type)) return;
      if (event.data.type === 'ROOM_TBA_PLANNER_CLOSE') { dialog.close(); return; }
      status.textContent = 'Your plan is saved on this device. AMIS enlistment stays under your control.';
    };
    window.addEventListener('message', onReady);
    dialog.addEventListener('close', () => launcher.focus());
    panel.append(header, status, frame); dialog.append(panel); root.append(dialog); dialog.showModal(); launcher.disabled = false;
    if (Number.isFinite(term)) void refresh(term);
  });
})();
