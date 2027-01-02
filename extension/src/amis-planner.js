(function () {
  'use strict';
  const GRADESIM_ORIGIN = 'https://gradesim.uplb.tools';
  const ROOM_TBA_ORIGIN = 'https://room-tba.uplb.tools';
  const AMIS_ORIGIN = 'https://amis.uplb.edu.ph';
  const APPLY_STORAGE_KEY = 'amisApplySchedule';
  const APPLY_NOTICE_KEY = 'amisApplyNotice';
  const WAIT_MESSAGE = 'Checking your AMIS bookmarks… Keep this tab open.';
  const APPLY_STALE_MS = 3 * 60 * 1000;
  const DONE_MESSAGE = 'Your bookmarks match the planner.';
  const REMOVAL_PAUSED_MESSAGE = 'Existing AMIS courses removed. Course addition is paused while removal is being tested.';
  const ADD_PHASE_ENABLED = true;
  const BOOKMARK_WINDOW = 15000;
  const FAST_POLL = 25;
  const SEARCH_RETRY_WINDOW = 2200;
  const LAST_TAB_KEY = 'amisPlannerTab';
  const BASE = 'https://api-amis.uplb.edu.ph/api';
  const data = globalThis.GradeSimAmis;
  let localPending = null;
  let live = null;
  // The class cache must survive AMIS page loads: schedule generation on the
  // planner reads it, so wiping it here emptied every schedule run.
  let previousToken = localStorage.getItem('auth._token.local');
  let liveSender = null;
  chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName === 'local' && changes.amisInstructors) liveSender?.();
  });

  async function get(path) {
    const token = localStorage.getItem('auth._token.local');
    if (!token || token === 'false') throw new Error('Log in to AMIS, then try again.');
    const headers = { Accept: 'application/json', Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}` };
    const session = localStorage.getItem('x-session-id');
    if (session) headers['X-Session-Id'] = session;
    const response = await fetch(`${BASE}${path}`, { headers, credentials: 'include', signal: AbortSignal.timeout(30000) });
    if (response.status === 401 || response.status === 403) {
      throw new Error('Log in to AMIS, then try again.');
    }
    if (!response.ok) throw new Error('AMIS couldn’t load the classes. Try again.');
    return response.json();
  }

  // Compatibility fallback only. The normal refresh runs in the service
  // worker so the multi-megabyte class list never blocks this page.
  async function fetchInstructorsLocally(term) {
    const started = Date.now();
    const token = localStorage.getItem('auth._token.local');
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
    const fetchedAt = Date.now();
    live = { term: Number(term), classes, fetchedAt };
    // Only replace the cache after every page succeeded. Removing it first
    // emptied the planner whenever a refresh failed.
    await chrome.storage.local.set({ amisInstructors: { term: String(term), fetchedAt, names, classes } });
    return { ok: true, count: classes.length, ms: Date.now() - started, source: 'local' };
  }

  function refreshLocally(term) {
    if (!Number.isSafeInteger(Number(term)) || Number(term) < 1000 || Number(term) > 9999) return Promise.resolve({ ok: false, error: 'Choose a valid term.' });
    if (localPending) return Promise.resolve({ ok: false, error: 'AMIS is still refreshing. Try again shortly.' });
    localPending = fetchInstructorsLocally(term).catch(error => ({ ok: false, error: error.message })).finally(() => { localPending = null; });
    return localPending;
  }

  function classCredentials() {
    const token = localStorage.getItem('auth._token.local');
    if (!token || token === 'false') return null;
    return { token, sessionId: localStorage.getItem('x-session-id') || '' };
  }

  async function requestClassRefresh(term, { wait = true } = {}) {
    const credentials = classCredentials();
    if (!credentials) return { ok: false, error: 'Log in to AMIS, then try again.' };
    try {
      const result = await chrome.runtime.sendMessage({ type: 'AMIS_INSTRUCTORS_REFRESH', term, wait, ...credentials });
      if (result) return result;
    } catch { /* Extension reloaded: use the bounded local fallback. */ }
    return refreshLocally(term);
  }

  // Let the page finish its own boot before competing for AMIS bandwidth.
  function pageIdle() {
    return new Promise(resolve => {
      if (!document?.readyState) { resolve(); return; }
      const start = () => {
        if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 800 });
        else setTimeout(resolve, 250);
      };
      if (document.readyState === 'complete') start();
      else if (typeof addEventListener === 'function') addEventListener('load', start, { once: true });
      else start();
    });
  }

  async function activeTermId(forApply = false) {
    try {
      const payload = await get('/scheduled-features/student_enlistment?role=student');
      hideLoginNotice();
      const term = Number(payload?.activeTerm?.term_id || payload?.nextSchedule?.term_id);
      return Number.isSafeInteger(term) ? term : null;
    } catch (error) {
      if (forApply) throw error;
      return null;
    }
  }

  // A tiny metadata key lets the page decide whether a cache exists without
  // reading the multi-megabyte class list on every AMIS load.
  async function classCacheMeta(term) {
    try {
      const stored = await chrome.storage.local.get('amisClassMeta');
      const meta = stored?.amisClassMeta;
      // The meta key always describes the one class cache. If it is for another
      // term, this term has no cache; no need to read the full list.
      if (meta && Number(meta.fetchedAt) > 0) {
        return { ...meta, count: Number(meta.count) || 0, matches: String(meta.term) === String(term) };
      }
    } catch { /* fall through to the full cache */ }
    try {
      const stored = await chrome.storage.local.get('amisInstructors');
      const cache = stored?.amisInstructors;
      if (cache && Number(cache.fetchedAt) > 0) {
        const meta = { term: String(cache.term), fetchedAt: Number(cache.fetchedAt), count: cache.classes?.length || 0 };
        const matches = String(cache.term) === String(term);
        // Only persist the pointer for this term. A different term's cache is
        // left for the background/planner to replace, avoiding a meta/cache race.
        if (matches) {
          try { await chrome.storage.local.set({ amisClassMeta: meta }); } catch { /* optional */ }
        }
        return { ...meta, matches };
      }
    } catch { /* optional */ }
    return null;
  }

  // A full AMIS page load only fetches when this term has no cache at all.
  // Explicit Refresh and the silent post-Create refresh are the recache points.
  async function autoRefreshClassesOnLoad() {
    try {
      await pageIdle();
      // Do not compete with a schedule application that is using AMIS right now.
      const apply = await chrome.storage.local.get('amisApplySchedule').catch(() => null);
      if (apply?.amisApplySchedule?.active) return;
      const term = await activeTermId();
      if (!term) return;
      const meta = await classCacheMeta(term);
      if (meta?.matches) {
        try {
          console.info('[GradeSim] AMIS class cache reused', {
            term,
            trigger: 'amis-tab-load',
            count: meta.count,
            ageMs: Date.now() - Number(meta.fetchedAt || 0),
          });
        } catch { /* optional */ }
        return;
      }
      if (meta) {
        // Do not overwrite the planner's cache for another term. The planner
        // asks for its own term when it needs one.
        try {
          console.info('[GradeSim] AMIS class cache belongs to another term', {
            term,
            cachedTerm: meta.term,
            count: meta.count,
          });
        } catch { /* optional */ }
        return;
      }
      const started = Date.now();
      const result = await requestClassRefresh(term, { wait: true });
      try {
        console.info('[GradeSim] AMIS class auto-refresh', {
          term,
          trigger: 'amis-tab-load',
          ok: Boolean(result?.ok),
          reason: result?.ok ? 'updated' : (result?.error || 'background unavailable'),
          count: result?.count ?? 0,
          ms: result?.ms ?? Date.now() - started,
          source: result?.source || 'background',
        });
      } catch { /* optional */ }
    } catch { /* AMIS not logged in yet */ }
  }

  let applyRunning = false;
  let isApplyingLock = false;
  let applyState = null;
  let dialogControls = null;
  let dialogControlState = new Map();
  let applyHeartbeat = null;
  let applyNoticeTimer = null;

  // Match the planner's deadlines. A ticking tab is not evidence of progress.
  const APPLY_IDLE_MS = 120000;
  const APPLY_TOTAL_MS = 300000;
  let runDeadline = 0;
  let lastProgressAt = 0;
  let currentRequest = null;
  let interrupted = null;

  function checkRunDeadline() {
    if (interrupted) throw interrupted;
    if (!currentRequest) return;
    const now = Date.now();
    if (now >= runDeadline || now - lastProgressAt >= APPLY_IDLE_MS) {
      throw Object.assign(new Error('AMIS stopped responding. Check Active Enlistment before retrying.'), { code: 'APPLY_TIMEOUT' });
    }
  }

  function startApplyHeartbeat(state) {
    if (applyHeartbeat) return;
    currentRequest = state.requestId;
    runDeadline = Number(state.startedAt) + APPLY_TOTAL_MS;
    lastProgressAt = Number(state.updatedAt) || Number(state.startedAt);
    const beat = () => {
      try { checkRunDeadline(); } catch (error) {
        interrupted = error;
        void failApplySchedule(error, applyState || state);
        return;
      }
      void chrome.storage.local.set({ amisApplyHeartbeat: { requestId: state.requestId, at: Date.now() } });
    };
    checkRunDeadline();
    applyHeartbeat = setInterval(beat, 5000);
    beat();
  }

  function stopApplyHeartbeat(clear = true) {
    if (applyHeartbeat) clearInterval(applyHeartbeat);
    applyHeartbeat = null;
    currentRequest = null;
    if (clear) {
      try { chrome.storage.local.remove('amisApplyHeartbeat'); } catch { /* optional */ }
    }
  }

  chrome.storage.onChanged?.addListener((changes, area) => {
    const change = changes[APPLY_STORAGE_KEY];
    if (area !== 'local' || !currentRequest || change?.oldValue?.requestId !== currentRequest) return;
    if (change.newValue?.active && change.newValue.requestId === currentRequest) return;
    // A cleared or superseded run must never continue with stale DOM controls
    // or overwrite the replacement run with a late completion.
    interrupted = Object.assign(new Error('AMIS request ended.'), { code: 'APPLY_INTERRUPTED' });
    applyRunning = false;
    stopApplyHeartbeat(false);
    showApplyOverlay(false);
  });

  const normalizeText = value => String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();

  function normalizePlannedCourses(rawCourses) {
    if (!Array.isArray(rawCourses)) return [];
    const byCourse = new Map();
    for (const item of rawCourses) {
      if (!item) continue;
      if (typeof item === 'string') {
        const code = normalizeText(item);
        if (code && !byCourse.has(code)) {
          byCourse.set(code, { courseCode: code, lectureSection: null, childSection: null, sections: [] });
        }
        continue;
      }
      if (Array.isArray(item)) {
        const code = normalizeText(item[0]);
        const sec = normalizeText(item[1]);
        const type = normalizeText(item[2] || 'LEC');
        if (!code) continue;
        let entry = byCourse.get(code);
        if (!entry) {
          entry = { courseCode: code, lectureSection: null, childSection: null, sections: [] };
          byCourse.set(code, entry);
        }
        if (sec && !entry.sections.includes(sec)) entry.sections.push(sec);
        if (sec) {
          if (type === 'LEC' || !entry.lectureSection) entry.lectureSection = sec;
          else if (!entry.childSection && sec !== entry.lectureSection) entry.childSection = sec;
        }
        continue;
      }
      if (typeof item === 'object') {
        const code = normalizeText(item.courseCode || item.course || item.code);
        if (!code) continue;
        let entry = byCourse.get(code);
        if (!entry) {
          entry = { courseCode: code, lectureSection: null, childSection: null, sections: [] };
          byCourse.set(code, entry);
        }
        if (item.lectureSection) {
          const lec = normalizeText(item.lectureSection);
          if (lec) {
            entry.lectureSection = lec;
            if (!entry.sections.includes(lec)) entry.sections.push(lec);
          }
        }
        if (item.childSection) {
          const child = normalizeText(item.childSection);
          if (child) {
            entry.childSection = child;
            if (!entry.sections.includes(child)) entry.sections.push(child);
          }
        }
        if (item.section) {
          const sec = normalizeText(item.section);
          const type = normalizeText(item.type || 'LEC');
          if (sec) {
            if (!entry.sections.includes(sec)) entry.sections.push(sec);
            if (type === 'LEC' || !entry.lectureSection) entry.lectureSection = sec;
            else if (!entry.childSection && sec !== entry.lectureSection) entry.childSection = sec;
          }
        }
        if (Array.isArray(item.sections)) {
          for (const s of item.sections) {
            const sec = normalizeText(s);
            if (!sec) continue;
            if (!entry.sections.includes(sec)) entry.sections.push(sec);
            if (!entry.lectureSection) entry.lectureSection = sec;
            else if (!entry.childSection && sec !== entry.lectureSection) entry.childSection = sec;
          }
        }
      }
    }
    return [...byCourse.values()];
  }

  const visible = el => !!el && el.isConnected !== false && (el.getClientRects?.().length ?? 1) > 0;
  const CONTROL_SELECTOR = 'button,a,[role="button"],input[type="button"],input[type="submit"]';
  const buttonText = el => {
    const text = String(el?.textContent || el?.value || '').trim();
    return normalizeText(text || el?.getAttribute?.('aria-label') || el?.getAttribute?.('title') || el?.dataset?.action);
  };
  const controlHasLabel = (el, label) => {
    const text = buttonText(el);
    return text === label || text.startsWith(`${label} `);
  };

  function progressMessage(state) {
    if (state?.status === 'removing') return 'Updating your bookmarks… Keep this tab open.';
    if (state?.addingCourse && state.pendingCourses?.length && state.courses?.length) {
      const total = state.courses.length;
      const remaining = state.pendingCourses.length;
      return `Adding ${state.addingCourse} · ${total - remaining + 1} of ${total}`;
    }
    return state?.status === 'adding' ? 'Checking your sections…' : WAIT_MESSAGE;
  }

  function showApplyOverlay(active, message = WAIT_MESSAGE) {
    isApplyingLock = active;
    launcher.disabled = active;
    if (dialogControls) {
      for (const control of dialogControls) {
        if (active) {
          if (!dialogControlState.has(control)) {
            dialogControlState.set(control, {
              disabled: Boolean(control.disabled),
              ariaDisabled: control.getAttribute?.('aria-disabled') ?? null,
            });
          }
          if ('disabled' in control) control.disabled = true;
          control.setAttribute?.('aria-disabled', 'true');
        } else {
          const previous = dialogControlState.get(control);
          if (previous && 'disabled' in control) control.disabled = previous.disabled;
          if (previous?.ariaDisabled == null) control.removeAttribute?.('aria-disabled');
          else control.setAttribute?.('aria-disabled', previous.ariaDisabled);
        }
      }
      if (!active) dialogControlState.clear();
    }

    let overlay = root.querySelector?.('[data-gradesim-apply-overlay]');
    if (active && !overlay) {
      const style = element('style');
      style.setAttribute('data-gradesim-apply-style', 'true');
      style.textContent = `.apply-overlay{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:flex-start;justify-content:center;padding:24px;pointer-events:all;user-select:none;background:rgba(30,20,24,.14);cursor:wait}.apply-overlay__message{max-width:520px;padding:14px 22px;border-left:4px solid #861435;border-radius:9px;background:#fff;color:#38202a;font:600 15px/1.5 system-ui,sans-serif;text-align:center;box-shadow:0 4px 20px #0003}`;
      overlay = element('div');
      overlay.className = 'apply-overlay';
      overlay.setAttribute('data-gradesim-apply-overlay', 'true');
      overlay.setAttribute('role', 'status');
      overlay.setAttribute('aria-live', 'polite');
      overlay.tabIndex = 0;
      const label = element('div', message);
      label.className = 'apply-overlay__message';
      overlay.append(label);
      root.append(style, overlay);
      overlay.focus();
    } else if (active && overlay) {
      const label = overlay.querySelector?.('.apply-overlay__message');
      if (label) label.textContent = message;
    } else if (!active && overlay) {
      overlay.remove();
      root.querySelector?.('[data-gradesim-apply-style]')?.remove();
    }
  }

  async function setApplyState(nextState) {
    if (nextState?.active) {
      requireSafeEnrollment();
      lastProgressAt = Date.now();
    }
    applyState = nextState;
    await chrome.storage.local.set({ [APPLY_STORAGE_KEY]: nextState });
    if (nextState?.active) requireSafeEnrollment();
    showApplyOverlay(Boolean(nextState?.active), progressMessage(nextState));
  }

  function dismissApplyNotice(notice) {
    if (!notice) return;
    notice.style.opacity = '0';
    notice.style.transform = 'translateY(-6px)';
    setTimeout(() => notice.remove(), 350);
  }

  function showApplyNotice(message, isError = false) {
    if (applyNoticeTimer) clearTimeout(applyNoticeTimer);
    applyNoticeTimer = null;
    root.querySelector?.('[data-gradesim-apply-notice]')?.remove();
    const notice = element('div', message);
    notice.setAttribute('role', isError ? 'alert' : 'status');
    notice.setAttribute('data-gradesim-apply-notice', 'true');
    // Below the AMIS header and click-through, so it can never cover the
    // account menu while it is visible. It fades on its own afterwards.
    notice.style.cssText = `position:fixed;top:72px;right:18px;z-index:2147483647;max-width:min(520px,calc(100vw - 36px));padding:12px 16px;border:1px solid ${isError ? '#dc2626' : '#86efac'};border-radius:8px;background:${isError ? '#fef2f2' : '#dcfce7'};color:${isError ? '#991b1b' : '#166534'};font:600 14px/1.4 system-ui,sans-serif;box-shadow:0 4px 16px #0002;pointer-events:none;opacity:1;transition:opacity .35s ease,transform .35s ease`;
    root.append(notice);
    applyNoticeTimer = setTimeout(() => {
      applyNoticeTimer = null;
      dismissApplyNotice(notice);
    }, isError ? 12000 : 6000);
  }

  function waitUntil(check, { timeout = 30000, interval = FAST_POLL, description = 'AMIS page' } = {}) {
    return new Promise((resolve, reject) => {
      // Fast path for rows already present, including synchronous AMIS updates.
      try {
        const ready = check();
        if (ready) { resolve(ready); return; }
      } catch { /* Wait for the next render. */ }
      let observer = null;
      let pollTimer = null;
      let timeoutTimer = null;
      let settled = false;
      const cleanup = () => {
        observer?.disconnect();
        if (pollTimer) clearInterval(pollTimer);
        if (timeoutTimer) clearTimeout(timeoutTimer);
      };
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else resolve(value);
      };
      const poll = () => {
        try { checkRunDeadline(); } catch (error) { finish(error); return; }
        if (safety?.locked) { finish(Object.assign(new Error(safety.message), { code: "HELD_COURSES" })); return; }
        let result;
        try { result = check(); } catch { result = null; }
        if (result) finish(null, result);
      };
      if (typeof globalThis.MutationObserver === 'function' && document.documentElement) {
        observer = new MutationObserver(poll);
        observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
      }
      pollTimer = setInterval(poll, interval);
      timeoutTimer = setTimeout(() => finish(new Error(`Timed out waiting for ${description}.`)), timeout);
      poll();
    });
  }

  function dispatchMouseFallback(control) {
    requireSafeEnrollment();
    const view = control.ownerDocument?.defaultView || globalThis;
    const base = { bubbles: true, cancelable: true, view, button: 0 };
    try { control.focus?.(); } catch { /* Continue with the event fallback. */ }
    const pointer = (type, buttons) => {
      if (typeof globalThis.PointerEvent !== 'function') return;
      try {
        requireSafeEnrollment();
        control.dispatchEvent(new PointerEvent(type, {
          ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons,
        }));
      } catch { /* Some older browsers do not support synthetic pointer events. */ }
    };
    const mouse = (type, buttons) => {
      try {
        const event = typeof globalThis.MouseEvent === 'function'
          ? new MouseEvent(type, { ...base, buttons })
          : new Event(type, { bubbles: true, cancelable: true });
        requireSafeEnrollment();
        control.dispatchEvent(event);
      } catch { /* The regular click and state verification remain the primary path. */ }
    };
    pointer('pointerdown', 1);
    mouse('mousedown', 1);
    pointer('pointerup', 0);
    mouse('mouseup', 0);
    mouse('click', 0);
  }

  async function activateDomControl(control, check, {
    timeout = 30000, description = 'the AMIS page to update', fallbackDelay = 1200,
    watch = control.parentElement || document.documentElement,
  } = {}) {
    let observedMutation = false;
    let observer = null;
    if (typeof globalThis.MutationObserver === 'function' && watch) {
      observer = new MutationObserver(() => { observedMutation = true; });
      observer.observe(watch, { childList: true, subtree: true, attributes: true, characterData: true });
    }
    const clickStarted = Date.now();
    try {
      control.focus?.();
      requireSafeEnrollment();
      control.click();
    } catch { /* Try the framework-friendly pointer/mouse fallback below. */ }
    const clickDuration = Date.now() - clickStarted;
    if (await waitUntil(check, { timeout: fallbackDelay, interval: 100 }).catch(() => false)) {
      observer?.disconnect();
      return true;
    }
    const mayFallback = !observedMutation && clickDuration < 120
      && control.isConnected !== false && !control.disabled
      && control.getAttribute?.('aria-busy') !== 'true'
      && !control.closest?.('[aria-busy="true"]');
    observer?.disconnect();
    if (mayFallback) dispatchMouseFallback(control);
    return waitUntil(check, { timeout, description });
  }

  function findExactText(text) {
    const matches = [...(document.querySelectorAll?.('h1,h2,h3,h4,h5,h6,div,span,p,strong,label') || [])]
      .filter(el => visible(el) && buttonText(el) === text);
    return matches.find(el => !matches.some(other => other !== el && el.contains?.(other))) || null;
  }

  function controlsIn(scope) {
    return [...(scope?.querySelectorAll?.(CONTROL_SELECTOR) || [])].filter(visible);
  }

  const looksLikeCourseEntry = el => {
    const text = enrollmentRowText(el);
    return /(?:^|\s)[A-Z][A-Z0-9&-]*(?:\s+[A-Z0-9&-]+)*\s+\d{1,3}(?:\.\d+)?[A-Z]?(?:\s|$)/.test(text);
  };
  const isDisabledControl = control => {
    let pointerEvents = control?.style?.pointerEvents;
    try { pointerEvents ||= globalThis.getComputedStyle?.(control)?.pointerEvents; } catch { /* Detached node. */ }
    return Boolean(control?.disabled
      || control?.hasAttribute?.('disabled')
      || String(control?.getAttribute?.('aria-disabled')).toLowerCase() === 'true'
      || control?.matches?.(':disabled')
      || control?.classList?.contains('disabled')
      || control?.classList?.contains('is-disabled')
      || control?.classList?.contains('pointer-events-none')
      || pointerEvents === 'none');
  };

  function hasEmptyEnlistmentMessage(scope) {
    // textContent concatenates adjacent blocks into "Status/ActionNo Active…".
    return /\bNO ACTIVE ENLISTMENTS?\b/.test(enrollmentRowText(scope));
  }

  function enlistmentContainer() {
    const byId = document.querySelector?.('#active-enlistment, #active-enlistments');
    if (byId) return byId;
    const heading = findExactText('ACTIVE ENLISTMENT');
    if (!heading) return null;
    let node = heading.parentElement;
    while (node && node !== document.body) {
      const searchSibling = [...(node.children || [])].find(child =>
        !child.contains?.(heading) && /\bSEARCH CLASS\b/.test(buttonText(child)));
      if (searchSibling) return [...node.children].find(child => child.contains?.(heading)) || heading.parentElement;
      const controls = controlsIn(node);
      const hasAction = controls.some(control => controlHasLabel(control, 'REMOVE') || controlHasLabel(control, 'CANCEL'));
      if (hasAction || hasEmptyEnlistmentMessage(node)) return node;
      node = node.parentElement;
    }
    return heading.parentElement;
  }

  // One course can have two class buttons (lecture and recitation). Start
  // at the row action, not the grid layout, which also wraps groups of rows.
  function enlistmentRows(scope = enlistmentContainer()) {
    if (!scope) return [];
    const rows = new Set();
    const actions = controlsIn(scope).filter(control =>
      controlHasLabel(control, 'REMOVE') || controlHasLabel(control, 'CANCEL') || buttonText(control) === 'ENLIST');
    for (const control of actions) {
      for (let node = control.parentElement; node && node !== scope; node = node.parentElement) {
        if (!looksLikeCourseEntry(node)) continue;
        if (actions.some(other => other !== control && buttonText(other) === buttonText(control)
            && node.contains(other))) break;
        if (/\bBOOKMARKED\b/.test(enrollmentRowText(node)) || HELD_STATUS.test(enrollmentRowText(node))) {
          rows.add(node);
          break;
        }
      }
    }
    return [...rows];
  }

  // Cheap "is there still a Remove/Cancel to press" counter. It skips
  // getComputedStyle and the full text scan so polling it every frame is safe;
  // the authoritative emptiness gate below still runs the full check.
  function removalWorkload() {
    const scope = enlistmentContainer();
    if (!scope) return 0;
    const red = scope.querySelectorAll?.('button.bg-red-500')?.length || 0;
    if (red) return red;
    return [...(scope.querySelectorAll?.(CONTROL_SELECTOR) || [])]
      .filter(control => controlHasLabel(control, 'REMOVE') || controlHasLabel(control, 'CANCEL')).length;
  }

  function enlistmentIsEmpty() {
    const scope = enlistmentContainer();
    if (!scope) return false;
    // A live Remove means there is still a course.
    if (removalWorkload() > 0) return false;
    if (enlistmentRows().length > 0) return false;
    return hasEmptyEnlistmentMessage(scope);
  }

  function enlistmentStateReady() {
    const scope = enlistmentContainer();
    if (!scope || scope.matches?.('[aria-busy="true"]') || scope.querySelector('[aria-busy="true"]')) return false;
    // AMIS paints the disabled Enlist All header before loading any data.
    // Wait for an explicit empty state or complete, actionable bookmark rows.
    // Cancel and held statuses are terminal too, so the safety guard can stop.
    const controls = controlsIn(scope);
    if (controls.some(control => controlHasLabel(control, 'CANCEL'))) return true;
    const rows = enlistmentRows(scope);
    if (hasHeldStatus(scope)) return true;
    const removeCount = controls.filter(control => controlHasLabel(control, 'REMOVE')).length;
    const bookmarkCount = (enrollmentRowText(scope).match(/\bBOOKMARKED\b/g) || []).length;
    if (!rows.length) return !removeCount && !bookmarkCount && enlistmentIsEmpty();
    return rows.length === removeCount && rows.length === bookmarkCount
      && rows.every(row => canRemoveBookmark(findRowButton(row, 'REMOVE'), row));
  }

  function plannedSections(course) {
    return [...new Set([course?.lectureSection, course?.childSection, ...(course?.sections || [])].filter(Boolean))];
  }

  // Take one snapshot per synchronous check. Never reuse nodes across an
  // await: AMIS can replace the entire list when a bookmark is confirmed.
  function bookmarkSnapshot() {
    return enlistmentRows().map(row => {
      const text = enrollmentRowText(row);
      const choices = [...row.querySelectorAll('select,button,[role="button"]')]
        .filter(visible).map(enrollmentRowText);
      return { text, choices, bookmarked: /\bBOOKMARKED\b/.test(text) };
    });
  }

  function enlistmentRowsFor(course, snapshot = bookmarkSnapshot()) {
    return snapshot.filter(item => containsWholeValue(item.text, course.courseCode));
  }

  function sectionLabels(item, course) {
    const labels = item.choices.filter(label => containsWholeValue(label, course.courseCode));
    return (labels.length ? labels : [item.text]).map(label => label
      .replaceAll(course.courseCode, '')
      .replace(/\b\d+(?:\.\d+)?\s*UNITS?\b/g, '')
      .replace(/\b(BOOKMARKED|REMOVE|ENLIST)\b/g, '')
      .trim());
  }

  // A lab can be a second button in one row, or a separate bookmarked row.
  // Account for every planned section and every selected class in both cases.
  function enlistmentHasBookmarkedCourse(course, snapshot = bookmarkSnapshot()) {
    const rows = enlistmentRowsFor(course, snapshot);
    const targets = plannedSections(course);
    if (!rows.length || rows.length > targets.length || rows.some(item => !item.bookmarked)) return false;
    const labels = rows.flatMap(item => sectionLabels(item, course));
    return labels.length <= targets.length
      && labels.every(label => targets.some(section => containsWholeSection(label, section)))
      && targets.every(section => labels.some(label => containsWholeSection(label, section)));
  }

  function enlistmentContainsOnlyCourses(courses, snapshot = bookmarkSnapshot()) {
    return snapshot.every(item => item.bookmarked && courses.some(course =>
      containsWholeValue(item.text, course.courseCode)
      && sectionLabels(item, course).every(label =>
        plannedSections(course).some(section => containsWholeSection(label, section)))));
  }

  function hasEnrollmentSection() {
    // Check the id first: the text scan walks the whole document and this is
    // called from the readiness poll.
    if (document.querySelector?.('#active-enlistment, #active-enlistments')) return true;
    return Boolean(findExactText('ACTIVE ENLISTMENT'));
  }

  function assertEnrollmentTerm(expected) {
    // The API's active term can differ from the selected term in the
    // enrollment form. Do not act on a different list during a rerender.
    const term = document.querySelector('select[name="term"],select[name="term_id"],#vs1__combobox');
    if (!visible(term)) return;
    const selected = term.tagName === 'SELECT' ? term.selectedOptions?.[0] : term;
    const displayed = normalizeText(selected?.textContent).match(/^(\d{4})\b/)?.[1]
      || String(selected?.value || '').match(/^\d{4}$/)?.[0];
    if (displayed && Number(displayed) !== Number(expected)) {
      throw new Error('AMIS is displaying a different term. Check the selected term before applying.');
    }
  }

  function findRowButton(row, label) {
    return controlsIn(row).find(button => controlHasLabel(button, label));
  }

  function actionConfirmationDialogs(action) {
    const dialogs = [...(document.querySelectorAll?.('dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"],.modal.show,.modal.in') || [])]
      .filter(dialog => visible(dialog) && !dialog.hasAttribute?.('data-gradesim-apply-overlay'));
    return dialogs.filter(dialog => {
      const text = buttonText(dialog);
      if (!text || /\b(ENLIST NOW|CANCEL ENLISTMENT|APPLY FILTER)\b/.test(text)) return false;
      if (!/\b(COURSES?|CLASSES|CLASS|BOOKMARKS?|SECTIONS?|ENLISTMENT)\b/.test(text)) return false;
      const matchesAction = action === 'remove' ? /\b(REMOVE|DELETE|DROP)\b/.test(text) : /\b(ADD|BOOKMARK)\b/.test(text);
      return matchesAction && controlsIn(dialog).some(control => /^(REMOVE|DELETE|YES|CONFIRM|OK|ADD)\b/.test(buttonText(control)));
    });
  }

  function acceptAmisConfirmation(action, pressed) {
    for (const dialog of actionConfirmationDialogs(action)) {
      const accepted = controlsIn(dialog).find(control => {
        const label = buttonText(control);
        const isConfirm = action === 'remove'
          ? /^(REMOVE|DELETE|YES|CONFIRM|OK)\b/.test(label)
          : /^(ADD|YES|CONFIRM|OK)\b/.test(label);
        return isConfirm && !isDisabledControl(control);
      });
      if (!accepted || pressed.has(accepted)) continue;
      pressed.add(accepted);
      requireSafeEnrollment();
      accepted.click();
    }
  }

  function pressKey(control, key = 'Enter') {
    requireSafeEnrollment();
    try { control.focus?.(); } catch { /* Continue with synthetic key events. */ }
    const keyCode = key === ' ' ? 32 : 13;
    for (const type of ['keydown', 'keypress', 'keyup']) {
      try {
        requireSafeEnrollment();
        control.dispatchEvent(new KeyboardEvent(type, {
          key, code: key === ' ' ? 'Space' : 'Enter', bubbles: true, cancelable: true,
          keyCode, which: keyCode,
        }));
      } catch {
        requireSafeEnrollment();
        control.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
      }
    }
  }

  // Check synchronously, then on DOM changes. The timer only covers controls
  // whose state changes without a DOM mutation (e.g. a selected option).
  async function waitForAction(check, action, timeout, pressed = new WeakSet()) {
    return waitUntil(() => {
      if (check()) return true;
      acceptAmisConfirmation(action, pressed);
      return false;
    }, { timeout, interval: 100 }).catch(() => false);
  }

  function canRemoveBookmark(control, row) {
    return Boolean(row && control && !isDisabledControl(control)
      && controlHasLabel(control, 'REMOVE') && /\bBOOKMARKED\b/.test(enrollmentRowText(row)));
  }

  const HELD_STATUS = /\b(ENLISTED|ENROLLED|FINALIZED|WAITLISTED)\b/;

  // A held class may have no action button. The units footer is a summary,
  // not a course status, including when it reads "Enlisted Academic Units: 0".
  function hasHeldStatus(scope) {
    return HELD_STATUS.test(enrollmentRowText(scope).replace(/\bENLISTED\s+(?:ACADEMIC\s+)?UNITS\b/g, ''));
  }
  const HELD_MESSAGE = 'AMIS has enlisted courses. Apply stopped. Check Active Enlistment before making further changes.';

  // Enlisted rows only offer Cancel, so any Cancel in the panel means a held course.
  // Watch even when Apply isn't running. Read status cells only inside
  // Active Enlistment, never the "Enlisted Academic Units" footer or dialogs.
  let enrollmentObserver;
  const safety = globalThis.chrome?.runtime?.id && data?.enrollmentLock?.(message => {
    enrollmentObserver?.disconnect();
    if (applyRunning) {
      stopApplyHeartbeat();
      showApplyOverlay(false);
      showApplyNotice(message, true);
    }
  });
  function inspectEnrollment() {
    if (!safety || safety.locked) return;
    if (!document.querySelector?.('#active-enlistment, #active-enlistments') &&
        !/^\/student\/enrollment\/?$/.test(globalThis.location?.pathname || '')) return;
    const panel = enlistmentContainer();
    if (!panel) return;
    for (const el of panel.querySelectorAll?.('span,td,div,p,strong,small,label,[role="cell"]') || []) {
      if (el.closest?.('dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"],[hidden],[aria-hidden="true"],select')) continue;
      if (!/^(ENLISTED|ENROLLED|FINALIZED)$/i.test(el.textContent?.trim())) continue;
      if (visible(el) && getComputedStyle(el).visibility !== 'hidden') {
        safety.protect();
        return;
      }
    }
    // Some AMIS layouts render status as a bare text node next to Cancel.
    for (const button of controlsIn(panel)) {
      if (!controlHasLabel(button, 'CANCEL') || !visible(button) ||
          button.closest?.('dialog,[role="dialog"],[aria-modal="true"],[aria-hidden="true"]')) continue;
      const row = button.closest?.('tr,[role="row"],.grid') || button.parentElement;
      if (row && /\b(?:ENLISTED|ENROLLED|FINALIZED)\b/i.test((row.innerText || '')
        .replace(/\bNOT\s+(?:ENLISTED|ENROLLED|FINALIZED)\b/ig, '')
        .replace(/\bENLISTED\s+(?:ACADEMIC\s+)?UNITS\b/ig, ''))) {
        safety.protect();
        return;
      }
    }
  }
  function requireSafeEnrollment() {
    checkRunDeadline();
    inspectEnrollment();
    if (safety?.locked) throw Object.assign(new Error(safety.message), { code: 'HELD_COURSES' });
  }
  if (safety && typeof MutationObserver === 'function') {
    enrollmentObserver = new MutationObserver(inspectEnrollment);
    enrollmentObserver.observe(document.documentElement, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ['class', 'hidden', 'style', 'aria-hidden'],
    });
    queueMicrotask(inspectEnrollment);
  }

  function assertNoHeldCourses() {
    requireSafeEnrollment();
    const scope = enlistmentContainer();
    if (!scope) return;
    if (controlsIn(scope).some(control => controlHasLabel(control, 'CANCEL'))
        || hasHeldStatus(scope)) {
      throw new Error(HELD_MESSAGE);
    }
  }

  function removalComplete(kept) {
    if (!kept.length) return enlistmentIsEmpty();
    const snapshot = bookmarkSnapshot();
    return enlistmentContainsOnlyCourses(kept, snapshot)
      && kept.every(course => enlistmentHasBookmarkedCourse(course, snapshot));
  }

  // Issue each enabled removal in one pass. A delayed response, re-render
  // or duplicate event is not a reason to submit a second Remove.
  function burstRemoveCourses(targets, pressed) {
    let clicked = 0;
    for (const { row, control, key } of targets) {
      if (pressed.has(key) || !control?.isConnected || !canRemoveBookmark(control, row)) continue;
      if (actionConfirmationDialogs('remove').length) break;
      if (enrollmentRowText(row) !== key) break;
      pressed.add(key);
      requireSafeEnrollment();
      control.click();
      clicked++;
    }
    return clicked;
  }

  async function removeExistingCourses(state) {
    assertNoHeldCourses();
    const initial = bookmarkSnapshot();
    const kept = normalizePlannedCourses(state.courses).filter(course => enlistmentHasBookmarkedCourse(course, initial));
    const pressed = new Set();
    const maxRemovals = 100;
    const isKept = row => kept.some(course => containsWholeValue(enrollmentRowText(row), course.courseCode));
    for (let round = 0; round < maxRemovals; round++) {
      assertNoHeldCourses();
      assertEnrollmentTerm(state.term);
      if (removalComplete(kept)) return kept;
      const targets = enlistmentRows().filter(row => !isKept(row)).map(row =>
        ({ row, control: findRowButton(row, 'REMOVE'), key: enrollmentRowText(row) }));
      if (!targets.length || targets.some(({ key, control }) =>
        !control || !/\bBOOKMARKED\b/.test(key))) {
        throw new Error('Check Active Enlistment. AMIS did not show a removable bookmark for each course.');
      }
      const clicked = burstRemoveCourses(targets, pressed);
      const changed = await waitForAction(() => {
        if (removalComplete(kept)) return true;
        const rows = enlistmentRows().filter(row => !isKept(row));
        return rows.length > 0 && rows.some(row =>
          !pressed.has(enrollmentRowText(row)) && canRemoveBookmark(findRowButton(row, 'REMOVE'), row))
          && !actionConfirmationDialogs('remove').length;
      }, 'remove', BOOKMARK_WINDOW);
      if (!changed) throw new Error('AMIS has not confirmed all removals. Check Active Enlistment before retrying.');
      state.completedRemovals = (state.completedRemovals || 0) + clicked;
    }
    throw new Error('Check Active Enlistment before changing any more bookmarks.');
  }

  function filterPanel() {
    const containers = [...(document.querySelectorAll?.(
      '[role="dialog"][aria-modal="true"],dialog[open],[role="dialog"],.modal,.modal-dialog',
    ) || [])];
    const withApply = containers
      .filter(node => visible(node)
        && controlsIn(node).some(control => /^APPLY FILTER\b/.test(buttonText(control))))
      .sort((a, b) => (a.textContent?.length || 0) - (b.textContent?.length || 0));
    if (withApply.length) return withApply[0];
    const apply = controlsIn(document).find(control => /^APPLY FILTER\b/.test(buttonText(control)));
    if (!apply) return null;
    let node = apply.parentElement;
    let best = null;
    for (let depth = 0; node && depth < 12; depth++, node = node.parentElement) {
      const text = normalizeText(node.textContent);
      if (text.includes('COURSE CODE') || /\bSECTION\b/.test(text)) {
        best = node;
        if (text.length < 800) return node;
      }
    }
    return best;
  }

  function inputForCaption(panel, caption) {
    const selector = 'input,textarea,select';
    const usable = field => field?.matches?.(selector) && visible(field)
      && !/^(hidden|button|submit|reset|checkbox|radio)$/i.test(field.type || '');
    const key = text => normalizeText(text).replace(/[\s_*-]/g, '');
    const wanted = key(caption);
    for (const scope of new Set([panel, document])) {
      const labels = [...scope.querySelectorAll('label,span,div,p,strong,th,legend')]
        .filter(label => visible(label) && key(buttonText(label)) === wanted);
      for (const label of labels) {
        const id = label.getAttribute('for');
        const field = (id && document.getElementById(id)) || label.querySelector(selector);
        if (usable(field)) return field;
        const sibling = label.nextElementSibling;
        if (usable(sibling)) return sibling;
        const nested = sibling?.querySelector(selector);
        if (usable(nested)) return nested;
      }
      const field = [...scope.querySelectorAll(selector)].find(input => usable(input) &&
        ['placeholder', 'aria-label', 'name', 'formcontrolname', 'id']
          .some(attr => key(input.getAttribute(attr)).includes(wanted)));
      if (field) return field;
    }
    return null;
  }

  function searchInputs() {
    const panel = filterPanel() || document;
    const courseInput = inputForCaption(panel, 'COURSE CODE');
    const sectionInput = inputForCaption(panel, 'SECTION');
    return { courseInput, sectionInput: sectionInput === courseInput ? null : sectionInput };
  }

  async function ensureSearchPanelOpen() {
    if (filterPanel()) return;
    const candidates = controlsIn(document).filter(control =>
      /\b(FILTER|SEARCH)\b/.test(buttonText(control))
      && !/APPLY FILTER|SEARCH CLASS|CLEAR|RESET|FILTER RESULTS/.test(buttonText(control)));
    const openSearch = candidates.find(control => /FILTER\/SEARCH|OPEN FILTER/.test(buttonText(control)))
      || candidates.find(control => buttonText(control).startsWith('FILTER'))
      || candidates.find(control => buttonText(control).startsWith('SEARCH'))
      || candidates[0];
    if (!openSearch) throw new Error('Could not locate AMIS Open Filter/Search.');
    await activateDomControl(openSearch, () => Boolean(filterPanel()), {
      timeout: 10000, description: 'the AMIS course filter dialog',
    });
  }

  function setNativeValue(field, value) {
    const next = String(value ?? '');
    const setter = Object.getOwnPropertyDescriptor(globalThis.HTMLInputElement?.prototype || {}, 'value')?.set;
    try {
      if (setter) setter.call(field, next);
      else field.value = next;
    } catch { field.value = next; }
  }

  function setTextInput(input, value) {
    if (!input) return false;
    const next = String(value ?? '');
    const emit = type => {
      try {
        if (type === 'input' && globalThis.InputEvent) {
          input.dispatchEvent(new InputEvent(type, { bubbles: true, inputType: 'insertText', data: next }));
        } else {
          input.dispatchEvent(new Event(type, { bubbles: true }));
        }
      } catch { /* Older engines: the native setter above still updates the field. */ }
    };
    try { input.focus?.(); } catch { /* Detached input. */ }
    setNativeValue(input, '');
    emit('input');
    setNativeValue(input, next);
    if (String(input.value ?? '') !== next && typeof input.setRangeText === 'function') {
      try { input.setRangeText(next, 0, String(input.value ?? '').length, 'end'); } catch { /* Keep the setter value. */ }
    }
    if (String(input.value ?? '') !== next) setNativeValue(input, next);
    emit('input');
    emit('change');
    return normalizeText(input.value) === normalizeText(next);
  }

  function setSelectValue(select, value) {
    const wanted = normalizeText(value);
    const options = [...(select.options || [])];
    const option = options.find(item => normalizeText(item.textContent) === wanted
        || normalizeText(item.value) === wanted)
      || options.find(item => normalizeText(item.textContent).includes(wanted));
    if (!option) return false;
    select.value = option.value;
    try {
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    } catch { /* The value assignment still stands. */ }
    return true;
  }

  const setFieldValue = (field, value) => {
    if (!field) return false;
    return field.tagName === 'SELECT' ? setSelectValue(field, value) : setTextInput(field, value);
  };

  const fieldHolds = (field, value) => Boolean(field)
    && normalizeText(field.tagName === 'SELECT'
      ? (field.selectedOptions?.[0]?.textContent || field.value)
      : field.value) === normalizeText(value);

  // Let the page's reactive handlers settle in microtasks. Only wait for
  // another render if AMIS actually replaced an input or its options.
  async function fillSearchFields(course, courseInput, sectionInput) {
    const section = course.childSection || course.lectureSection;
    const fill = () => {
      if (!courseInput?.isConnected || sectionInput?.isConnected === false) {
        ({ courseInput, sectionInput } = searchInputs());
      }
      if (!courseInput) return false;
      if (!fieldHolds(courseInput, course.courseCode)) setFieldValue(courseInput, course.courseCode);
      if (sectionInput && section && !fieldHolds(sectionInput, section)) setFieldValue(sectionInput, section);
      return fieldHolds(courseInput, course.courseCode) && (!sectionInput || !section || fieldHolds(sectionInput, section));
    };
    fill();
    await Promise.resolve();
    if (fill()) return true;
    return waitUntil(() => {
      const fields = searchInputs();
      if (!fields.courseInput) return false;
      if (fields.sectionInput?.tagName === 'SELECT' && section &&
          ![...fields.sectionInput.options].some(o => normalizeText(o.textContent) === section)) return false;
      return fields;
    }, { timeout: 1200, interval: 100 }).then(fill, () => false);
  }

  // Exact "Add" wins; a longer "Add ..." label is only a fallback.
  // Add labels are matched by leading word so "Add to Enlistment" and
  // "<svg> Add" still count, while Apply Filter / Remove / Search never do.
  const ADD_LABEL_BLOCK = /\b(FILTER|SEARCH|REMOVE|CANCEL|CLEAR|RESET|APPLY|ADD ALL)\b/;

  function addLabelScore(control) {
    const text = buttonText(control).replace(/^[^A-Z0-9]+/, '');
    if (!text) return 0;
    if (text === 'ADD') return 3;
    if (/^ADD\b/.test(text) && !ADD_LABEL_BLOCK.test(text)) return 2;
    return 0;
  }

  const isAddLabel = control => addLabelScore(control) > 0;

  // A green Add inside a row that also carries Remove/Enlist/Cancel belongs to
  // the Active Enlistment table, not to the search results.
  function isEnlistmentAction(control) {
    let row = control.closest?.('tr,[role="row"],li');
    if (!row) {
      let node = control.parentElement;
      for (let depth = 0; node && node !== document.body && depth < 5; depth++, node = node.parentElement) {
        if (looksLikeCourseEntry(node)) { row = node; break; }
      }
    }
    if (!row) return false;
    return [...(row.querySelectorAll?.(CONTROL_SELECTOR) || [])]
      .some(item => controlHasLabel(item, 'REMOVE') || controlHasLabel(item, 'ENLIST') || controlHasLabel(item, 'CANCEL'));
  }

  const ADD_SELECTOR = [
    'a[href="#active-enlistment"]',
    'a[href*="active-enlistment"]',
    'a.bg-green-500',
    'button.bg-green-500',
    '[role="button"].bg-green-500',
    '[class*="bg-green-"]',
  ].join(',');

  // Pass 1: controls that match the inspected AMIS markup.
  function observedAddControls() {
    return [...(document.querySelectorAll?.(ADD_SELECTOR) || [])]
      .filter(control => control.tagName !== 'HTML' && visible(control)
        && isAddLabel(control) && !isEnlistmentAction(control));
  }

  // Pass 2: any interactive element labelled Add.
  function labelledAddControls() {
    return controlsIn(document)
      .filter(control => isAddLabel(control) && !isEnlistmentAction(control));
  }

  // Pass 3: plain div/span buttons found by their exact text through the
  // browser's own XPath engine (cheap even on a large page).
  function textAddControls() {
    if (typeof document.evaluate !== 'function' || !globalThis.XPathResult) return [];
    const fold = 'translate(normalize-space(.),"abcdefghijklmnopqrstuvwxyz","ABCDEFGHIJKLMNOPQRSTUVWXYZ")';
    const expressions = [
      `//*[self::button or self::a or @role="button" or @onclick or @tabindex][contains(${fold},"ADD")]`,
      `//*[contains(@class,"green")][contains(${fold},"ADD")]`,
    ];
    const found = [];
    for (const expression of expressions) {
      let snapshot;
      try {
        snapshot = document.evaluate(expression, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      } catch { continue; }
      for (let index = 0; index < snapshot.snapshotLength; index++) found.push(snapshot.snapshotItem(index));
    }
    return [...new Set(found)].filter(control => control && visible(control)
      && isAddLabel(control) && !isEnlistmentAction(control));
  }

  // Climb from the Add control to the row that carries the course text.
  function rowCandidateFor(control) {
    const structural = control.closest?.('tr,[role="row"],li');
    if (structural) return structural;
    let best = null;
    let node = control.parentElement;
    for (let depth = 0; node && node !== document.body && depth < 10; depth++, node = node.parentElement) {
      if (/\b(APPLY FILTER|ACTIVE ENLISTMENT)\b/.test(buttonText(node))) break;
      best = node;
      if (looksLikeCourseEntry(node)) return node;
    }
    return best;
  }

  function matchesSearchRow(row, course) {
    if (!row) return false;
    const text = enrollmentRowText(row);
    if (!containsWholeValue(text, course.courseCode)) return false;
    // AMIS includes weekday badges, rooms and faculty initials in the same
    // cell. Only the labels preceding the time ranges identify sections.
    const labels = [...text.matchAll(/(?:^|\s)([A-Z0-9][A-Z0-9.-]*)\s*[-–—]\s*\(\s*(?:\d{1,2}:\d{2}|TBA)/g)]
      .map(match => match[1]);
    const sections = plannedSections(course);
    if (labels.length) {
      return sections.length === labels.length
        && sections.every((section, i) => containsWholeSection(labels[i], section));
    }
    // Compact results may show "B / B-1R" or only "B-1R". A different
    // lecture followed by the requested recitation is not the requested pair.
    const compact = text.replaceAll(course.courseCode, '')
      .split(/\b(?:FACULTY|LOCATION|CO-REQ|ADD)\b/)[0]
      .replace(/\b\d+(?:\.\d+)?\s*UNITS?\b/g, '')
      .trim();
    if (!compact || !sections.length) return false;
    if (course.childSection && /^[A-Z0-9.-]+$/.test(compact)) {
      return containsWholeSection(compact, course.childSection);
    }
    return sections.every(section => containsWholeSection(compact, section));
  }

  function bestAddFor(controls, course) {
    let best = null;
    for (const add of controls) {
      if (!visible(add) || isDisabledControl(add) || !isAddLabel(add)) continue;
      const row = rowCandidateFor(add);
      if (!matchesSearchRow(row, course)) continue;
      if (!best || addLabelScore(add) > addLabelScore(best.add)) best = { add, row };
    }
    return best;
  }

  // Never cache misses or detached buttons across a results-table render.
  function addResultFor(course) {
    for (const discover of [observedAddControls, labelledAddControls, textAddControls]) {
      const result = bestAddFor(discover(), course);
      if (result && !isDisabledControl(result.add)) return result;
    }
    return null;
  }

  // Send only one Add. A delayed response is not evidence of rejection.
  function fireAddRequest(control, course) {
    if (!isAddLabel(control)) {
      throw new Error('Refusing to activate a control that is not labeled Add.');
    }
    if (isDisabledControl(control) || control.isConnected === false) return false;
    try { control.focus?.({ preventScroll: true }); } catch { /* Detached control. */ }
    requireSafeEnrollment();
    try { control.click(); } catch { return false; }
    try { console.info(`[GradeSim] Add for ${course.courseCode} ${course.sections.join(' / ')} fired.`); } catch { /* Logging is optional. */ }
    return true;
  }

  // Walking every leaf node is expensive, so throttle it: the search wait only
  // needs to know about "no data" long after the rows failed to appear.
  let noResultsCache = { at: 0, value: false };
  function noSearchResults() {
    const now = Date.now();
    if (now - noResultsCache.at < 250) return noResultsCache.value;
    const value = [...(document.querySelectorAll?.('td,div,p,span') || [])]
      .some(el => visible(el) && (el.children?.length || 0) === 0
        && /\bNO (DATA AVAILABLE|RESULTS|MATCHING RECORDS|CLASSES? FOUND|RECORDS FOUND)\b/.test(buttonText(el)));
    noResultsCache = { at: now, value };
    return value;
  }

  function applyFilterControl() {
    const scopes = [filterPanel(), document].filter(Boolean);
    for (const scope of scopes) {
      const observed = [...(scope.querySelectorAll?.(
        'button.bg-blue-600,button[type="submit"],button,input[type="submit"],[role="button"]',
      ) || [])].find(control => visible(control) && /^APPLY FILTER\b/.test(buttonText(control)));
      if (observed) return observed;
      const labelled = controlsIn(scope).find(control => /^APPLY FILTER\b/.test(buttonText(control)));
      if (labelled) return labelled;
    }
    return null;
  }

  function nextResultsPage(table) {
    const pagers = [...document.querySelectorAll('nav[aria-label*="pagination" i], [role="navigation"][aria-label*="pagination" i], .pagination')]
      .filter(el => visible(el) && (!table || (table.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)));
    const pager = pagers[0];
    if (!pager) return null;
    const links = controlsIn(pager);
    const label = el => normalizeText(el.getAttribute('aria-label') || el.title || el.textContent);
    const enabled = el => !isDisabledControl(el) && !el.closest('.disabled,[aria-disabled="true"],[disabled]');
    const current = links.find(el => el.matches('[aria-current="page"],[aria-current="true"],.active,.active > *')
      || /\bCURRENT PAGE\b/.test(label(el)));
    const number = el => Number(label(el).match(/\d+$/)?.[0]);
    if (current) {
      const following = links.find(el => number(el) === number(current) + 1 && enabled(el));
      if (following) return following;
    }
    return links.find(el => /^(NEXT( PAGE)?|›|»|>)$/.test(label(el)) && enabled(el)) || null;
  }

  // The enrollment page defaults to five results. Use the largest normal
  // page size offered by the AMIS selector before the first search.
  function expandResultsPage() {
    const select = document.querySelector('select#num-of-items');
    if (!visible(select) || isDisabledControl(select)) return;
    const options = [...select.options].filter(option => !option.disabled
      && Number(option.value) > Number(select.value) && Number(option.value) <= 100);
    const largest = options.sort((a, b) => Number(b.value) - Number(a.value))[0];
    if (largest) setSelectValue(select, largest.value);
  }

  // Search is a shared table. Wait for the actual rows to change before
  // advancing again, even if the pager highlights the next number early.
  function resultsForCourse(course) {
    const rows = [...document.querySelectorAll('tr,[role="row"]')].filter(row =>
      visible(row) && containsWholeValue(enrollmentRowText(row), course.courseCode)
      && !row.closest('#active-enlistment,#active-enlistments'));
    if (!rows.length) return null;
    return { table: rows[0].closest('table,[role="table"]'), key: rows.map(enrollmentRowText).join('\n') };
  }

  async function runFilterSearch(apply, course) {
    requireSafeEnrollment();
    apply.click();
    const visited = new Set();
    const emptyAfter = Date.now() + 500;
    while (visited.size < 50) {
      const page = await waitUntil(() => {
        const match = addResultFor(course);
        if (match) return { match };
        const current = resultsForCourse(course);
        if (current && !visited.has(current.key)) return current;
        return !visited.size && Date.now() >= emptyAfter && noSearchResults() && { empty: true };
      }, { timeout: SEARCH_RETRY_WINDOW, interval: 100 }).catch(() => null);
      if (!page || page.empty) return null;
      if (page.match) return page.match;
      visited.add(page.key);
      const next = nextResultsPage(page.table);
      if (!next) {
        // Some renders append the exact row just after the first partial
        // results, or briefly disable Add while a previous request finishes.
        return waitUntil(() => addResultFor(course), {
          timeout: 250, interval: 50,
        }).catch(() => null);
      }
      requireSafeEnrollment();
      next.click();
    }
    return null;
  }

  async function filterCourseRows(course) {
    // AMIS can filter only the main lecture for some linked sections.
    // Reopen the form on fallback: submitting the first search closes it.
    const specific = course.childSection || course.lectureSection;
    const filters = [...new Set([specific, course.lectureSection, ''].filter(v => v != null))];
    for (const section of filters) {
      await ensureSearchPanelOpen();
      const { courseInput, sectionInput } = searchInputs();
      if (!courseInput) throw new Error('Could not locate AMIS Course Code search.');
      if (!sectionInput && section !== filters[0]) break;
      const query = { courseCode: course.courseCode, lectureSection: section };
      if (!section && sectionInput) {
        setFieldValue(sectionInput, sectionInput.tagName === 'SELECT' ? '--' : '');
      }
      if (!(await fillSearchFields(query, courseInput, sectionInput))) {
        if (section) continue;
        throw new Error('AMIS did not retain the course code. Check the search fields.');
      }
      const apply = await waitUntil(() => {
        const button = applyFilterControl();
        return button && !isDisabledControl(button) && button;
      }, { timeout: 2500, interval: 100, description: 'AMIS to enable Apply Filter' });
      let found = await runFilterSearch(apply, course);
      if (!found && apply.isConnected && visible(apply) && !resultsForCourse(course) && !noSearchResults()) {
        pressKey(apply, 'Enter');
        found = await waitUntil(() => addResultFor(course), { timeout: SEARCH_RETRY_WINDOW }).catch(() => null);
      }
      if (found) return found;
      if (!sectionInput) break;
    }
    return null;
  }

  function containsWholeValue(text, value) {
    const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(^|[^A-Z0-9.-])${escaped}(?=$|[^A-Z0-9.-])`, 'i').test(text);
  }

  function containsWholeSection(text, value) {
    const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    if (new RegExp(`(^|[^A-Z0-9-])${escaped}(?=$|[\\s,;()/:])`, 'i').test(text)) return true;
    // T1L and T-1L are equivalent, but A-1L is not A, 1L or A-11L.
    const squash = token => token.replace(/-/g, '').toUpperCase();
    const target = squash(String(value));
    return target.length >= 2 && (text.match(/[A-Z0-9.-]+/gi) || []).some(token => squash(token) === target);
  }

  function enrollmentRowText(row) {
    // textContent joins adjacent table cells without spaces and includes
    // every option. Only the selected section is evidence of a bookmark.
    function read(node) {
      if (node?.nodeType === 8 || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(node?.tagName)
          || node?.hidden || node?.style?.display === 'none'
          || node?.getAttribute?.('aria-hidden') === 'true') return '';
      if (node?.tagName === 'SELECT') {
        const option = node.selectedOptions?.[0] || node.options?.[node.selectedIndex];
        return option?.textContent || node.value || '';
      }
      if (!node?.childNodes?.length) return node?.textContent || '';
      return Array.from(node.childNodes, read).join(' ');
    }
    return normalizeText(read(row));
  }

  // Search uses one shared form. Start the next search immediately after
  // clicking Add, then verify the outstanding bookmarks together. Persist a
  // pre-click checkpoint so a page reload never replays an in-flight request.
  async function addPlannedCourses(state) {
    const courses = normalizePlannedCourses(state.courses);
    const submitted = new Set(state.submittedCourses || (state.addingCourse ? [state.addingCourse] : []));
    const missing = new Set();
    const initial = bookmarkSnapshot();
    const queue = courses.filter(course => !enlistmentHasBookmarkedCourse(course, initial)).reverse();
    requireSafeEnrollment();
    if (queue.length) expandResultsPage();
    const confirmations = new WeakSet();
    for (const [index, course] of queue.entries()) {
      assertNoHeldCourses();
      assertEnrollmentTerm(state.term);
      if (submitted.has(course.courseCode) || enlistmentRowsFor(course).length) continue;
      acceptAmisConfirmation('add', confirmations);
      const remaining = queue.slice(index);
      showApplyOverlay(true, progressMessage({ ...state, addingCourse: course.courseCode, pendingCourses: remaining }));
      const result = addResultFor(course) || await filterCourseRows(course);
      if (!result) {
        // A missing or disabled section must not block unrelated courses.
        missing.add(course.courseCode);
        continue;
      }
      if (enlistmentRowsFor(course).length) continue;
      submitted.add(course.courseCode);
      state.addingCourse = course.courseCode;
      state.submittedCourses = [...submitted];
      state.pendingCourses = remaining;
      await setApplyState({ ...state, status: 'adding', updatedAt: Date.now() });
      // The page may have replaced the results during the storage write.
      assertNoHeldCourses();
      assertEnrollmentTerm(state.term);
      if (enlistmentRowsFor(course).length) continue;
      const candidate = bestAddFor([result.add], course) || addResultFor(course);
      if (!candidate || !fireAddRequest(candidate.add, course)) {
        missing.add(course.courseCode);
        continue;
      }
      acceptAmisConfirmation('add', confirmations);
    }
    state.addingCourse = null;
    showApplyOverlay(true, 'Checking your sections…');
    const outstanding = queue.filter(course => !missing.has(course.courseCode));
    await waitForAction(() => {
      const snapshot = bookmarkSnapshot();
      return outstanding.every(course => enlistmentHasBookmarkedCourse(course, snapshot));
    }, 'add', BOOKMARK_WINDOW, confirmations);
    assertNoHeldCourses();
    const finalRows = bookmarkSnapshot();
    state.pendingCourses = courses.filter(course => !enlistmentHasBookmarkedCourse(course, finalRows));
    state.completedAdditions = queue.filter(course => !state.pendingCourses.includes(course)).length;
    state.addIndex = state.completedAdditions;
    if (state.pendingCourses.length) {
      state.failedItems = state.pendingCourses.map(course => ({
        courseCode: course.courseCode, section: plannedSections(course).join(' / '),
        reason: missing.has(course.courseCode) ? 'Section unavailable' : 'Bookmark not confirmed',
      }));
      const names = state.failedItems.map(item => item.courseCode + ' ' + item.section);
      const count = courses.length - names.length;
      state.code = count ? 'AMIS_PARTIAL' : 'AMIS_SECTIONS_MISSING';
      throw new Error(`AMIS shows ${count} of ${courses.length} planned courses. Still missing ${names.join(', ')}. Check the sections and retry. Matching bookmarks will be kept.`);
    }
  }

  async function completeApplySchedule(state) {
    requireSafeEnrollment();
    assertEnrollmentTerm(state.term);
    if (state.pendingCourses?.length) throw new Error('AMIS still has courses waiting to be added.');
    const courses = normalizePlannedCourses(state.courses);
    assertNoHeldCourses();
    const snapshot = bookmarkSnapshot();
    const missing = courses.filter(course => !enlistmentHasBookmarkedCourse(course, snapshot));
    if (missing.length) {
      throw new Error(`Could not verify these courses as Bookmarked in Active Enlistment: ${missing.map(course => `${course.courseCode} ${course.sections.join(' / ')}`).join(', ')}.`);
    }
    if (!enlistmentContainsOnlyCourses(courses, snapshot)) {
      throw new Error('Active Enlistment contains a course that is not part of the plan.');
    }
    try { console.info(`[GradeSim] Schedule applied in ${Date.now() - (Number(state.startedAt) || Date.now())} ms.`); } catch { /* Logging is optional. */ }
    applyRunning = false;
    stopApplyHeartbeat();
    await chrome.storage.local.set({ [APPLY_STORAGE_KEY]: {
      requestId: state.requestId, active: false, status: 'success', message: DONE_MESSAGE, updatedAt: Date.now(),
    } });
    applyState = null;
    showApplyOverlay(false);
    showApplyNotice(DONE_MESSAGE);
    await chrome.storage.local.set({ [APPLY_NOTICE_KEY]: { message: DONE_MESSAGE, error: false, at: Date.now() } });
  }

  async function failApplySchedule(error, state) {
    applyRunning = false;
    stopApplyHeartbeat();
    const message = error instanceof Error ? error.message : 'Schedule application failed. Check AMIS and try again.';
    const recoverable = { ...state, code: error?.code || state.code, active: false, status: 'failed', message, updatedAt: Date.now() };
    applyState = recoverable;
    showApplyOverlay(false);
    await chrome.storage.local.set({
      [APPLY_STORAGE_KEY]: recoverable,
      [APPLY_NOTICE_KEY]: state.loggedOut ? null : { message, error: true, at: Date.now() },
    });
    if (!state.loggedOut) showApplyNotice(message, true);
  }

  async function signInOnRunner(state) {
    // This is the new tab reserved for this request. End the request before
    // opening sign-in so logging in cannot resume a bookmark replacement.
    await failApplySchedule(new Error('Sign in to AMIS, then return to the planner.'),
      { ...state, code: 'LOGIN_OPENED', loggedOut: true });
    if (onLoginPage()) showLoginNotice();
    else location.replace(AMIS_ORIGIN + '/');
  }

  async function finishRemovalPhase(state) {
    applyRunning = false;
    stopApplyHeartbeat();
    const finished = {
      ...state,
      active: false,
      removalsComplete: true,
      status: 'removal-complete-paused',
      message: REMOVAL_PAUSED_MESSAGE,
      updatedAt: Date.now(),
    };
    applyState = finished;
    await chrome.storage.local.set({
      [APPLY_STORAGE_KEY]: finished,
      [APPLY_NOTICE_KEY]: { message: REMOVAL_PAUSED_MESSAGE, error: false, at: Date.now() },
    });
    showApplyOverlay(false);
    showApplyNotice(REMOVAL_PAUSED_MESSAGE);
  }

  async function runApplySchedule(state) {
    if (safety) await safety.ready;
    if (applyRunning) return;
    if (safety?.locked) return failApplySchedule(Object.assign(new Error(safety.message), { code: "HELD_COURSES" }), state);
    applyRunning = true;
    let progress = state;
    applyState = state;
    try {
      startApplyHeartbeat(state);
      showApplyOverlay(true, WAIT_MESSAGE);
      if (!classCredentials()) {
        return await signInOnRunner(state);
      }
      const term = await activeTermId(true);
      requireSafeEnrollment();
      if (!term || term !== state.term) {
        throw new Error('The plan does not match the current AMIS enrollment term. Check the term before applying.');
      }
      await waitUntil(() => hasEnrollmentSection() &&
        enlistmentStateReady() &&
        document.querySelector?.('button'), {
        timeout: 90000, description: 'the AMIS enrollment controls',
      });
      const latest = (await chrome.storage.local.get(APPLY_STORAGE_KEY))[APPLY_STORAGE_KEY];
      if (!latest?.active || latest.requestId !== state.requestId || latest.runnerTabId !== state.runnerTabId) {
        applyRunning = false;
        stopApplyHeartbeat();
        showApplyOverlay(false);
        return;
      }
      progress = latest;
      assertEnrollmentTerm(latest.term);
      if (!latest.removalsComplete) {
        await setApplyState({ ...latest, status: 'removing', updatedAt: Date.now() });
        const kept = await removeExistingCourses(latest);
        if (!removalComplete(kept)) {
          throw new Error('AMIS still has unexpected bookmarks. Check Active Enlistment before retrying.');
        }
        latest.removalsComplete = true;
        latest.pendingCourses = normalizePlannedCourses(latest.courses)
          .filter(course => !kept.some(item => item.courseCode === course.courseCode));
        latest.addIndex = 0;
        latest.status = 'adding';
        await setApplyState({
          ...latest,
          pendingCourses: latest.pendingCourses.map(course => ({ ...course, sections: [...course.sections] })),
          updatedAt: Date.now(),
        });
      } else {
        const courses = normalizePlannedCourses(latest.courses);
        if (Number(latest.addIndex) > 0 && enlistmentIsEmpty()) {
          latest.addIndex = 0;
          latest.pendingCourses = courses;
          await setApplyState({
            ...latest,
            addIndex: 0,
            pendingCourses: courses.map(course => ({ ...course, sections: [...course.sections] })),
            updatedAt: Date.now(),
          });
        }
        if (!enlistmentContainsOnlyCourses(courses)) {
          throw new Error('Active Enlistment does not match the saved planner queue; refusing to add over unexpected courses.');
        }
      }
      if (!ADD_PHASE_ENABLED) {
        await finishRemovalPhase(latest);
        return;
      }
      await addPlannedCourses(latest);
      await completeApplySchedule(latest);
    } catch (error) {
      if (interrupted) return;
      if (/log in to AMIS/i.test(error?.message)) await signInOnRunner(progress);
      else await failApplySchedule(error, progress);
    }
  }

  async function resumeApplySchedule() {
    const stored = await chrome.storage.local
      .get([APPLY_STORAGE_KEY, 'amisApplyHeartbeat'])
      .catch(() => ({}));
    const state = stored?.[APPLY_STORAGE_KEY];
    if (!state?.active && onLoginPage()) {
      const context = await chrome.runtime.sendMessage({ type: 'AMIS_LOGIN_CONTEXT' }).catch(() => null);
      if (context?.requested) showLoginNotice();
    }
    if (state?.active && state.runnerTabId != null) {
      const runner = await chrome.runtime.sendMessage({ type: 'AMIS_RUNNER_ID' }).catch(() => null);
      if (runner?.tabId !== state.runnerTabId) return;
    }
    const stamp = Math.max(
      Number(state?.heartbeatAt) || 0,
      Number(state?.updatedAt) || 0,
      Number(state?.startedAt) || 0,
      stored?.amisApplyHeartbeat?.requestId === state?.requestId ? Number(stored?.amisApplyHeartbeat?.at) || 0 : 0,
    );
    // An abandoned run must never resume days later and remove the schedule.
    if (state?.active && (!Number(state.startedAt) || Date.now() - state.startedAt >= APPLY_TOTAL_MS ||
        state.runnerTabId == null || !state.requestId || !stamp || Date.now() - stamp >= APPLY_STALE_MS)) {
      const stale = {
        ...state,
        active: false,
        status: 'failed',
        message: 'The previous apply did not finish. Check AMIS Active Enlistment before retrying.',
      };
      applyState = stale;
      showApplyOverlay(false);
      await chrome.storage.local.set({
        [APPLY_STORAGE_KEY]: stale,
        [APPLY_NOTICE_KEY]: { message: stale.message, error: true, at: Date.now() },
      }).catch(() => {});
      showApplyNotice(stale.message, true);
      return;
    }
    if (state?.active && !/^\/student\/enrollment\/?$/.test(location.pathname)) {
      // A redirect to sign-in is authoritative even if AMIS hasn't yet
      // removed the expired token from local storage.
      if (onLoginPage() || !classCredentials()) await signInOnRunner(state);
      else await failApplySchedule(new Error('Open AMIS enrollment and log in before retrying.'), state);
    } else if (state?.active && location.origin === AMIS_ORIGIN) {
      showApplyOverlay(true, WAIT_MESSAGE);
      void runApplySchedule(state);
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type === 'AMIS_SHOW_LOGIN_NOTICE') showLoginNotice();
    if (message?.type === 'AMIS_HIDE_LOGIN_NOTICE') hideLoginNotice();
    if (message?.type === 'AMIS_LOGIN_STATUS') {
      if (!classCredentials()) {
        reply({ loggedIn: false });
        return false;
      }
      get('/scheduled-features/student_enlistment?role=student')
        .then(() => {
          hideLoginNotice();
          reply({ loggedIn: true });
        }, error => reply(/log in/i.test(error.message) ? { loggedIn: false } : {}));
      return true;
    }
    if (message?.type === 'AMIS_CLASS_CREDENTIALS') {
      const credentials = classCredentials();
      reply(credentials ? { ok: true, ...credentials, term: message.term } : { ok: false, error: 'Log in to AMIS, then try again.' });
      return false;
    }
    if (message?.type === 'FETCH_INSTRUCTORS') {
      // Legacy path for an already-open tab with an older background worker.
      refreshLocally(message.term).then(reply);
      return true;
    }
    if (message?.type === 'RESUME_AMIS_APPLY') {
      resumeApplySchedule().then(() => reply({ ok: true }));
      return true;
    }
    return false;
  });

  // Chrome can leave the old content script alive in an AMIS tab after
  // an extension update. Retire its watcher before accessing stale APIs.
  const sessionWatcher = setInterval(() => {
    if (!chrome.runtime?.id) {
      clearInterval(sessionWatcher);
      return;
    }
    const token = localStorage.getItem('auth._token.local');
    if (token !== previousToken) {
      const switchedAccount = Boolean(token && token !== 'false'
        && previousToken && previousToken !== 'false');
      previousToken = token;
      live = null;
      if (token && token !== 'false') {
        if (switchedAccount) {
          // Never reuse the previous account's class cache or instructor names.
          chrome.storage.local.remove(['amisInstructors', 'amisClassMeta', 'amisClassRefresh']);
          try { chrome.runtime.sendMessage?.({ type: 'AMIS_CLASS_CREDENTIALS', token: '' })?.catch?.(() => {}); } catch { /* optional */ }
        }
        // A login is a new AMIS session: refresh only if this term has no cache.
        void autoRefreshClassesOnLoad();
      } else {
        chrome.storage.local.remove(['amisInstructors', 'amisClassMeta', 'amisClassRefresh']);
        try { chrome.runtime.sendMessage?.({ type: 'AMIS_CLASS_CREDENTIALS', token: '' })?.catch?.(() => {}); } catch { /* optional */ }
      }
    }
    if (loginNotice && !onLoginPage()) hideLoginNotice();
    launcher.hidden = Boolean(loginNotice) || !token || token === 'false';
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
  style.textContent = `
    :host { all:initial; font:14px/1.5 system-ui,sans-serif; color:#1d1816; }
    button,a { font:inherit; font-weight:600; }
    button { cursor:pointer; color:inherit; }
    button:focus-visible,a:focus-visible { outline:3px solid #bd8618; outline-offset:3px; }
    .launch { position:fixed; inset:auto 24px 24px auto; z-index:2147483646; border:0; border-radius:16px; min-height:44px; padding:10px 20px; background:#791a18; color:white; box-shadow:0 2px 6px #0d0a0914,0 12px 32px #0d0a0924; }
    .launch,.brand { display:flex; align-items:center; gap:10px; }
    .launch[hidden] { display:none; }
    .login-notice {
      position:fixed; z-index:2147483646; bottom:16px; right:16px;
      box-sizing:border-box; width:min(364px,calc(100vw - 32px));
      padding:14px 46px 14px 16px; border:1px solid #e4d6ce;
      border-left:4px solid #791a18; border-radius:10px; background:#fff;
      color:#302523; box-shadow:0 4px 18px #24100c22; text-align:left;
    }
    .login-notice strong { display:block; color:#791a18; margin-bottom:4px; }
    .login-notice button {
      position:absolute; right:3px; top:3px; border:0; background:transparent;
      width:40px; height:40px; font-size:22px;
    }
    .launch { min-width:154px; justify-content:center; }
    .launch::before,.brand::before {
      content:""; width:24px; height:36px;
      background:center/contain no-repeat url("data:image/svg+xml,%3Csvg%20width%3D%2224%22%20height%3D%2236%22%20viewBox%3D%220%200%2024%2036%22%20fill%3D%22none%22%20xmlns%3D%22http%3A//www.w3.org/2000/svg%22%3E%3Cg%20id%3D%22Logo%20GradeSim%22%3E%3Cpath%20id%3D%22gem%22%20d%3D%22M12%200.75L3%2014.25L12%2035.25L21%2014.25L12%200.75Z%22%20fill%3D%22%232A8F55%22/%3E%3Cpath%20id%3D%22facets%22%20d%3D%22M12%200.75V35.25M3%2014.25H21L12%2018.75L3%2014.25Z%22%20stroke-width%3D%220.75%22%20stroke-linejoin%3D%22round%22%20stroke%3D%22white%22/%3E%3C/g%3E%3C/svg%3E");
    }
    .launch::before { width:16px; height:24px; }
    .launch:disabled { opacity:.7; cursor:wait; }
    dialog { position:fixed; inset:0; width:calc(100vw - 64px); height:calc(100dvh - 64px); max-width:none; max-height:none; margin:auto; padding:0; border:0; border-radius:24px; background:#f3f1f1; color:#1d1816; box-shadow:0 12px 32px #0d0a0924; }
    dialog::backdrop { background:#0c0a0980; }
    .panel { display:flex; flex-direction:column; height:100%; }
    header { display:flex; align-items:center; gap:16px; padding:12px 16px; background:white; }
    .brand { gap:16px; font-size:16px; font-weight:600; }
    .tabs { display:flex; gap:4px; margin-right:auto; background:#e8e4e3; padding:4px; border-radius:16px; }
    .tab { border:0; border-radius:12px; padding:0 12px; min-width:127px; min-height:36px; background:transparent; color:#5b4f4b; }
    .tab[aria-selected="true"] { background:white; color:#1d1816; box-shadow:0 1px 2px #0d0a091a,0 2px 8px #0d0a0914; }
    header a { color:#821e1c; }
    header .close,header a {
      display:grid; place-items:center; width:44px; height:44px;
      padding:0; border:0; border-radius:12px; background:transparent;
    }
    header .close:hover,header a:hover { background:#e8e4e3; }
    header svg { fill:currentColor; }
    .frames { flex:1; display:flex; min-height:0; }
    iframe { width:100%; height:100%; flex:1; border:0; min-height:0; }
    .status { margin:0; padding:6px 16px; font-size:12px; color:#5b4f4b; border-bottom:1px solid #e8e4e3; }
    [hidden],.status:empty { display:none!important; }
    @media(prefers-color-scheme:dark) {
      dialog { color:#f3f1f1; background:#0c0a09; }
      header,.tab[aria-selected="true"] { background:#1d1816; color:#f3f1f1; }
      .tabs,header .close:hover,header a:hover { background:#2b2422; }
      .status,.tab { color:#cec6c3; }
      header a { color:#ffa4a0; }
      .launch { background:#bf3d37; }
    }
    @media(max-width:760px) {
      header { gap:8px; flex-wrap:wrap; padding:12px; }
      dialog { width:100vw; height:100dvh; border-radius:0; }
      .tabs { order:3; width:100%; margin:0; }
      .tab { flex:1; padding:4px; min-width:0; min-height:44px; }
      .brand { margin-right:auto; gap:8px; }
    }
  `;
  root.append(style);
  const launcher = element('button', 'Open planner');
  launcher.className = 'launch';
  launcher.hidden = !previousToken || previousToken === 'false';
  root.append(launcher);
  document.documentElement.append(host);

  let loginNotice = null;
  function onLoginPage() {
    return /^\/(?:(?:auth\/)?login\/?)?$/.test(globalThis.location?.pathname);
  }

  function hideLoginNotice() {
    if (!loginNotice) return;
    loginNotice.remove();
    loginNotice = null;
    launcher.hidden = !classCredentials();
  }

  function showLoginNotice() {
    if (loginNotice || !onLoginPage()) return;
    loginNotice = element('div');
    loginNotice.className = 'login-notice';
    const status = element('div');
    status.setAttribute('role', 'status');
    const dismiss = element('button', '×');
    dismiss.type = 'button';
    dismiss.setAttribute('aria-label', 'Dismiss Room TBA sign-in reminder');
    dismiss.addEventListener('click', hideLoginNotice);
    loginNotice.append(status, dismiss);
    launcher.hidden = true;
    root.append(loginNotice);
    status.append(element('strong', 'Sign in to AMIS first'),
      'Use your UPmail account. Then return to Room TBA and choose Apply to AMIS again.');
  }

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
      const detected = schedule.activeTerm?.term_id || schedule.nextSchedule?.term_id;
      if (validTerm(detected)) currentTerm = Number(detected);
    } catch { /* The planner can still open with its saved term. */ }

    let activeTab = stored[LAST_TAB_KEY] === 'room-tba' ? 'room-tba' : 'gradesim';
    let gradesimFrame = null;
    let roomTbaFrame = null;
    let gradesimReady = false;
    let roomTbaReady = false;
    let livePosted = 0;
    let pendingGradeSimTake = null;
    let pendingRoomTbaImport = null;
    const sendLive = async () => {
      if (!roomTbaReady || !roomTbaFrame?.contentWindow) return;
      let payload = live && String(live.term) === String(currentTerm) ? live : null;
      if (!payload) {
        try {
          const stored = await chrome.storage.local.get('amisInstructors');
          const cache = stored?.amisInstructors;
          if (cache?.classes?.length && String(cache.term) === String(currentTerm)) {
            payload = { term: Number(cache.term), classes: cache.classes, fetchedAt: cache.fetchedAt };
          }
        } catch { return; }
      }
      if (!payload) return;
      // Switching tabs and the frame-ready event must not clone the class list
      // twice; one post per fetch is enough.
      if (payload.fetchedAt && livePosted === payload.fetchedAt) return;
      if (payload.fetchedAt) livePosted = payload.fetchedAt;
      roomTbaFrame.contentWindow.postMessage({ type: 'ROOM_TBA_LIVE_CLASSES', term: payload.term, classes: data.roomTbaClasses(payload.classes) }, ROOM_TBA_ORIGIN);
    };
    liveSender = () => { if (activeTab === 'room-tba') void sendLive(); };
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
    const brand = element('strong', 'Elbi GradeSim');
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

    // Inline paths keep the controls available inside the closed shadow root
    // without exposing extension files to the host page.
    function iconControl(tag, label, pathData) {
      const control = element(tag);
      control.title = label;
      control.setAttribute('aria-label', label);
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', '24');
      svg.setAttribute('height', '24');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS(svg.namespaceURI, 'path');
      path.setAttribute('d', pathData);
      svg.append(path);
      control.append(svg);
      return control;
    }

    const fallback = iconControl('a', 'Open in a new tab', 'M9.25 4.95C9.692 4.95 10.05 5.31 10.05 5.75C10.05 6.19 9.692 6.55 9.25 6.55H6.875C6.338 6.55 5.981 6.55 5.705 6.57C5.439 6.59 5.315 6.63 5.237 6.67C4.986 6.78 4.784 6.99 4.665 7.24C4.628 7.32 4.592 7.44 4.571 7.71C4.55 7.98 4.55 8.34 4.55 8.88V17.05C4.55 17.62 4.55 18.01 4.574 18.3C4.597 18.58 4.639 18.71 4.681 18.79C4.796 19.02 4.979 19.2 5.205 19.32C5.287 19.36 5.417 19.4 5.701 19.43C5.995 19.45 6.377 19.45 6.95 19.45H15.05C15.623 19.45 16.006 19.45 16.299 19.43C16.583 19.4 16.713 19.36 16.795 19.32C17.021 19.2 17.204 19.02 17.319 18.79C17.361 18.71 17.403 18.58 17.426 18.3C17.45 18.01 17.45 17.62 17.45 17.05V14C17.45 13.56 17.808 13.2 18.25 13.2C18.692 13.2 19.05 13.56 19.05 14V17.05C19.05 17.6 19.051 18.06 19.021 18.43C18.989 18.81 18.921 19.18 18.745 19.52C18.477 20.05 18.048 20.48 17.522 20.75C17.176 20.92 16.812 20.99 16.429 21.02C16.055 21.05 15.597 21.05 15.05 21.05H6.95C6.403 21.05 5.945 21.05 5.571 21.02C5.188 20.99 4.824 20.92 4.479 20.75C3.952 20.48 3.523 20.05 3.255 19.52C3.079 19.18 3.011 18.81 2.98 18.43C2.949 18.06 2.95 17.6 2.95 17.05V8.88C2.95 8.36 2.95 7.93 2.977 7.58C3.004 7.22 3.064 6.88 3.219 6.55C3.496 5.97 3.967 5.5 4.553 5.22C4.881 5.06 5.223 5 5.582 4.98C5.933 4.95 6.363 4.95 6.875 4.95H9.25Z M20.25 2.95C20.692 2.95 21.05 3.31 21.05 3.75V10.25C21.05 10.69 20.692 11.05 20.25 11.05C19.808 11.05 19.45 10.69 19.45 10.25V5.68L11.565 13.57C11.253 13.88 10.747 13.88 10.434 13.57C10.122 13.25 10.122 12.75 10.434 12.43L18.319 4.55H13.75C13.308 4.55 12.95 4.19 12.95 3.75C12.95 3.31 13.308 2.95 13.75 2.95H20.25Z');
    fallback.target = '_blank';
    fallback.rel = 'noopener noreferrer';
    const close = iconControl('button', 'Close', 'M17.185 5.68C17.497 5.37 18.003 5.37 18.315 5.68C18.628 6 18.628 6.4999 18.315 6.8199L13.131 12L18.315 17.18C18.628 17.5 18.628 17.9999 18.315 18.3199C18.003 18.6299 17.497 18.6299 17.185 18.3199L12 13.13L6.815 18.3199C6.503 18.6299 5.997 18.6299 5.685 18.3199C5.372 17.9999 5.372 17.5 5.685 17.18L10.869 12L5.685 6.8199C5.372 6.4999 5.372 6 5.685 5.68C5.997 5.37 6.503 5.37 6.815 5.68L12 10.87L17.185 5.68Z');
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

    let localFrameDelayed = false;
    function renderStatus() {
      status.textContent = statusFor(activeTab);
      if (activeTab !== 'room-tba' || roomTbaReady || !localFrameDelayed) return;
      // A browser can leave the iframe pending while it asks the user for
      // local network access. A top-level link needs no automatic retry.
      status.textContent = 'The local planner is still loading. Check for a local network prompt or ';
      const openPlanner = element('a', 'open Room TBA in a new tab');
      openPlanner.href = roomTbaNewTabUrl;
      openPlanner.target = '_blank';
      openPlanner.rel = 'noopener noreferrer';
      openPlanner.style.color = 'inherit';
      status.append(openPlanner, '.');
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
      if (['localhost', '127.0.0.1', '[::1]'].includes(new URL(ROOM_TBA_ORIGIN).hostname)) {
        setTimeout(() => {
          if (roomTbaReady) return;
          localFrameDelayed = true;
          if (activeTab === 'room-tba') renderStatus();
        }, 8000);
      }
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
      renderStatus();

      if (persist) void chrome.storage.local.set({ [LAST_TAB_KEY]: activeTab }).catch(() => {});
      // Opening the Class schedule tab uses the cache. A full AMIS refresh on
      // every tab switch was another multi-second wait for no new data.
      if (!isGradeSim && validTerm(currentTerm)) void sendLive();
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
          if (activeTab === 'gradesim') renderStatus();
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
          if (activeTab === 'room-tba') renderStatus();
          if (pendingRoomTbaImport && roomTbaFrame.contentWindow) {
            roomTbaFrame.contentWindow.postMessage({ type: 'ROOM_TBA_IMPORT_PLAN', ...pendingRoomTbaImport }, ROOM_TBA_ORIGIN);
            pendingRoomTbaImport = null;
          }
          return;
        }
        if (payload.type === 'ROOM_TBA_APPLY_AMIS') {
          const caller = event.source;
          globalThis.GradeSimPlannerBridge.forwardApply(payload, result => caller.postMessage(result, ROOM_TBA_ORIGIN));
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
    // Reopening reuses this dialog, its iframe and its message listener.
    dialog.addEventListener('close', () => launcher.focus());
    dialogControls = [tabGradeSim, tabRoomTba, fallback, close];
    if (isApplyingLock) showApplyOverlay(true, progressMessage(applyState));
    panel.append(header, status, frames);
    dialog.append(panel);
    root.append(dialog);
    setActiveTab(activeTab, { persist: false });
    dialog.showModal();
    launcher.disabled = false;
    if (validTerm(currentTerm)) void sendLive();
  });

  void resumeApplySchedule();
  void autoRefreshClassesOnLoad();
})();
