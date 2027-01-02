// Shared by the standalone Room TBA content script and the AMIS iframe host.
// Only the initiating window gets the progress of its own request.
(() => {
  'use strict';
  const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
  let pending = null;

  // Never retry a mutating message on a lost reply. The worker can still be
  // running, and its storage events are authoritative for this request ID.
  async function deliveryFailed(run, error) {
    if (pending !== run || run.acknowledged) return;
    const reason = String(error?.message || '');
    if (/extension context invalidated|receiving end does not exist/i.test(reason)) {
      finish(run, { ok: false, code: 'BRIDGE_UNREACHABLE',
        error: 'The GradeSim connection expired. Reload the planner before applying again.' });
      return;
    }
    try {
      const { amisApplySchedule: state } = await chrome.storage.local.get('amisApplySchedule');
      if (pending !== run || run.acknowledged) return;
      if (state?.requestId === run.id) {
        reportState(run, state);
        return;
      }
    } catch { /* Unknown delivery. Do not assume AMIS was unchanged. */ }
    if (!run.acknowledged) finish(run, { ok: false, code: 'APPLY_DELIVERY_UNKNOWN',
      error: 'GradeSim lost contact with AMIS. Check Active Enlistment before applying again.' });
  }

  function forwardApply(request, reply) {
    const id = request.requestId ?? request.runId;
    if (!validId(id) || (request.runId != null && request.runId !== id)) return;
    const send = (type, fields) => reply({ type, requestId: id, runId: id, ...fields });
    // A web page message alone must not trigger changes on AMIS. The
    // planner posts synchronously from the user's confirmation click.
    if (globalThis.navigator?.userActivation?.isActive === false) {
      send('ROOM_TBA_APPLY_AMIS_RESULT', { ok: false, error: 'Confirm Apply in the planner to continue.' });
      return;
    }
    if (pending) {
      if (pending.id !== id) send('ROOM_TBA_APPLY_AMIS_RESULT', {
        ok: false, error: 'A schedule is already being applied. Check AMIS before retrying.',
      });
      return;
    }
    const run = { id, send, status: 'starting', acknowledged: false };
    pending = run;
    run.timer = setTimeout(() => {
      finish(run, { ok: false, code: 'APPLY_TIMEOUT', error: 'Apply took too long. Check AMIS before retrying.' });
    }, 300000);
    Promise.resolve().then(() => {
      if (!chrome.runtime?.id) throw new Error('Extension context invalidated');
      return chrome.runtime.sendMessage({
        type: 'AMIS_APPLY_SCHEDULE', requestId: id, payload: request.payload,
      });
    })
      .then(result => {
        if (!result) return deliveryFailed(run);
        if (!result.ok) finish(run, {
          ok: false, error: result?.error || 'Could not open AMIS enrollment.',
          code: result.code,
          loggedOut: result?.loggedOut === true,
        });
      }, error => deliveryFailed(run, error));
  }

  function finish(run, fields) {
    if (pending !== run) return;
    pending = null;
    clearTimeout(run.timer);
    run.send('ROOM_TBA_APPLY_AMIS_RESULT', { status: fields.ok ? 'success' : 'failed', ...fields });
  }

  function reportState(run, state) {
    run.acknowledged = true;
    if (!state.active) {
      finish(run, { ok: state.status === 'success', message: state.message, code: state.code,
        ...(state.code === 'AMIS_PARTIAL' ? { status: 'partial', failedItems: state.failedItems } : {}),
        error: state.status === 'success' ? undefined : state.message, loggedOut: Boolean(state.loggedOut) });
      return;
    }
    run.status = state.status;
    run.send('ROOM_TBA_APPLY_AMIS_STATUS', { active: true, status: run.status });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    const run = pending;
    if (!run || area !== 'local') return;
    const state = changes.amisApplySchedule?.newValue;
    if (state?.requestId === run.id) return reportState(run, state);
    // Clearing extension data, a replaced runner or a lost worker must
    // release the initiating planner. Never replay a mutating request.
    if (changes.amisApplySchedule?.oldValue?.requestId === run.id) {
      finish(run, { ok: false, code: 'APPLY_INTERRUPTED',
        error: 'GradeSim stopped receiving this request. Check Active Enlistment before retrying.' });
      return;
    }
    if (changes.amisApplyHeartbeat?.newValue?.requestId !== run.id) return;
    run.acknowledged = true;
    run.send('ROOM_TBA_APPLY_AMIS_STATUS', { active: true, status: run.status });
  });

  globalThis.GradeSimPlannerBridge = { forwardApply, validId };
})();
