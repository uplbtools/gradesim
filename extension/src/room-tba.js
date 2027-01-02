(function () {
  'use strict';
  const data = globalThis.GradeSimAmis;
  const WAIT_MESSAGE = 'Please wait for the program to apply your schedule. Do not close or refresh.';
  const APPLY_TTL_MS = 2 * 60 * 1000;
  let cache = null;
  let applyState = null;
  let applyNotice = null;
  let heartbeat = null;
  const bridge = globalThis.GradeSimPlannerBridge;
  const hasNativeApply = () => Boolean(document.querySelector?.('[data-gradesim-apply-native="true"]'));
  const refreshSlotOnPage = () => document.querySelector?.('[data-amis-refresh]');

  let checkingOnFocus = false;
  let authCheckSequence = 0;
  let checkedPlanner = false;
  async function checkAuth(requestId, openLogin = false) {
    if (!requestId && checkingOnFocus) return;
    const sequence = ++authCheckSequence;
    if (!requestId) checkingOnFocus = true;
    let result;
    try {
      result = await chrome.runtime.sendMessage({ type: 'AMIS_AUTH_CHECK', openLogin });
    } catch {
      result = { code: 'BRIDGE_UNREACHABLE', error: 'Reload the planner to reconnect GradeSim.' };
    }
    if (!requestId) checkingOnFocus = false;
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
    const recheckVisible = () => {
      if (document.hidden) return;
      if (hasNativeApply()) void checkAuth();
    };
    window.addEventListener('focus', recheckVisible);
    document.addEventListener('visibilitychange', recheckVisible);
    document.documentElement.dataset.gradesimApplyVersion = '1';
  }
  const roots = new WeakMap();
  const connectViews = new Set();
  const disabledHostControls = new Map();
  let scheduled = false;
  let posted = 0;
  const usable = () => cache && Date.now() - cache.fetchedAt < data.maxAge;

  function isApplyActive(state, now = Date.now()) {
    if (!state?.active) return false;
    const beat = heartbeat?.requestId === state.requestId ? heartbeat?.at ?? heartbeat : 0;
    const stamp = Math.max(Number(state.startedAt) || 0, Number(state.updatedAt) || 0, Number(beat) || 0);
    return stamp > 0 && now - stamp < APPLY_TTL_MS;
  }

  // AMIS owns the apply state and clears a stale run itself. Room TBA only stops honouring it.
  function normalizeApplyState(state) {
    return state?.active && !isApplyActive(state) ? null : state || null;
  }

  const normalizeText = value => String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();

  function groupPlannedSections(rawSections) {
    const byCourse = new Map();
    for (const item of rawSections) {
      const courseCode = normalizeText(item.courseCode || item.course);
      const section = normalizeText(item.section);
      const type = normalizeText(item.type || 'LEC');
      if (!courseCode || !section) continue;
      let entry = byCourse.get(courseCode);
      if (!entry) {
        entry = { courseCode, lectureSection: null, childSection: null, sections: [] };
        byCourse.set(courseCode, entry);
      }
      if (!entry.sections.includes(section)) entry.sections.push(section);
      if (type === 'LEC' || !entry.lectureSection) {
        if (type === 'LEC') {
          if (entry.lectureSection && entry.lectureSection !== section && !entry.childSection) {
            entry.childSection = entry.lectureSection;
          }
          entry.lectureSection = section;
        } else if (!entry.lectureSection) {
          entry.lectureSection = section;
        } else if (!entry.childSection && section !== entry.lectureSection) {
          entry.childSection = section;
        }
      } else if (!entry.childSection && section !== entry.lectureSection) {
        entry.childSection = section;
      }
    }
    return [...byCourse.values()];
  }

  function extractPlannedCourses(termHint) {
    const rawSections = [];
    const seen = new Set();
    const pushSection = (courseCode, section, type) => {
      const c = normalizeText(courseCode);
      const s = normalizeText(section);
      const t = normalizeText(type || 'LEC');
      if (!c || !s) return;
      const k = `${c}|${s}|${t}`;
      if (seen.has(k)) return;
      seen.add(k);
      rawSections.push({ courseCode: c, section: s, type: t });
    };

    try {
      const storedRaw = globalThis.localStorage?.getItem?.('room-tba-planner');
      if (storedRaw) {
        const parsed = JSON.parse(storedRaw);
        if (parsed && Array.isArray(parsed.plans)) {
          const termKey = String(termHint || globalThis.localStorage?.getItem?.('active-term-id') || '');
          const activeId = termKey && parsed.activePlanIdByTerm?.[termKey];
          const plan = parsed.plans.find(p => p && p.id === activeId)
            || (termKey && parsed.plans.find(p => p && String(p.termId) === termKey))
            || parsed.plans[0];
          for (const sec of plan?.sections || []) {
            if (sec && !sec.stale) pushSection(sec.courseCode, sec.section, sec.type);
          }
        }
      }
    } catch { /* Fall back to DOM extraction when localStorage is unavailable. */ }

    for (const slot of document.querySelectorAll?.('[data-amis-instructor]') || []) {
      if (slot?.dataset) pushSection(slot.dataset.course, slot.dataset.section, slot.dataset.type);
    }

    for (const card of document.querySelectorAll?.('.planner-offering') || []) {
      const courseEl = card.querySelector?.('.planner-offering__course');
      const courseCode = courseEl?.textContent;
      const parts = card.querySelectorAll?.('.planner-offering__part') || [];
      for (const part of parts) {
        const typeText = part.querySelector?.('.planner-offering__part-type')?.textContent || 'LEC';
        const secText = part.querySelector?.('.planner-offering__part-section')?.textContent || '';
        pushSection(courseCode, secText, typeText);
      }
    }

    return groupPlannedSections(rawSections);
  }

  const safety = globalThis.chrome?.runtime?.id && globalThis.GradeSimAmis?.enrollmentLock?.(message => {
    // Older planner pages may render the native button after this script.
    const protect = () => {
      const button = document.querySelector?.('[data-gradesim-apply-native="true"]');
      if (!button) return;
      button.disabled = true;
      button.inert = true;
      button.title = message;
      button.setAttribute('aria-disabled', 'true');
    };
    protect();
    new MutationObserver(protect).observe(document.documentElement, { childList: true, subtree: true });
    syncLockState();
  });

  function syncLockState() {
    applyState = normalizeApplyState(applyState);
    const native = hasNativeApply() || Boolean(refreshSlotOnPage());
    const locked = !native && isApplyActive(applyState);
    if (locked) {
      for (const ctrl of document.querySelectorAll?.('button, input, select, textarea, a') || []) {
        if (!disabledHostControls.has(ctrl)) {
          disabledHostControls.set(ctrl, {
            disabled: Boolean(ctrl.disabled),
            ariaDisabled: ctrl.getAttribute?.('aria-disabled') ?? null,
            pointerEvents: ctrl.style?.pointerEvents || '',
          });
        }
        if ('disabled' in ctrl) ctrl.disabled = true;
        ctrl.setAttribute?.('aria-disabled', 'true');
        if (ctrl.style) ctrl.style.pointerEvents = 'none';
      }
    } else if (disabledHostControls.size) {
      for (const [ctrl, prev] of disabledHostControls.entries()) {
        if ('disabled' in ctrl) ctrl.disabled = prev.disabled;
        if (prev.ariaDisabled === null) ctrl.removeAttribute?.('aria-disabled');
        else ctrl.setAttribute?.('aria-disabled', prev.ariaDisabled);
        if (ctrl.style) ctrl.style.pointerEvents = prev.pointerEvents;
      }
      disabledHostControls.clear();
    }

    for (const view of connectViews) {
      view.button.disabled = locked || view.refreshing;
      view.applyButton.hidden = native;
      view.applyButton.disabled = Boolean(safety?.locked) || native || locked;
      view.cancelButton.disabled = locked;
      view.confirmButton.disabled = locked || Boolean(safety?.locked);
      if (safety?.locked) {
        view.applyButton.title = safety.message;
        if (view.confirmModal) {
          view.confirmModal.hidden = true;
          view.confirmModal.setAttribute('data-open', 'false');
        }
      }
      view.lockOverlay.hidden = !locked;
      view.lockOverlay.setAttribute('aria-hidden', locked ? 'false' : 'true');
      const noticeText = !native && !locked
        ? (safety?.locked ? safety.message : typeof applyNotice === 'string' ? applyNotice : applyNotice?.message || '')
        : '';
      if (view.applyNotice.textContent !== noticeText) view.applyNotice.textContent = noticeText;
      view.applyNotice.hidden = !noticeText;
    }
  }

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
    // The current planner has a refresh-only slot. Keep the older toolbar
    // available on legacy pages without attaching it to the new slot.
    const refreshSlot = refreshSlotOnPage();
    for (const slot of refreshSlot ? [refreshSlot] : document.querySelectorAll('[data-amis-connect]')) {
      if (roots.has(slot)) continue;
      const root = slot.attachShadow({ mode: 'closed' }); roots.set(slot, root);

      const style = document.createElement('style');
      style.textContent = `:host{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;width:100%;box-sizing:border-box}.bar-left,.bar-right{display:inline-flex;align-items:center;flex-wrap:wrap;gap:8px}.bar-right{margin-left:auto}.refresh-btn{font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:6px;padding:6px 10px;cursor:pointer}.refresh-btn:disabled{opacity:.55;cursor:not-allowed}.apply-btn{font:inherit;font-size:15px;font-weight:750;color:#fff;background:linear-gradient(135deg,#991b1b,#7b1113);border:1px solid #5c0c0e;border-radius:8px;padding:10px 20px;min-height:42px;cursor:pointer;box-shadow:0 3px 8px rgba(92,12,14,.32)}.apply-btn:hover:not(:disabled){background:#991b1b;box-shadow:0 4px 10px rgba(92,12,14,.38)}.apply-btn:active:not(:disabled){background:#5c0c0e}.apply-btn:disabled{opacity:.55;cursor:not-allowed;box-shadow:none}.refresh-btn:focus-visible,.apply-btn:focus-visible,.modal-btn:focus-visible{outline:3px solid #bd8618;outline-offset:2px}.apply-notice{font-size:12px;font-weight:600;color:#166534;background:#dcfce7;border:1px solid #86efac;border-radius:6px;padding:4px 10px}.modal-backdrop{position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px}.modal-card{max-width:440px;width:100%;background:#fff;color:#292524;border:1px solid #d6d3d1;border-radius:10px;padding:20px;box-shadow:0 12px 32px rgba(0,0,0,.3)}.modal-title{margin:0 0 8px;font-size:16px;font-weight:700;color:#7b1113}.modal-body{margin:0 0 16px;font-size:13px;line-height:1.5;color:#44403c}.modal-actions{display:flex;justify-content:flex-end;gap:8px}.modal-btn{font:inherit;font-weight:600;border-radius:6px;padding:7px 14px;cursor:pointer}.modal-btn--cancel{background:#fff;color:#292524;border:1px solid #d6d3d1}.modal-btn--confirm{background:#7b1113;color:#fff;border:1px solid #5c0c0e}.lock-overlay{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;background-color:rgba(123,17,19,.28);background-image:linear-gradient(to right,rgba(220,38,38,.5) 1px,transparent 1px),linear-gradient(to bottom,rgba(220,38,38,.5) 1px,transparent 1px);background-size:24px 24px;cursor:wait;user-select:none;pointer-events:all}.lock-message{max-width:520px;padding:20px 28px;border:2px solid #dc2626;border-radius:10px;background:#7b1113;color:#fff;font-size:16px;font-weight:700;line-height:1.5;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,.45)}[hidden]{display:none!important}`;

      const leftGroup = document.createElement('div');
      leftGroup.className = 'bar-left';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'refresh-btn';
      button.textContent = 'Refresh classes from AMIS';
      if (button.style) button.style.cssText = 'font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:6px;padding:6px 10px;cursor:pointer';
      const status = document.createElement('span');
      status.setAttribute('role', 'status');
      if (status.style) status.style.marginLeft = '8px';
      leftGroup.append(button, status);

      const rightGroup = document.createElement('div');
      rightGroup.className = 'bar-right';
      const applyNoticeEl = document.createElement('span');
      applyNoticeEl.className = 'apply-notice';
      applyNoticeEl.setAttribute('role', 'status');
      applyNoticeEl.setAttribute('data-amis-apply-notice', 'true');
      applyNoticeEl.hidden = true;

      const applyButton = document.createElement('button');
      applyButton.type = 'button';
      applyButton.className = 'apply-btn';
      applyButton.setAttribute('data-action', 'apply-to-amis');
      applyButton.textContent = 'Apply to AMIS';
      rightGroup.append(applyNoticeEl, applyButton);

      const confirmModal = document.createElement('div');
      confirmModal.className = 'modal-backdrop';
      confirmModal.hidden = true;
      confirmModal.setAttribute('role', 'alertdialog');
      confirmModal.setAttribute('aria-modal', 'true');
      confirmModal.setAttribute('data-amis-confirm-modal', 'true');

      const modalCard = document.createElement('div');
      modalCard.className = 'modal-card';
      const modalTitle = document.createElement('h2');
      modalTitle.className = 'modal-title';
      modalTitle.textContent = 'Apply Schedule to AMIS?';
      modalTitle.id = `gradesim-apply-title-${connectViews.size + 1}`;
      const modalBody = document.createElement('p');
      modalBody.className = 'modal-body';
      modalBody.textContent = 'Continuing will remove your current AMIS schedule/bookmarked courses and replace it with the applied planner schedule. Do you want to continue?';
      modalBody.id = `gradesim-apply-description-${connectViews.size + 1}`;
      confirmModal.setAttribute('aria-labelledby', modalTitle.id);
      confirmModal.setAttribute('aria-describedby', modalBody.id);

      const modalActions = document.createElement('div');
      modalActions.className = 'modal-actions';
      const cancelButton = document.createElement('button');
      cancelButton.type = 'button';
      cancelButton.className = 'modal-btn modal-btn--cancel';
      cancelButton.setAttribute('data-action', 'cancel-apply');
      cancelButton.textContent = 'Cancel';

      const confirmButton = document.createElement('button');
      confirmButton.type = 'button';
      confirmButton.className = 'modal-btn modal-btn--confirm';
      confirmButton.setAttribute('data-action', 'confirm-apply');
      confirmButton.textContent = 'Yes, Continue';
      modalActions.append(cancelButton, confirmButton);
      modalCard.append(modalTitle, modalBody, modalActions);
      confirmModal.append(modalCard);

      const lockOverlay = document.createElement('div');
      lockOverlay.className = 'lock-overlay';
      lockOverlay.hidden = true;
      lockOverlay.setAttribute('role', 'alert');
      lockOverlay.setAttribute('aria-live', 'assertive');
      lockOverlay.setAttribute('data-gradesim-lock-overlay', 'true');
      const lockMessage = document.createElement('div');
      lockMessage.className = 'lock-message';
      lockMessage.textContent = WAIT_MESSAGE;
      lockOverlay.append(lockMessage);

      if (refreshSlot) root.append(style, leftGroup);
      else root.append(style, leftGroup, rightGroup, confirmModal, lockOverlay);

      const view = {
        slot,
        root,
        button,
        status,
        applyButton,
        applyNotice: applyNoticeEl,
        confirmModal,
        cancelButton,
        confirmButton,
        lockOverlay,
        refreshing: false,
      };
      connectViews.add(view);

      button.addEventListener('click', async () => {
        if (isApplyActive(applyState)) return;
        view.refreshing = true;
        button.disabled = true; status.textContent = 'Refreshing…';
        try {
          const result = await chrome.runtime.sendMessage({ type: 'AMIS_INSTRUCTORS_REFRESH', term: slot.dataset.term });
          status.textContent = result?.ok ? 'Updated on this device.' : result?.error || 'Open AMIS and log in, then try again.';
        } catch { status.textContent = 'Reload this page after updating GradeSim.'; }
        finally {
          view.refreshing = false;
          button.disabled = isApplyActive(applyState);
        }
      });

      applyButton.addEventListener('click', () => {
        if (safety?.locked) return;
        if (isApplyActive(applyState)) return;
        confirmModal.hidden = false;
        confirmModal.setAttribute('data-open', 'true');
        cancelButton.focus();
      });

      const closeConfirmation = () => {
        confirmModal.hidden = true;
        confirmModal.setAttribute('data-open', 'false');
        applyButton.focus();
      };
      cancelButton.addEventListener('click', closeConfirmation);
      confirmModal.addEventListener('click', event => {
        if (event.target === confirmModal) closeConfirmation();
      });
      confirmModal.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeConfirmation();
        }
      });

      confirmButton.addEventListener('click', async () => {
        if (safety?.locked) return;
        if (isApplyActive(applyState)) return;
        confirmModal.hidden = true;
        confirmModal.setAttribute('data-open', 'false');
        const courses = extractPlannedCourses(slot.dataset?.term);
        if (!courses.length) {
          status.textContent = 'Add at least one scheduled course to your plan before applying it to AMIS.';
          return;
        }
        const term = Number(slot.dataset?.term) || Number(cache?.term) || null;
        const payload = {
          active: true,
          status: 'applying',
          term,
          courses,
          startedAt: Date.now(),
        };
        // The background is the sole owner of the handoff. A rejected
        // request must never overwrite an active run from another tab.
        confirmButton.disabled = true;
        try {
          const result = await chrome.runtime.sendMessage({ type: 'AMIS_APPLY_SCHEDULE', payload });
          if (!result?.ok) status.textContent = result?.error || 'Could not open AMIS enrollment.';
        } catch {
          status.textContent = 'Reload the planner and check GradeSim.';
        } finally {
          syncLockState();
        }
      });

      syncLockState();
    }
    const slot = refreshSlot || document.querySelector?.('[data-amis-connect]');
    if (usable() && Array.isArray(cache.classes) && slot && posted !== cache.fetchedAt) {
      posted = cache.fetchedAt;
      window.postMessage({ type: 'ROOM_TBA_LIVE_CLASSES', term: Number(cache.term), classes: data.roomTbaClasses(cache.classes) }, location.origin);
    }
    syncLockState();
    document.documentElement.dataset.gradesimConnected = 'true';
  }
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; render(); });
  };
  chrome.storage.local.get(['amisInstructors', 'amisApplySchedule', 'amisApplyNotice', 'amisApplyHeartbeat']).then(value => {
    heartbeat = value?.amisApplyHeartbeat;
    cache = value?.amisInstructors;
    applyState = normalizeApplyState(value?.amisApplySchedule);
    applyNotice = value?.amisApplyNotice || null;
    syncLockState();
    schedule();
  });
  chrome.storage.onChanged.addListener(changes => {
    if (changes.amisApplyHeartbeat) heartbeat = changes.amisApplyHeartbeat.newValue;
    if (changes.amisInstructors) cache = changes.amisInstructors.newValue;
    if (changes.amisApplySchedule) applyState = normalizeApplyState(changes.amisApplySchedule.newValue);
    if (changes.amisApplyNotice) applyNotice = changes.amisApplyNotice.newValue || null;
    if (changes.amisInstructors || changes.amisApplySchedule || changes.amisApplyNotice || changes.amisApplyHeartbeat) {
      syncLockState();
      schedule();
    }
  });
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-term', 'data-course', 'data-section', 'data-type'] });
  setInterval(schedule, 30000);
})();
