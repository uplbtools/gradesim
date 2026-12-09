(function () {
  'use strict';
  const GRADESIM_ORIGIN = 'https://gradesim.uplb.tools';
  const ROOM_TBA_ORIGIN = 'https://room-tba.uplb.tools';
  const LAST_TAB_KEY = 'amisPlannerTab';
  const BASE = 'https://api-amis.uplb.edu.ph/api';
  const data = globalThis.GradeSimAmis;
  let pending = null;
  let live = null;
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
    const classes = [];
    for (let page = 1; ; page++) {
      const params = new URLSearchParams({ page, items: 10000, status: 'Active', by_term_type: true,
        term_id: term, course_code_like: '--', section_like: '--', class_status: '--' });
      const payload = await get(`/students/classes?${params}`);
      const envelope = payload.classes;
      if (!envelope || !Array.isArray(envelope.data)) throw new Error('AMIS returned an unfamiliar class list.');
      const last = Number(envelope.last_page);
      if (!Number.isSafeInteger(last) || last < page || last > 100) throw new Error('AMIS returned an unfamiliar page count.');
      classes.push(...envelope.data.map(data.offering));
      const found = data.instructors(envelope.data, term);
      for (const [key, values] of Object.entries(found)) names[key] = [...new Set([...(names[key] || []), ...values])];
      if (page === last) break;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    if (token !== localStorage.getItem('auth._token.local')) throw new Error('Your AMIS session changed. Try again.');
    live = { term: Number(term), classes };
    await chrome.storage.local.set({ amisInstructors: { term: String(term), fetchedAt: Date.now(), names, classes } });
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
      live = null;
      chrome.storage.local.remove('amisInstructors');
    }
    launcher.hidden = !token || token === 'false';
  }, 2000);

  const validTerm = term => Number.isSafeInteger(Number(term)) && Number(term) >= 1000 && Number(term) <= 9999;
  const validProgram = program => typeof program === 'string' && /^[A-Z0-9-]{2,20}$/i.test(program.trim());
  function validCodes(codes) {
    if (!Array.isArray(codes) || !codes.length || codes.length > 30) return null;
    const out = [];
    for (const code of codes) {
      if (typeof code !== 'string') return null;
      const trimmed = code.trim();
      if (!trimmed || trimmed.length > 32) return null;
      out.push(trimmed);
    }
    return out;
  }

  function encodePlan(term, refs) {
    const json = JSON.stringify({ v: 1, t: Number(term), s: refs });
    return btoa(String.fromCharCode(...new TextEncoder().encode(json)))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function buildGradeSimUrl({ take, term, embedded = false } = {}) {
    const url = new URL(embedded ? '/amis-planner/' : '/?from=extension#planner', GRADESIM_ORIGIN);
    if (take?.length && validTerm(term)) {
      url.searchParams.set('take', take.join(','));
      url.searchParams.set('term', String(term));
    }
    return url.href;
  }

  function buildRoomTbaUrl({ term, refs, program, embedded = false } = {}) {
    const url = new URL(embedded ? '/amis-planner' : '/planner', ROOM_TBA_ORIGIN);
    if (validTerm(term)) url.searchParams.set('term', String(term));
    if (refs?.length && validTerm(term)) url.searchParams.set('plan', encodePlan(term, refs));
    if (validProgram(program)) url.searchParams.set('program', program.trim().toUpperCase());
    return url.href;
  }

  function element(tag, text) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    return el;
  }

  const host = element('div');
  const root = host.attachShadow({ mode: 'closed' });
  const style = element('style');
  style.textContent = `:host{all:initial;font:14px/1.5 system-ui;color:#292524}button,a{font:inherit}button{cursor:pointer}button:focus-visible,a:focus-visible{outline:3px solid #bd8618;outline-offset:3px}.launch{position:fixed;bottom:20px;right:20px;z-index:2147483646;border:0;border-radius:8px;padding:12px 18px;background:#7b1113;color:white;box-shadow:0 4px 14px #0003}dialog{position:fixed;inset:0;width:calc(100vw - 24px);height:calc(100dvh - 24px);max-width:none;max-height:none;margin:auto;padding:0;border:0;border-radius:8px;background:#faf9f6;color:#292524}dialog::backdrop{background:#0007}.panel{display:flex;flex-direction:column;height:100%}header{display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid #d6d3d1}.brand{font-weight:700;margin-right:4px}.tabs{display:flex;gap:4px;margin-right:auto;background:#efede8;padding:3px;border-radius:8px}.tab{border:0;border-radius:6px;padding:5px 12px;background:transparent;color:#57534e;font-weight:500}.tab[aria-selected="true"]{background:white;color:#7b1113;font-weight:600;box-shadow:0 1px 2px #0001}header a{color:#7b1113}header .close{padding:6px 12px;border:1px solid #d6d3d1;border-radius:6px;background:white}.frames{flex:1;display:flex;min-height:0}iframe{width:100%;height:100%;flex:1;border:0;min-height:0}.status{margin:0;padding:6px 16px;font-size:12px;color:#57534e;border-bottom:1px solid #e7e5e4}[hidden]{display:none!important}@media(max-width:640px){header{gap:8px;flex-wrap:wrap}dialog{width:100vw;height:100dvh;border-radius:0}.tabs{order:3;width:100%;margin-right:0}.tab{flex:1}.brand{margin-right:auto}}`;
  root.append(style);
  const launcher = element('button', 'Open planner');
  launcher.className = 'launch';
  launcher.hidden = !previousToken || previousToken === 'false';
  root.append(launcher);
  document.documentElement.append(host);

  let dialog;
  launcher.addEventListener('click', async () => {
    if (dialog) {
      dialog.showModal();
      return;
    }
    if (launcher.disabled) return;
    launcher.disabled = true;

    const stored = await chrome.storage.local.get(['enlisted', 'selectedProgram', LAST_TAB_KEY]).catch(() => ({}));
    const enlisted = stored.enlisted || {};
    let currentProgram = validProgram(stored.selectedProgram) ? stored.selectedProgram.trim().toUpperCase() : null;
    const savedKeys = Object.keys(enlisted).map(Number).filter(validTerm);
    let currentTerm = savedKeys.length ? Math.max(...savedKeys) : null;
    try {
      const schedule = await get('/scheduled-features/student_enlistment?role=student');
      const detected = schedule.nextSchedule?.term_id || schedule.activeTerm?.term_id;
      if (validTerm(detected)) currentTerm = Number(detected);
    } catch { /* The planner can still open with its saved term. */ }

    let activeTab = stored[LAST_TAB_KEY] === 'room-tba' ? 'room-tba' : 'gradesim';
    let gradesimFrame = null;
    let roomTbaFrame = null;
    let gradesimReady = false;
    let roomTbaReady = false;
    let pendingGradeSimTake = null;
    let pendingRoomTbaImport = null;
    const sendLive = () => {
      if (!roomTbaReady || live?.term !== currentTerm || !roomTbaFrame?.contentWindow) return;
      roomTbaFrame.contentWindow.postMessage({ type: 'ROOM_TBA_LIVE_CLASSES', ...live }, ROOM_TBA_ORIGIN);
    };
    let gradesimNewTabUrl = buildGradeSimUrl();
    let roomTbaNewTabUrl = buildRoomTbaUrl({
      term: currentTerm,
      refs: validTerm(currentTerm) && enlisted[currentTerm]?.length ? enlisted[currentTerm] : null,
      program: currentProgram,
    });

    dialog = element('dialog');
    dialog.setAttribute('aria-label', 'GradeSim and Room TBA planner');
    const panel = element('div');
    panel.className = 'panel';
    const header = element('header');
    const brand = element('strong', 'GradeSim');
    brand.className = 'brand';

    const tablist = element('div');
    tablist.className = 'tabs';
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', 'Planner views');

    const tabGradeSim = element('button', 'Course planner');
    tabGradeSim.id = 'tab-gradesim';
    tabGradeSim.className = 'tab';
    tabGradeSim.type = 'button';
    tabGradeSim.setAttribute('role', 'tab');

    const tabRoomTba = element('button', 'Class schedule');
    tabRoomTba.id = 'tab-room-tba';
    tabRoomTba.className = 'tab';
    tabRoomTba.type = 'button';
    tabRoomTba.setAttribute('role', 'tab');
    tablist.append(tabGradeSim, tabRoomTba);

    const fallback = element('a', 'Open in a new tab');
    fallback.target = '_blank';
    fallback.rel = 'noopener noreferrer';
    const close = element('button', 'Close');
    close.className = 'close';
    close.type = 'button';
    close.addEventListener('click', () => dialog.close());
    header.append(brand, tablist, fallback, close);

    const status = element('p');
    status.className = 'status';
    status.setAttribute('role', 'status');

    const frames = element('div');
    frames.className = 'frames';

    function statusFor(tab) {
      if (tab === 'gradesim') {
        return gradesimReady
          ? 'Course planner ready. Your grades and plan stay in your browser.'
          : 'Loading course planner. If it doesn’t appear, open it in a new tab.';
      }
      return roomTbaReady
        ? 'Your plan is saved on this device. AMIS enlistment stays under your control.'
        : 'Loading class schedule. If it doesn’t appear, open it in a new tab.';
    }

    function mountGradeSim(handoff) {
      if (gradesimFrame) return;
      gradesimFrame = element('iframe');
      gradesimFrame.title = 'GradeSim course planner';
      gradesimFrame.referrerPolicy = 'no-referrer';
      gradesimFrame.src = buildGradeSimUrl({ take: handoff?.codes, term: handoff?.term, embedded: true });
      gradesimNewTabUrl = buildGradeSimUrl({ take: handoff?.codes, term: handoff?.term, embedded: false });
      frames.append(gradesimFrame);
    }

    function mountRoomTba(handoff) {
      if (roomTbaFrame) return;
      const term = handoff?.term ?? currentTerm;
      const refs = handoff?.refs ?? (validTerm(term) && enlisted[term]?.length ? enlisted[term] : null);
      const program = handoff?.program ?? currentProgram;
      roomTbaFrame = element('iframe');
      roomTbaFrame.title = 'Room TBA class schedule';
      roomTbaFrame.referrerPolicy = 'no-referrer';
      roomTbaFrame.src = buildRoomTbaUrl({ term, refs, program, embedded: true });
      roomTbaNewTabUrl = buildRoomTbaUrl({ term, refs, program, embedded: false });
      frames.append(roomTbaFrame);
    }

    function setActiveTab(tab, { persist = true, handoff = null } = {}) {
      activeTab = tab === 'room-tba' ? 'room-tba' : 'gradesim';
      const isGradeSim = activeTab === 'gradesim';
      tabGradeSim.setAttribute('aria-selected', isGradeSim ? 'true' : 'false');
      tabGradeSim.tabIndex = isGradeSim ? 0 : -1;
      tabRoomTba.setAttribute('aria-selected', isGradeSim ? 'false' : 'true');
      tabRoomTba.tabIndex = isGradeSim ? -1 : 0;

      if (isGradeSim) mountGradeSim(handoff);
      else mountRoomTba(handoff);

      if (gradesimFrame) gradesimFrame.hidden = !isGradeSim;
      if (roomTbaFrame) roomTbaFrame.hidden = isGradeSim;
      fallback.href = isGradeSim ? gradesimNewTabUrl : roomTbaNewTabUrl;
      status.textContent = statusFor(activeTab);

      if (persist) void chrome.storage.local.set({ [LAST_TAB_KEY]: activeTab }).catch(() => {});
      if (!isGradeSim && validTerm(currentTerm)) void refresh(currentTerm).then(sendLive);
    }

    tabGradeSim.addEventListener('click', () => setActiveTab('gradesim'));
    tabRoomTba.addEventListener('click', () => setActiveTab('room-tba'));
    tablist.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const next = activeTab === 'gradesim' ? 'room-tba' : 'gradesim';
      setActiveTab(next);
      (next === 'gradesim' ? tabGradeSim : tabRoomTba).focus();
    });

    const onMessage = event => {
      const payload = event.data;
      if (!payload || typeof payload !== 'object') return;
      if (event.origin === GRADESIM_ORIGIN && gradesimFrame && event.source === gradesimFrame.contentWindow) {
        if (payload.type === 'GRADESIM_PLANNER_READY') {
          gradesimReady = true;
          if (activeTab === 'gradesim') status.textContent = statusFor('gradesim');
          if (pendingGradeSimTake && gradesimFrame.contentWindow) {
            gradesimFrame.contentWindow.postMessage({ type: 'GRADESIM_TAKE_COURSES', ...pendingGradeSimTake }, GRADESIM_ORIGIN);
            pendingGradeSimTake = null;
          }
          return;
        }
        if (payload.type === 'GRADESIM_PLANNER_CLOSE') {
          dialog.close();
          return;
        }
        if (payload.type === 'GRADESIM_OPEN_ROOM_TBA') {
          const codes = validCodes(payload.codes);
          if (!validTerm(payload.term) || !codes) return;
          currentTerm = Number(payload.term);
          const program = validProgram(payload.program) ? payload.program.trim().toUpperCase() : currentProgram;
          if (program) currentProgram = program;
          const refs = codes.map(c => [c, '', '']);
          const plan = encodePlan(currentTerm, refs);
          roomTbaNewTabUrl = buildRoomTbaUrl({ term: currentTerm, refs, program, embedded: false });
          if (!roomTbaFrame) {
            setActiveTab('room-tba', { handoff: { term: currentTerm, refs, program } });
          } else {
            setActiveTab('room-tba');
            if (roomTbaReady && roomTbaFrame.contentWindow) {
              roomTbaFrame.contentWindow.postMessage({ type: 'ROOM_TBA_IMPORT_PLAN', term: currentTerm, plan, program }, ROOM_TBA_ORIGIN);
            } else {
              pendingRoomTbaImport = { term: currentTerm, plan, program };
            }
          }
        }
        return;
      }

      if (event.origin === ROOM_TBA_ORIGIN && roomTbaFrame && event.source === roomTbaFrame.contentWindow) {
        if (payload.type === 'ROOM_TBA_PLANNER_READY') {
          roomTbaReady = true;
          sendLive();
          if (activeTab === 'room-tba') status.textContent = statusFor('room-tba');
          if (pendingRoomTbaImport && roomTbaFrame.contentWindow) {
            roomTbaFrame.contentWindow.postMessage({ type: 'ROOM_TBA_IMPORT_PLAN', ...pendingRoomTbaImport }, ROOM_TBA_ORIGIN);
            pendingRoomTbaImport = null;
          }
          return;
        }
        if (payload.type === 'ROOM_TBA_PLANNER_CLOSE') {
          dialog.close();
          return;
        }
        if (payload.type === 'ROOM_TBA_OPEN_GRADESIM') {
          const codes = validCodes(payload.codes);
          if (!validTerm(payload.term) || !codes) return;
          const term = Number(payload.term);
          gradesimNewTabUrl = buildGradeSimUrl({ take: codes, term, embedded: false });
          if (!gradesimFrame) {
            setActiveTab('gradesim', { handoff: { term, codes } });
          } else {
            setActiveTab('gradesim');
            if (gradesimReady && gradesimFrame.contentWindow) {
              gradesimFrame.contentWindow.postMessage({ type: 'GRADESIM_TAKE_COURSES', term, codes }, GRADESIM_ORIGIN);
            } else {
              pendingGradeSimTake = { term, codes };
            }
          }
        }
      }
    };

    window.addEventListener('message', onMessage);
    dialog.addEventListener('close', () => launcher.focus());
    panel.append(header, status, frames);
    dialog.append(panel);
    root.append(dialog);
    setActiveTab(activeTab, { persist: false });
    dialog.showModal();
    launcher.disabled = false;
    if (validTerm(currentTerm)) void refresh(currentTerm).then(sendLive);
  });
})();
