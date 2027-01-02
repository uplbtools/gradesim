(function () {
  'use strict';
  const data = globalThis.GradeSimAmis;
  let cache = null;
  const bridge = globalThis.GradeSimPlannerBridge;
  const hasNativeApply = () => Boolean(document.querySelector?.('[data-gradesim-apply-native="true"]'));

  let checkingOnFocus = false;
  let recheckOnReturn = false;
  let authCheckSequence = 0;
  let checkedPlanner = false;
  async function checkAuth(requestId, openLogin = false) {
    // Focus and the worker's sign-in return can arrive during the previous
    // session probe. Coalesce them without losing the post-login check.
    if (!requestId && checkingOnFocus) {
      recheckOnReturn = true;
      return;
    }
    const sequence = ++authCheckSequence;
    if (!requestId) checkingOnFocus = true;
    let result;
    try {
      result = await chrome.runtime.sendMessage({ type: 'AMIS_AUTH_CHECK', openLogin });
    } catch {
      result = { code: 'BRIDGE_UNREACHABLE', error: 'Reload the planner to reconnect GradeSim.' };
    }
    if (!requestId) {
      checkingOnFocus = false;
      if (recheckOnReturn) {
        recheckOnReturn = false;
        if (hasNativeApply()) return checkAuth();
      }
    }
    const status = result?.status || 'bridge_unavailable';
    if (sequence === authCheckSequence) document.documentElement.dataset.gradesimAuthStatus = status;
    if (requestId) window.postMessage({
      type: 'ROOM_TBA_AMIS_AUTH_RESULT', requestId, runId: requestId,
      ok: Boolean(result?.ok), loggedIn: Boolean(result?.loggedIn), status, error: result?.error, code: result?.code,
    }, location.origin);
  }

  if (bridge) {
    chrome.runtime.onMessage?.addListener(message => {
      if (message?.type === 'AMIS_SIGN_IN_RETURN' && hasNativeApply()) void checkAuth();
    });
    window.addEventListener('message', event => {
      if (event.source !== window || event.origin !== location.origin) return;
      const request = event.data;
      if (!bridge.validId(request?.requestId)) return;
      if (request.type === 'ROOM_TBA_AMIS_AUTH_CHECK') {
        const openLogin = request.openLogin === true && window.parent === window
          && hasNativeApply() && globalThis.navigator?.userActivation?.isActive === true;
        void checkAuth(request.requestId, openLogin);
      }
      if (request.type === 'ROOM_TBA_APPLY_AMIS' && window.parent === window && hasNativeApply()) {
        bridge.forwardApply(request, result => {
          if (result.loggedOut || result.code === 'LOGIN_OPENED') {
            ++authCheckSequence;
            document.documentElement.dataset.gradesimAuthStatus = 'not_logged_in';
          }
          window.postMessage(result, location.origin);
        });
      }
    });
    window.addEventListener('focus', () => {
      if (hasNativeApply()) void checkAuth();
    });
    document.addEventListener?.('visibilitychange', () => {
      if (document.visibilityState === 'visible' && window.parent === window && hasNativeApply()) void checkAuth();
    });
    document.documentElement.dataset.gradesimApplyVersion = '1';
  }
  const roots = new WeakMap();
  let scheduled = false;
  let posted = 0;
  const usable = () => cache && Date.now() - cache.fetchedAt < data.maxAge;

  if (globalThis.chrome?.runtime?.id) data?.enrollmentLock?.(message => {
    // Older planner pages may render the native button after this script.
    const protect = () => {
      const button = document.querySelector?.('[data-gradesim-apply-native="true"]');
      if (!button) return;
      button.disabled = true;
      button.title = message;
      button.setAttribute('aria-disabled', 'true');
    };
    protect();
    new MutationObserver(protect).observe(document.documentElement, { childList: true, subtree: true });
  });

  function render() {
    // A passive check on planner mount can show sign-in help without
    // opening a tab. The planner may mount after the content script loads.
    const nativePlanner = bridge && window.parent === window && hasNativeApply();
    if (nativePlanner && !checkedPlanner) void checkAuth();
    checkedPlanner = nativePlanner;
    for (const slot of document.querySelectorAll('[data-amis-instructor]')) {
      let view = roots.get(slot);
      if (!view) {
        const host = document.createElement('span');
        host.setAttribute('data-dd-privacy', 'hidden');
        const root = host.attachShadow({ mode: 'closed' });
        const text = document.createElement('span');
        root.append(text); slot.replaceChildren(host); view = text; roots.set(slot, view);
      }
      const names = usable() && cache.names[data.key(slot.dataset.term, slot.dataset.course, slot.dataset.section, slot.dataset.type)];
      const text = names?.length ? names.join(', ') : usable() ? 'No professor is available for this section.' : 'Refresh from AMIS to see the professor.';
      if (view.textContent !== text) view.textContent = text;
    }
    // The planner owns Apply, confirmation and progress in both windows.
    // Never mount a second workflow or block the page from shared run state.
    const slots = document.querySelectorAll('[data-amis-refresh], [data-amis-connect]');
    for (const slot of slots) {
      if (roots.has(slot)) continue;
      const root = slot.attachShadow({ mode: 'closed' });
      roots.set(slot, root);
      const style = document.createElement('style');
      style.textContent = ':host{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.refresh-btn:disabled{opacity:.55;cursor:wait}';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'refresh-btn';
      button.textContent = 'Refresh classes from AMIS';
      if (button.style) button.style.cssText = 'font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:6px;padding:6px 10px;cursor:pointer';
      const status = document.createElement('span');
      status.setAttribute('role', 'status');
      if (status.style) status.style.marginLeft = '8px';
      root.append(style, button, status);
      button.addEventListener('click', async () => {
        if (button.disabled) return;
        button.disabled = true; status.textContent = 'Refreshing…';
        try {
          const result = await chrome.runtime.sendMessage({ type: 'AMIS_INSTRUCTORS_REFRESH', term: slot.dataset.term });
          status.textContent = result?.ok ? 'Updated on this device.' : result?.error || 'Open AMIS and log in, then try again.';
        } catch { status.textContent = 'Reload this page after updating GradeSim.'; }
        finally {
          button.disabled = false;
        }
      });
    }
    if (usable() && Array.isArray(cache.classes) && slots.length && posted !== cache.fetchedAt) {
      posted = cache.fetchedAt;
      window.postMessage({ type: 'ROOM_TBA_LIVE_CLASSES', term: Number(cache.term), classes: data.roomTbaClasses(cache.classes) }, location.origin);
    }
    document.documentElement.dataset.gradesimConnected = 'true';
  }
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; render(); });
  };
  chrome.storage.local.get('amisInstructors').then(value => {
    cache = value?.amisInstructors;
    schedule();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.amisInstructors) return;
    cache = changes.amisInstructors.newValue;
    schedule();
  });
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-amis-refresh', 'data-amis-connect', 'data-term', 'data-course', 'data-section', 'data-type'] });
  setInterval(schedule, 30000);
})();
