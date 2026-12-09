(function () {
  'use strict';
  const data = globalThis.GradeSimAmis;
  let cache = null;
  const roots = new WeakMap();
  let scheduled = false;
  let posted = 0;
  const usable = () => cache && Date.now() - cache.fetchedAt < data.maxAge;

  function render() {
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
    for (const slot of document.querySelectorAll('[data-amis-connect]')) {
      if (roots.has(slot)) continue;
      const root = slot.attachShadow({ mode: 'closed' }); roots.set(slot, root);
      const button = document.createElement('button');
      button.textContent = 'Refresh classes from AMIS';
      button.style.cssText = 'font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:6px;padding:6px 10px;cursor:pointer';
      const status = document.createElement('span'); status.setAttribute('role', 'status'); status.style.marginLeft = '8px';
      root.append(button, status);
      button.addEventListener('click', async () => {
        button.disabled = true; status.textContent = 'Refreshing…';
        try {
          const result = await chrome.runtime.sendMessage({ type: 'AMIS_INSTRUCTORS_REFRESH', term: slot.dataset.term });
          status.textContent = result?.ok ? 'Updated on this device.' : result?.error || 'Open AMIS and log in, then try again.';
        } catch { status.textContent = 'Reload this page after updating GradeSim.'; }
        finally { button.disabled = false; }
      });
    }
    if (usable() && cache.classes && posted !== cache.fetchedAt && document.querySelector('[data-amis-connect]')) {
      posted = cache.fetchedAt;
      window.postMessage({ type: 'ROOM_TBA_LIVE_CLASSES', term: Number(cache.term), classes: cache.classes }, location.origin);
    }
    document.documentElement.dataset.gradesimConnected = 'true';
  }
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; render(); });
  };
  chrome.storage.local.get('amisInstructors').then(value => { cache = value.amisInstructors; schedule(); });
  chrome.storage.onChanged.addListener(changes => {
    if (changes.amisInstructors) { cache = changes.amisInstructors.newValue; schedule(); }
  });
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-term', 'data-course', 'data-section', 'data-type'] });
  setInterval(schedule, 30000);
})();
