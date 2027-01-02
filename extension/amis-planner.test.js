const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const source = name => fs.readFileSync(`${__dirname}/src/${name}.js`, 'utf8');

async function page(pages, tokenChange = false) {
  const store = {};
  let listener;
  let token = 'Bearer synthetic-token';
  const element = () => ({ append() {}, attachShadow: element, setAttribute() {}, addEventListener() {} });
  const context = {
    URL, URLSearchParams, AbortSignal, setTimeout, setInterval() {},
    localStorage: { getItem: key => key === 'auth._token.local' ? token : null },
    document: { createElement: element, documentElement: element() },
    chrome: {
      storage: { local: {
        get: async () => store,
        set: async value => Object.assign(store, value),
        remove: async key => { delete store[key]; },
      } },
      runtime: { onMessage: { addListener: fn => { listener = fn; } } },
    },
    fetch: async (url, options) => {
      assert.strictEqual(options.headers.Authorization, 'Bearer synthetic-token');
      const index = Number(new URL(url).searchParams.get('page')) - 1;
      if (!pages[index]) return { ok: false, status: 500 };
      if (tokenChange) token = 'Bearer other-account';
      return { ok: true, status: 200, json: async () => ({ classes: { data: pages[index], last_page: pages.length } }) };
    },
  };
  vm.createContext(context);
  vm.runInContext(source('amis-data'), context);
  vm.runInContext(source('amis-planner'), context);
  return { store, data: context.GradeSimAmis, refresh: term => new Promise(resolve => listener({ type: 'FETCH_INSTRUCTORS', term }, {}, resolve)) };
}

(async () => {
  const faculty = name => ({ faculty: { user: { formatted_name: name, id: 'private-user-id' } } });
  const parent = { section: 'A', type: 'LEC', faculties: [faculty('SYNTHETIC LECTURER')] };
  const row = { course_code: 'CMSC 12', section: 'A-1L', type: 'LAB', faculties: [faculty('SYNTHETIC TEACHER'), faculty('SYNTHETIC TEACHER')], parent };
  let p = await page([[row], [{ ...row, faculties: [faculty('SYNTHETIC SECOND TEACHER')] }]]);
  assert.strictEqual((await p.refresh(1262)).ok, true);
  const names = JSON.parse(JSON.stringify(p.store.amisInstructors.names));
  assert.deepStrictEqual(names[p.data.key(1262, ' cmsc  12 ', 'a-1l', 'lab')], ['SYNTHETIC TEACHER', 'SYNTHETIC SECOND TEACHER']);
  assert.deepStrictEqual(names[p.data.key(1262, 'CMSC 12', 'A', 'LEC')], ['SYNTHETIC LECTURER']);
  assert(!JSON.stringify(p.store).includes('private-user-id'));
  assert.strictEqual(names[p.data.key(1261, 'CMSC 12', 'A', 'LEC')], undefined);
  assert.strictEqual(Object.keys(p.data.instructors([{ ...row, parent: null, hide_faculty: true }], 1262)).length, 0);

  assert.strictEqual(Object.keys(p.data.instructors([{ ...row, term_id: 1261, parent: { ...parent, term_id: 1261 } }], 1262)).length, 0);

  const sent = JSON.stringify(p.data.offering({ ...row, id: 7, term_id: 1262, course: { course_code: 'CMSC 12', title: 'Programming' },
    class_dates: [{ date: 'M', start_time: '7:00AM', end_time: '10:00AM', faculty: faculty('SYNTHETIC TEACHER') }] }));
  assert(sent.includes('7:00AM') && sent.includes('"A-1L"') && sent.includes('"LEC"'));
  assert(!/SYNTHETIC|private-user-id|faculties/.test(sent), 'offerings carry no faculty data');

  p = await page([[row], null]);
  assert.strictEqual((await p.refresh(1262)).ok, false);
  assert.strictEqual(p.store.amisInstructors, undefined);
  p = await page([[row]], true);
  assert.strictEqual((await p.refresh(1262)).ok, false);
  assert.strictEqual(p.store.amisInstructors, undefined);
  assert.strictEqual((await p.refresh('1262&other=1')).ok, false);

  let animation, mutation, changed, writes = 0;
  const slot = { dataset: { term: '1262', course: 'CMSC 12', section: 'A', type: 'LEC' }, replaceChildren() {} };
  const element = () => ({
    append() {}, setAttribute() {}, attachShadow: element,
    get textContent() { return this.text || ''; },
    set textContent(value) { this.text = value; writes++; },
  });
  const room = vm.createContext({
    document: { createElement: element, documentElement: { dataset: {} },
      querySelectorAll: selector => selector === '[data-amis-instructor]' ? [slot] : [] },
    requestAnimationFrame: callback => { animation = callback; }, setInterval() {},
    MutationObserver: class { constructor(callback) { mutation = callback; } observe() {} },
    chrome: { storage: { local: { get: async () => ({}) }, onChanged: { addListener: callback => { changed = callback; } } } },
  });
  vm.runInContext(source('amis-data'), room);
  vm.runInContext(source('room-tba'), room);
  await Promise.resolve();
  animation();
  const firstRenderWrites = writes;
  mutation(); animation();
  assert.strictEqual(writes, firstRenderWrites, 'unchanged instructor text must not trigger another DOM mutation');
  changed({ amisInstructors: { newValue: { fetchedAt: Date.now(), names } } }); animation();
  assert.strictEqual(writes, firstRenderWrites + 1);

  const posts = [];
  let roomChanged, roomAnimation;
  const standalone = vm.createContext({
    document: { createElement: element, documentElement: { dataset: {} }, querySelectorAll: () => [],
      querySelector: sel => sel === '[data-amis-connect]' ? {} : null },
    window: { postMessage: (message, origin) => posts.push([message, origin]) }, location: { origin: 'https://room-tba.uplb.tools' },
    requestAnimationFrame: callback => { roomAnimation = callback; }, setInterval() {},
    MutationObserver: class { observe() {} },
    chrome: { storage: { local: { get: async () => ({}) }, onChanged: { addListener: callback => { roomChanged = callback; } } } },
  });
  vm.runInContext(source('amis-data'), standalone);
  vm.runInContext(source('room-tba'), standalone);
  await Promise.resolve();
  const cachedLab = JSON.parse(sent);
  roomChanged({ amisInstructors: { newValue: { term: '1262', fetchedAt: Date.now(), names: {}, classes: [cachedLab] } } });
  roomAnimation(); roomAnimation();
  assert.strictEqual(posts.length, 1, 'live classes go to the standalone planner once per fetch');
  assert.strictEqual(posts[0][0].type, 'ROOM_TBA_LIVE_CLASSES');
  assert.strictEqual(posts[0][0].term, 1262);
  assert.strictEqual(posts[0][0].classes[0].course_code, 'CMSC 12');
  assert.strictEqual(posts[0][0].classes[0].parent.section, 'A');
  assert.strictEqual(cachedLab.course_code, undefined, 'the compact cache stays unchanged');
  assert.strictEqual(posts[0][1], 'https://room-tba.uplb.tools');

  let backupBlob;
  const buttons = {};
  const backupContext = vm.createContext({
    Blob, URL: { createObjectURL: blob => { backupBlob = blob; return 'blob:test'; }, revokeObjectURL() {} },
    document: { addEventListener() {}, getElementById: id => buttons[id] ||= { addEventListener(event, callback) { this[event] = callback; } } },
    chrome: { storage: { local: { get: async () => ({ gradesData: { student_grades: {} }, amisInstructors: { names } }) } } },
    h: () => ({ click() {} }),
  });
  for (const file of ['curriculum', 'rules', 'requirements', 'popup']) vm.runInContext(source(file), backupContext);
  backupContext.wireBackup();
  await buttons.exportBtn.click();
  const backup = JSON.parse(await backupBlob.text());
  assert.deepStrictEqual(backup.gradesData, { student_grades: {} });
  assert.strictEqual(backup.amisInstructors, undefined);

  // Static check: Firefox review rejects innerHTML/outerHTML/insertAdjacentHTML.
  for (const name of ['amis-planner', 'background', 'bridge']) {
    assert(!/\b(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(source(name)), `${name}.js must not use innerHTML/outerHTML/insertAdjacentHTML`);
  }
  const applyAutomation = source('amis-planner');
  assert.strictEqual(applyAutomation.split('function inputForCaption(').length - 1, 1, 'only one caption lookup can be active');
  assert(/function dismissApplyNotice\(/.test(applyAutomation) && /applyNoticeTimer/.test(applyAutomation)
    && /pointer-events:none/.test(applyAutomation),
    'the apply notice fades out and never blocks the AMIS account menu');
  assert(/function pressKey\(/.test(applyAutomation), 'search controls use the keyboard event fallback');
  assert(/canRemoveBookmark/.test(applyAutomation), 'Remove requires an enabled control on a bookmarked row');
  assert(/const maxRemovals = 100/.test(applyAutomation), 'removal processing has a finite retry bound');
  assert(/const ADD_PHASE_ENABLED = true/.test(applyAutomation), 'the verified indexed Add phase is enabled after removal');
  assert(/submitted\.has\(course\.courseCode\)/.test(applyAutomation), 'a reload must not replay in-flight additions');
  assert(/submittedCourses = \[\.\.\.submitted\][\s\S]+await setApplyState[\s\S]+fireAddRequest\(candidate/.test(applyAutomation),
    'the list of in-flight Adds is persisted before clicking');
  assert(/outstanding\.every\(course => enlistmentHasBookmarkedCourse\(course, snapshot\)\)/.test(applyAutomation), 'each batch checks one consistent snapshot');
  assert(/function fireAddRequest\(/.test(applyAutomation), 'Add is clicked without blocking on the response');
  assert(/function addCandidates\(/.test(applyAutomation) === false, 'the broad-search candidate scan is gone');
  assert(/function burstRemoveCourses\(/.test(applyAutomation), 'existing courses are removed in one burst');
  assert(/async function removeExistingCourses\(state\) \{\r?\n    assertNoHeldCourses\(\);/.test(applyAutomation)
    && /round < maxRemovals; round\+\+\) \{\s+assertNoHeldCourses\(\);/.test(applyAutomation)
    && /controlsIn\(scope\)\.some\(control => controlHasLabel\(control, 'CANCEL'\)\)/.test(applyAutomation),
    'held courses stop the apply before anything is removed and are rechecked before every removal round');
  assert(!/findRowButton\([^)]*'CANCEL'\)|enlistmentAction\('CANCEL'\)/.test(applyAutomation),
    'apply never presses Cancel, which only enlisted courses offer');
  assert(/function removalWorkload\(/.test(applyAutomation), 'removal polling uses a cheap counter');
  assert(/function removalComplete\(kept\)/.test(applyAutomation), 'removal waits for only exact matches to remain');
  assert(/if \(removalWorkload\(\) > 0\) return false/.test(applyAutomation), 'emptiness still rejects a live Remove');
  assert(/if \(!removalComplete\(kept\)\)/.test(applyAutomation), 'addition refuses to start with unexpected bookmarks');
  assert(/function fillSearchFields\(/.test(applyAutomation), 'Course Code and Section fields are filled and verified');
  assert(/function runFilterSearch\(/.test(applyAutomation), 'Apply Filter is triggered with a results wait');
  assert(/function observedAddControls\(/.test(applyAutomation), 'green Add controls are discovered by selector');
  assert(/function labelledAddControls\(/.test(applyAutomation), 'Add controls are discovered by label');
  assert(/function textAddControls\(/.test(applyAutomation), 'Add controls are discovered by exact text via XPath');
  assert(!/const ADD_LABEL_BLOCK = .*ENLIST/.test(applyAutomation), 'Add labels are not rejected for mentioning Enlist');
  assert(/function enlistmentHasBookmarkedCourse\(/.test(applyAutomation), 'Bookmarked verification reads Active Enlistment rows');
  assert(/targets\.every\(section => labels\.some/.test(applyAutomation), 'Bookmarked verification unions lecture and lab labels');
  assert(/button\.bg-red-500/.test(applyAutomation), 'the inspected AMIS Remove button selector is used');
  assert(!/while\s*\(\s*true\s*\)/.test(applyAutomation), 'AMIS automation must not use an unbounded busy loop');
  assert(!/enlist(?:Button)?\.click\(/i.test(applyAutomation), 'planned courses must never be added using Enlist');

  // Unified dialog tabs, memory, lazy mounting, and bidirectional handoff.
  async function mountDialog(initialStore = {}) {
    const store = JSON.parse(JSON.stringify(initialStore));
    const windowListeners = new Map();
    function makeEl(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        children: [],
        attrs: {},
        listeners: {},
        hidden: false,
        open: false,
        textContent: '',
        className: '',
        href: '',
        src: '',
        tabIndex: 0,
        posted: [],
        append(...nodes) { this.children.push(...nodes); },
        attachShadow() { return makeEl('shadow-root'); },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k]; },
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        showModal() { this.open = true; },
        close() { this.open = false; (this.listeners.close || []).forEach(fn => fn()); },
        focus() {},
        async click() { for (const fn of this.listeners.click || []) await fn(); },
      };
      if (tag === 'iframe') {
        el.contentWindow = { postMessage(data, origin) { el.posted.push({ data, origin }); } };
      }
      return el;
    }
    const created = [];
    const docEl = makeEl('html');
    const context = {
      URL, URLSearchParams, AbortSignal, TextEncoder, btoa, setTimeout, setInterval() {},
      localStorage: { getItem: key => key === 'auth._token.local' ? 'Bearer synthetic-token' : null },
      window: {
        addEventListener(type, fn) { (windowListeners.get(type) || windowListeners.set(type, []).get(type)).push(fn); },
        dispatchMessage(event) { (windowListeners.get('message') || []).forEach(fn => fn(event)); },
      },
      document: {
        documentElement: docEl,
        createElementNS(namespaceURI, tag) { return Object.assign(makeEl(tag), { namespaceURI }); },
        createElement(tag) { const el = makeEl(tag); created.push(el); return el; },
      },
      chrome: {
        storage: { local: {
          get: async keys => {
            if (Array.isArray(keys)) return Object.fromEntries(keys.map(k => [k, store[k]]));
            return { ...store };
          },
          set: async value => Object.assign(store, value),
          remove: async key => { delete store[key]; },
        } },
        runtime: { onMessage: { addListener() {} } },
      },
      fetch: async url => {
        if (String(url).includes('student_enlistment')) {
          return { ok: true, status: 200, json: async () => ({ nextSchedule: { term_id: 1262 } }) };
        }
        return { ok: true, status: 200, json: async () => ({ classes: { data: [row], last_page: 1 } }) };
      },
    };
    vm.createContext(context);
    vm.runInContext(source('amis-data'), context);
    vm.runInContext(source('amis-planner'), context);
    const launcher = created.find(el => el.tagName === 'BUTTON' && el.textContent === 'Open planner');
    assert(launcher, 'launcher button must say Open planner');
    await launcher.click();
    const tabGradeSim = created.find(el => el.id === 'tab-gradesim');
    const tabRoomTba = created.find(el => el.id === 'tab-room-tba');
    const fallback = created.find(el => el.tagName === 'A');
    assert.strictEqual(fallback.getAttribute("aria-label"), "Open in a new tab");
    assert(created.some(el => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "Close"));
    const dialog = created.find(el => el.tagName === 'DIALOG');
    const frames = () => created.filter(el => el.tagName === 'IFRAME');
    return { store, context, dialog, tabGradeSim, tabRoomTba, fallback, frames };
  }

  // Default opens on GradeSim Course planner and switches to Room TBA lazily.
  let ui = await mountDialog({
    selectedProgram: 'BSCS',
    enlisted: { 1262: [['CMSC 128', 'AB-1L', 'LEC']] },
  });
  assert.strictEqual(ui.tabGradeSim.getAttribute('aria-selected'), 'true');
  assert.strictEqual(ui.tabRoomTba.getAttribute('aria-selected'), 'false');
  assert.strictEqual(ui.frames().length, 1);
  assert.strictEqual(ui.frames()[0].src, 'https://gradesim.uplb.tools/amis-planner/');
  assert.strictEqual(ui.fallback.href, 'https://gradesim.uplb.tools/?from=extension#planner');

  await ui.tabRoomTba.click();
  assert.strictEqual(ui.store.amisPlannerTab, 'room-tba');
  assert.strictEqual(ui.tabRoomTba.getAttribute('aria-selected'), 'true');
  assert.strictEqual(ui.frames().length, 2);
  const rtbaFrame = ui.frames()[1];
  const rtbaUrl = new URL(rtbaFrame.src);
  assert.strictEqual(rtbaUrl.origin + rtbaUrl.pathname, 'https://room-tba.uplb.tools/amis-planner');
  assert.strictEqual(rtbaUrl.searchParams.get('term'), '1262');
  assert.strictEqual(rtbaUrl.searchParams.get('program'), 'BSCS');
  assert(rtbaUrl.searchParams.get('plan'));

  // Reopening with saved amisPlannerTab opens Room TBA first.
  const ui2 = await mountDialog({ amisPlannerTab: 'room-tba', selectedProgram: 'BSCS' });
  assert.strictEqual(ui2.tabRoomTba.getAttribute('aria-selected'), 'true');
  assert.strictEqual(ui2.frames().length, 1);
  assert(ui2.frames()[0].src.startsWith('https://room-tba.uplb.tools/amis-planner'));

  // Spoofed origin/source ignored; valid GRADESIM_OPEN_ROOM_TBA imports into Room TBA.
  const gsFrame = ui.frames()[0];
  ui.context.window.dispatchMessage({
    origin: 'https://evil.example',
    source: gsFrame.contentWindow,
    data: { type: 'GRADESIM_OPEN_ROOM_TBA', term: 1262, codes: ['CMSC 130'], program: 'BSCS' },
  });
  assert.strictEqual(rtbaFrame.posted.length, 0);

  // Ready Room TBA receives ROOM_TBA_IMPORT_PLAN in-place.
  ui.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: rtbaFrame.contentWindow,
    data: { type: 'ROOM_TBA_PLANNER_READY' },
  });
  ui.context.window.dispatchMessage({
    origin: 'https://gradesim.uplb.tools',
    source: gsFrame.contentWindow,
    data: { type: 'GRADESIM_OPEN_ROOM_TBA', term: 1262, codes: ['CMSC 130'], program: 'BSCS' },
  });
  assert.strictEqual(ui.tabRoomTba.getAttribute('aria-selected'), 'true');
  const livePost = rtbaFrame.posted.findIndex(entry => entry.data.type === 'ROOM_TBA_LIVE_CLASSES');
  assert(livePost >= 0 && Array.isArray(rtbaFrame.posted[livePost].data.classes), 'ready Room TBA gets the live AMIS classes');
  assert.strictEqual(rtbaFrame.posted[livePost].data.classes[0].course_code, 'CMSC 12');
  assert(!/faculties|formatted_name/.test(JSON.stringify(rtbaFrame.posted[livePost].data)));
  rtbaFrame.posted.splice(livePost, 1);
  assert.strictEqual(rtbaFrame.posted.length, 1);
  assert.strictEqual(rtbaFrame.posted[0].origin, 'https://room-tba.uplb.tools');
  assert.strictEqual(rtbaFrame.posted[0].data.type, 'ROOM_TBA_IMPORT_PLAN');
  assert.strictEqual(rtbaFrame.posted[0].data.program, 'BSCS');

  // Ready GradeSim receives GRADESIM_TAKE_COURSES when Room TBA sends courses back.
  ui.context.window.dispatchMessage({
    origin: 'https://gradesim.uplb.tools',
    source: gsFrame.contentWindow,
    data: { type: 'GRADESIM_PLANNER_READY' },
  });
  ui.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: rtbaFrame.contentWindow,
    data: { type: 'ROOM_TBA_OPEN_GRADESIM', term: 1262, codes: ['CMSC 128', 'CMSC 130'] },
  });
  const plain = value => JSON.parse(JSON.stringify(value));
  assert.strictEqual(ui.tabGradeSim.getAttribute('aria-selected'), 'true');
  assert.strictEqual(gsFrame.posted.length, 1);
  assert.strictEqual(gsFrame.posted[0].origin, 'https://gradesim.uplb.tools');
  assert.deepStrictEqual(plain(gsFrame.posted[0].data), {
    type: 'GRADESIM_TAKE_COURSES',
    term: 1262,
    codes: ['CMSC 128', 'CMSC 130'],
  });

  // First-time handoff from Room TBA mounts GradeSim with ?take=&term=.
  ui2.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: ui2.frames()[0].contentWindow,
    data: { type: 'ROOM_TBA_OPEN_GRADESIM', term: 1262, codes: ['CMSC 128'] },
  });
  assert.strictEqual(ui2.frames().length, 2);
  const handoffUrl = new URL(ui2.frames()[1].src);
  assert.strictEqual(handoffUrl.origin + handoffUrl.pathname, 'https://gradesim.uplb.tools/amis-planner/');
  assert.strictEqual(handoffUrl.searchParams.get('take'), 'CMSC 128');
  assert.strictEqual(handoffUrl.searchParams.get('term'), '1262');

  // background.js GRADESIM_SAVE_PLAN sanitizes keys, merges selectedTracks, and checks origin.
  const bgStore = { selectedTracks: { BSBIO: 'micro' }, gradesData: { student_grades: { 1261: { values: [] } } } };
  let externalHandler;
  let messageHandler;
  let bgFetchCalls = 0;
  let bgFetchPages = [];
  let bgFetchStatus = 200;
  let bgTotal = null;
  let bgFetchToken = 'Bearer synthetic-token';
  let bgRejectLargePage = false;
  let bgTabs = [];
  const createdTabs = [];
  const updatedTabs = [];
  let bgTabMessages = {};
  const bgFetch = async (url, options) => {
    bgFetchCalls += 1;
    const parsed = new URL(url);
    if (!parsed.pathname.endsWith('/students/classes')) {
      return { ok: true, status: 200, json: async () => ({}) };
    }
    assert.strictEqual(options.headers.Authorization, bgFetchToken);
    if (bgRejectLargePage && Number(parsed.searchParams.get('items')) > 10000) {
      return { ok: false, status: 422 };
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 5);
      options.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(options.signal.reason);
      }, { once: true });
    });
    if (bgFetchStatus !== 200) return { ok: false, status: bgFetchStatus };
    const page = Number(parsed.searchParams.get('page')) - 1;
    if (!bgFetchPages[page]) return { ok: false, status: 500 };
    return { ok: true, status: 200, json: async () => ({ classes: { data: bgFetchPages[page], last_page: bgFetchPages.length, ...(bgTotal ? { total: bgTotal } : {}) } }) };
  };
  const bgCtx = vm.createContext({
    URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    fetch: bgFetch,
    chrome: {
      storage: {
        local: {
          get: async keys => (typeof keys === 'string' ? { [keys]: bgStore[keys] } : { ...bgStore }),
          set: async value => Object.assign(bgStore, value),
          remove: async () => {},
          clear: async () => {},
        },
        onChanged: { addListener() {} },
      },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
      tabs: {
        query: async () => bgTabs,
        create: async opts => { createdTabs.push(opts); return { id: 1 }; },
        get: async id => ({ id, url: createdTabs.at(-1)?.url }),
        update: async (id, opts) => { updatedTabs.push({ id, ...opts }); },
        sendMessage: async (tabId, message) => bgTabMessages[tabId]?.(message),
      },
      runtime: {
        onMessage: { addListener(fn) { messageHandler = fn; } },
        onMessageExternal: { addListener(fn) { externalHandler = fn; } },
        onUpdateAvailable: { addListener() {} },
        onInstalled: { addListener() {} },
      },
    },
  });
  vm.runInContext(source('amis-data'), bgCtx);
  vm.runInContext(source('background'), bgCtx);
  const sendBackground = (message, sender) => new Promise(resolve => {
    const handled = messageHandler(message, sender, resolve);
    if (!handled) resolve({ rejected: true });
  });
  const sendExternal = (origin, message) => new Promise(resolve => {
    const handled = externalHandler(message, { origin }, resolve);
    if (!handled) resolve({ rejected: true });
  });
  assert.deepStrictEqual(
    await sendExternal('https://evil.example', { type: 'GRADESIM_SAVE_PLAN', payload: { selectedProgram: 'BSCS' } }),
    { rejected: true },
  );
  const saveRes = await sendExternal('https://gradesim.uplb.tools', {
    type: 'GRADESIM_SAVE_PLAN',
    payload: {
      selectedProgram: 'BSCS',
      selectedTracks: { BSCS: 'sp' },
      plannerPins: { 'CMSC 128': 6079 },
      gradesData: { hacked: true },
      amisInstructors: { leaked: true },
      unknownKey: 'nope',
    },
  });
  assert.deepStrictEqual(plain(saveRes), { ok: true });
  assert.strictEqual(bgStore.selectedProgram, 'BSCS');
  assert.deepStrictEqual(plain(bgStore.selectedTracks), { BSBIO: 'micro', BSCS: 'sp' });
  assert.deepStrictEqual(plain(bgStore.plannerPins), { 'CMSC 128': 6079 });
  assert.deepStrictEqual(plain(bgStore.gradesData), { student_grades: { 1261: { values: [] } } });
  assert.strictEqual(bgStore.amisInstructors, undefined);
  assert.strictEqual(bgStore.unknownKey, undefined);

  const sender = { url: 'https://room-tba.uplb.tools/planner', frameId: 0 };
  const auth = { type: 'AMIS_AUTH_CHECK', openLogin: true };
  await sendBackground({ type: 'AMIS_AUTH_CHECK' }, sender);
  await sendBackground(auth, { ...sender, frameId: 2 });
  await sendBackground(auth, { url: 'https://evil.example' });
  assert.equal(createdTabs.length, 0, 'passive and untrusted requests cannot open login');
  const redirects = await Promise.all([sendBackground(auth, sender), sendBackground(auth, sender)]);
  assert(redirects.every(r => r.code === 'LOGIN_OPENED' && r.loggedOut));
  assert.deepStrictEqual(plain(createdTabs), [{ url: 'https://amis.uplb.edu.ph/', active: true }]);
  await sendBackground(auth, sender);
  assert.equal(createdTabs.length, 1);
  assert.deepStrictEqual(plain(updatedTabs.at(-1)), { id: 1, active: true });
  assert.equal(bgStore.amisApplySchedule, undefined);
  // AMIS_APPLY_SCHEDULE accepts UPLB course codes with periods (ENSC 10.1).
  bgTabs = [{ id: 7, url: 'https://amis.uplb.edu.ph/student/home' }];
  bgTabMessages = { 7: message => message.type === 'AMIS_LOGIN_STATUS'
    ? { loggedIn: true, token: 'Bearer synthetic-account', sessionId: 'synthetic-session' } : null };
  const probe = await sendBackground({ type: 'AMIS_AUTH_CHECK' }, sender);
  assert.deepStrictEqual(plain(probe), { ok: true, loggedIn: true, status: 'authenticated' });
  const applyResult = await sendBackground({
    requestId: 'test-run',
    type: 'AMIS_APPLY_SCHEDULE',
    payload: {
      term: 1262,
      courses: [
        { courseCode: 'ENSC 10.1', sections: ['14L'], lectureSection: '14L' },
        { courseCode: 'IE 151', sections: ['UV', 'UV2L'], lectureSection: 'UV', childSection: 'UV2L' },
      ],
    },
  }, { url: 'https://room-tba.uplb.tools/planner', tab: { id: 1 } });
  assert.deepStrictEqual(plain(applyResult), { ok: true, tabId: 1 });
  assert(bgStore.amisApplySchedule?.courses?.some(course => course.courseCode === 'ENSC 10.1'),
    'a course code with a period is accepted for AMIS apply');
  assert.strictEqual(bgStore.amisApplySchedule.requestId, 'test-run');
  assert.strictEqual(bgStore.amisApplySchedule.runnerTabId, 1);
  assert.doesNotMatch(JSON.stringify(bgStore), /synthetic-account|synthetic-session/);
  const runner = { type: 'AMIS_RUNNER_ID', requestId: 'test-run', token: 'Bearer synthetic-account', sessionId: 'synthetic-session' };
  const tab = { url: 'https://amis.uplb.edu.ph/student/enrollment', tab: { id: 1 } };
  assert.strictEqual((await sendBackground(runner, tab)).sameSession, true);
  assert.strictEqual((await sendBackground({ ...runner, sessionId: 'changed' }, tab)).sameSession, false);
  assert.strictEqual((await sendBackground(runner, { ...tab, tab: { id: 2 } })).sameSession, false);
  bgTabs = [];
  bgTabMessages = {};
  assert(bgStore.amisApplySchedule.courses.some(course => course.courseCode === 'IE 151'));

  // AMIS class refresh runs in the background, maps compact rows, and never
  // stores the token or instructor user ids.
  const bgRow = {
    id: 1, course_code: 'CMSC 12', section: 'A-1L', type: 'LAB', term_id: 1262, facility_id: 'SMA 1',
    course: { course_code: 'CMSC 12', title: 'Programming' },
    class_dates: [{ date: 'M', start_time: '7:00 AM', end_time: '10:00 AM', faculty: faculty('SYNTHETIC TEACHER') }],
    parent: { id: 2, section: 'A', type: 'LEC', term_id: 1262, facility_id: 'SMA 2',
      class_dates: [{ date: 'TTh', start_time: '8:00 AM', end_time: '9:00 AM' }],
      faculties: [faculty('SYNTHETIC LECTURER')] },
    faculties: [faculty('SYNTHETIC TEACHER')],
  };
  bgFetchPages = [[bgRow], [{ ...bgRow, id: 3, section: 'A-2L' }]];
  bgFetchCalls = 0;
  const bgRefresh = await sendBackground({
    type: 'AMIS_INSTRUCTORS_REFRESH', term: 1262, wait: true,
    token: 'Bearer synthetic-token', sessionId: 'session-1',
  }, { url: 'https://amis.uplb.edu.ph/student/enrollment' });
  assert.strictEqual(bgRefresh.ok, true);
  assert.strictEqual(bgRefresh.source, 'background');
  assert.strictEqual(bgRefresh.count, 2);
  assert.strictEqual(bgRefresh.pages, 2);
  assert.strictEqual(bgFetchCalls, 2, 'both AMIS pages are fetched');
  assert(Number.isFinite(bgRefresh.timings?.firstPageMs) && Number.isFinite(bgRefresh.timings?.mapMs)
    && Number.isFinite(bgRefresh.timings?.saveMs) && Number.isFinite(bgRefresh.timings?.totalMs)
    && bgRefresh.timings?.pageSize === 20000,
    'the background reports the page size, page, mapping and save timings used by the ETA');
  assert(bgStore.amisClassRefresh.estimateMs >= 1500, 'the refresh status carries an ETA estimate');
  assert.strictEqual(bgStore.amisInstructors.classes.length, 2);
  assert.strictEqual(bgStore.amisInstructors.classes[0].active_class_size, undefined,
    'unused class sizes are not stored');
  const bgNames = JSON.parse(JSON.stringify(bgStore.amisInstructors.names));
  assert.deepStrictEqual(bgNames[bgCtx.GradeSimAmis.key(1262, 'CMSC 12', 'A-1L', 'LAB')], ['SYNTHETIC TEACHER']);
  assert.deepStrictEqual(bgNames[bgCtx.GradeSimAmis.key(1262, 'CMSC 12', 'A', 'LEC')], ['SYNTHETIC LECTURER']);
  assert(!JSON.stringify(bgStore).includes('private-user-id'));
  assert(!JSON.stringify(bgStore).includes('synthetic-token'), 'the AMIS token is never persisted');
  assert.strictEqual(bgStore.amisClassRefresh.state, 'done');
  assert.strictEqual(bgStore.amisClassMeta.term, '1262');
  assert.strictEqual(bgStore.amisClassMeta.count, 2);

  // A larger first page is a speed optimisation only: if AMIS rejects it, the
  // background retries at the old 10,000-row size.
  bgFetchPages = [[bgRow]];
  bgRejectLargePage = true;
  bgFetchCalls = 0;
  const fallback = await sendBackground({
    type: 'AMIS_INSTRUCTORS_REFRESH', term: 1256, wait: true,
    token: 'Bearer synthetic-token', sessionId: 'session-1',
  }, { url: 'https://amis.uplb.edu.ph/student/enrollment' });
  assert.strictEqual(fallback.ok, true, fallback.error);
  assert.strictEqual(fallback.count, 1);
  assert(bgFetchCalls >= 3, 'a rejected large page is retried at 10,000 rows');
  bgRejectLargePage = false;

  // A capped page that reports more rows than it sent must not replace the cache.
  const beforeTruncated = bgStore.amisInstructors;
  bgFetchPages = [[bgRow]];
  bgTotal = 5;
  const truncated = await sendBackground({
    type: 'AMIS_INSTRUCTORS_REFRESH', term: 1255, wait: true,
    token: 'Bearer synthetic-token', sessionId: 'session-1',
  }, { url: 'https://amis.uplb.edu.ph/student/enrollment' });
  assert.strictEqual(truncated.ok, false, 'a partial class list is rejected');
  assert.strictEqual(bgStore.amisInstructors, beforeTruncated, 'a partial class list keeps the old cache');
  bgTotal = null;

  // Two tabs asking for the same term share one background fetch.
  bgFetchPages = [[bgRow]];
  bgFetchCalls = 0;
  const [refreshA, refreshB] = await Promise.all([
    sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1261, wait: true }, { url: 'https://room-tba.uplb.tools/planner' }),
    sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1261, wait: true }, { url: 'https://room-tba.uplb.tools/planner' }),
  ]);
  assert.strictEqual(refreshA.ok, true);
  assert.strictEqual(refreshB.ok, true);
  assert.strictEqual(bgFetchCalls, 2,
    'a simultaneous refresh reuses the in-flight page 1 + speculative page 2 fetch');

  // A newer term aborts the older fetch instead of letting it overwrite the cache.
  bgFetchPages = [[bgRow]];
  const slower = sendBackground({
    type: 'AMIS_INSTRUCTORS_REFRESH', term: 1258, wait: true,
    token: 'Bearer synthetic-token', sessionId: '',
  }, { url: 'https://amis.uplb.edu.ph/student/enrollment' });
  await new Promise(resolve => setTimeout(resolve, 1));
  const newer = sendBackground({
    type: 'AMIS_INSTRUCTORS_REFRESH', term: 1257, wait: true,
    token: 'Bearer synthetic-token', sessionId: '',
  }, { url: 'https://amis.uplb.edu.ph/student/enrollment' });
  const [slowerResult, newerResult] = await Promise.all([slower, newer]);
  assert.strictEqual(slowerResult.ok, false);
  assert(/replaced/.test(slowerResult.error), 'the older refresh reports that it was replaced');
  assert.strictEqual(newerResult.ok, true);
  assert.strictEqual(String(bgStore.amisInstructors.term), '1257', 'the newest term owns the cache');

  // A planner with a cache does not wait for the network.
  bgFetchPages = [[bgRow]];
  bgFetchCalls = 0;
  const early = await sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1260, wait: false },
    { url: 'https://room-tba.uplb.tools/planner' });
  assert.strictEqual(early.ok, true);
  assert.strictEqual(early.pending, true);
  for (let i = 0; i < 200
    && (String(bgStore.amisInstructors?.term) !== '1260' || bgStore.amisClassRefresh?.state !== 'done'); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.strictEqual(bgStore.amisClassRefresh.state, 'done');
  assert.strictEqual(String(bgStore.amisInstructors.term), '1260');
  const fetchCountBeforeReuse = bgFetchCalls;
  const reused = await sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1260, wait: false },
    { url: 'https://room-tba.uplb.tools/planner' });
  assert.strictEqual(reused.reused, true);
  assert.strictEqual(bgFetchCalls, fetchCountBeforeReuse, 'a just-finished refresh is reused instead of downloaded again');

  // A failed refresh keeps the last good cache.
  bgStore.amisInstructors = { term: '1262', fetchedAt: 1, names: {}, classes: [{ section: 'OLD' }] };
  bgFetchToken = 'Bearer expired';
  bgFetchStatus = 401;
  const denied = await sendBackground({
    type: 'AMIS_INSTRUCTORS_REFRESH', term: 1259, wait: true,
    token: 'Bearer expired', sessionId: '',
  }, { url: 'https://amis.uplb.edu.ph/student/enrollment' });
  assert.strictEqual(denied.ok, false);
  assert.strictEqual(bgStore.amisInstructors.classes[0].section, 'OLD');
  bgFetchStatus = 200;

  // Logging out clears the remembered AMIS session.
  await sendBackground({ type: 'AMIS_CLASS_CREDENTIALS', token: '' }, { url: 'https://amis.uplb.edu.ph/student/enrollment' });
  bgFetchCalls = 0;
  const noSession = await sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1263, wait: true },
    { url: 'https://room-tba.uplb.tools/planner' });
  assert.strictEqual(noSession.ok, false);
  assert.strictEqual(bgFetchCalls, 0);
  // After a worker restart, the planner can borrow a token from an open AMIS tab.
  bgTabs = [{ id: 7, active: true, url: 'https://amis.uplb.edu.ph/student/enrollment' }];
  bgTabMessages = { 7: message => (message.type === 'AMIS_CLASS_CREDENTIALS'
    ? { ok: true, token: 'Bearer tab-token', sessionId: 'tab-session' } : null) };
  bgFetchToken = 'Bearer tab-token';
  bgFetchPages = [[bgRow]];
  const viaTab = await sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1256, wait: true },
    { url: 'https://room-tba.uplb.tools/planner' });
  assert.strictEqual(viaTab.ok, true);
  assert.strictEqual(String(bgStore.amisInstructors.term), '1256');
  bgTabs = [];
  bgTabMessages = {};
  assert.deepStrictEqual(await sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1262 },
    { url: 'https://evil.example' }), { rejected: true });

  // bridge.js GRADESIM_SAVE_PLAN sanitizes keys and replies over window.postMessage.
  const bridgeStore = { selectedTracks: { BSBIO: 'micro' } };
  let bridgeListener;
  const bridgeReplies = [];
  const bridgeWin = {
    location: { origin: 'https://gradesim.uplb.tools' },
    addEventListener(type, fn) { if (type === 'message') bridgeListener = fn; },
    postMessage(msg, origin) { bridgeReplies.push({ msg, origin }); },
  };
  const bridgeCtx = vm.createContext({
    window: bridgeWin,
    chrome: {
      storage: {
        local: {
          get: async keys => (typeof keys === 'string' ? { [keys]: bridgeStore[keys] } : { ...bridgeStore }),
          set: async value => Object.assign(bridgeStore, value),
        },
      },
    },
  });
  vm.runInContext(source('bridge'), bridgeCtx);
  bridgeListener({
    source: bridgeWin,
    origin: 'https://gradesim.uplb.tools',
    data: {
      type: 'GRADESIM_SAVE_PLAN',
      payload: {
        selectedProgram: 'BSCS',
        selectedTracks: { BSCS: 'thesis' },
        customCourseStatus: { 'CMSC 21': 'inprogress' },
        gradesData: { bad: true },
      },
    },
  });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.strictEqual(bridgeStore.selectedProgram, 'BSCS');
  assert.deepStrictEqual(plain(bridgeStore.selectedTracks), { BSBIO: 'micro', BSCS: 'thesis' });
  assert.deepStrictEqual(plain(bridgeStore.customCourseStatus), { 'CMSC 21': 'inprogress' });
  assert.strictEqual(bridgeStore.gradesData, undefined);
  assert.deepStrictEqual(plain(bridgeReplies[0]), {
    msg: { type: 'GRADESIM_REPLY', request: 'GRADESIM_SAVE_PLAN', payload: { ok: true } },
    origin: 'https://gradesim.uplb.tools',
  });

  // Regression: amisInstructors cache is preserved on AMIS page load and on 401/504/error refresh failures.
  for (const status of [401, 504, 500]) {
    const cached = { term: '1262', fetchedAt: Date.now() - 1000, names: { '1262|CMSC 12|A|LEC': ['CACHED PROF'] }, classes: [{ section: 'A' }] };
    const store = { amisInstructors: cached };
    let msgListener;
    const elStub = () => ({ append() {}, attachShadow: elStub, setAttribute() {}, addEventListener() {}, remove() {}, querySelector() { return null; } });
    const failCtx = vm.createContext({
      URL, URLSearchParams, AbortSignal, setTimeout, setInterval() {},
      location: { origin: 'https://amis.uplb.edu.ph', pathname: '/student/home' },
      localStorage: { getItem: key => key === 'auth._token.local' ? 'Bearer synthetic-token' : null },
      document: { createElement: elStub, documentElement: elStub() },
      chrome: {
        storage: { local: {
          get: async () => store,
          set: async value => Object.assign(store, value),
          remove: async key => { delete store[key]; },
        } },
        runtime: { onMessage: { addListener: fn => { msgListener = fn; } } },
      },
      fetch: async () => ({ ok: false, status }),
    });
    vm.runInContext(source('amis-data'), failCtx);
    vm.runInContext(source('amis-planner'), failCtx);
    assert.deepStrictEqual(store.amisInstructors, cached, `page load must keep cached amisInstructors (status ${status})`);
    const res = await new Promise(resolve => msgListener({ type: 'FETCH_INSTRUCTORS', term: 1262 }, {}, resolve));
    assert.strictEqual(res.ok, false);
    assert.deepStrictEqual(store.amisInstructors, cached, `HTTP ${status} failure must preserve cached amisInstructors`);
  }

  // Regression: an apply with no recent progress unlocks room-tba.js, but a long run that is still moving stays locked.
  for (const live of [false, true]) {
    const staleStore = {
      amisApplySchedule: { active: true, status: 'applying', startedAt: Date.now() - 3 * 60 * 1000, ...(live ? { updatedAt: Date.now() } : {}), courses: [{ courseCode: 'CMSC 12', sections: ['A'] }] },
    };
    const removedKeys = [];
    let ttlAnim;
    const hostBtn = { disabled: false, attrs: {}, style: { pointerEvents: '' }, getAttribute(k) { return this.attrs[k] ?? null; }, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } };
    const connectSlot = { dataset: { term: '1262' }, attachShadow() { return makeRoomNode('shadow'); } };
    const createdRoomNodes = [];
    function makeRoomNode(tag) {
      const node = {
        tagName: tag.toUpperCase(), attrs: {}, dataset: {}, style: {}, hidden: false, disabled: false, textContent: '', className: '',
        append(...kids) { this.children = (this.children || []).concat(kids); },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k] ?? null; },
        addEventListener() {},
        focus() {},
      };
      createdRoomNodes.push(node);
      return node;
    }
    const ttlRoom = vm.createContext({
      document: {
        createElement: makeRoomNode,
        head: makeRoomNode('head'),
        documentElement: { dataset: {} },
        querySelector: () => null,
        querySelectorAll: sel => sel === '[data-amis-connect]' ? [connectSlot] : sel.includes('button') ? [hostBtn] : [],
      },
      requestAnimationFrame: cb => { ttlAnim = cb; },
      setTimeout, clearTimeout, setInterval() {},
      MutationObserver: class { observe() {} },
      chrome: {
        storage: {
          local: {
            get: async () => ({ ...staleStore }),
            remove: async key => { removedKeys.push(key); delete staleStore[key]; },
            set: async val => Object.assign(staleStore, val),
          },
          onChanged: { addListener() {} },
        },
      },
    });
    vm.runInContext(source('amis-data'), ttlRoom);
    vm.runInContext(source('room-tba'), ttlRoom);
    await new Promise(resolve => setTimeout(resolve, 10));
    if (ttlAnim) ttlAnim();
    if (live) {
      assert(staleStore.amisApplySchedule?.active, 'room-tba.js must keep an apply that is still making progress');
      continue;
    }
    assert(!removedKeys.includes('amisApplySchedule'), 'room-tba.js leaves the apply state for AMIS to clear');
    const lockOverlay = createdRoomNodes.find(n => n.className === 'lock-overlay');
    assert(lockOverlay && lockOverlay.hidden === true, 'stale amisApplySchedule must not lock Room TBA overlay');
    assert.strictEqual(hostBtn.disabled, false, 'host controls must stay unlocked when apply state is stale');
  }

  // Regression: an apply with no recent heartbeat does not resume in amis-planner.js on the enrollment page.
  {
    const staleStore = {
      amisApplySchedule: { active: true, status: 'applying', startedAt: Date.now() - 3 * 60 * 1000, courses: [{ courseCode: 'CMSC 12', sections: ['A'] }] },
    };
    const removedKeys = [];
    const createdNodes = [];
    function makeAmisNode(tag) {
      const node = {
        tagName: tag.toUpperCase(), attrs: {}, style: {}, hidden: false, disabled: false, textContent: '', className: '',
        children: [],
        append(...kids) { this.children.push(...kids); },
        attachShadow() { return makeAmisNode('shadow'); },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k] ?? null; },
        removeAttribute(k) { delete this.attrs[k]; },
        addEventListener() {},
        querySelector(sel) {
          if (sel === '[data-gradesim-apply-overlay]') return createdNodes.find(n => n.attrs['data-gradesim-apply-overlay']) || null;
          return null;
        },
        remove() {},
        focus() {},
      };
      createdNodes.push(node);
      return node;
    }
    const ttlAmis = vm.createContext({
      URL, URLSearchParams, AbortSignal, setTimeout, setInterval() {},
      location: { origin: 'https://amis.uplb.edu.ph', pathname: '/student/enrollment' },
      localStorage: { getItem: key => key === 'auth._token.local' ? 'Bearer synthetic-token' : null },
      document: { createElement: makeAmisNode, documentElement: makeAmisNode('html') },
      chrome: {
        storage: {
          local: {
            get: async () => ({ ...staleStore }),
            remove: async key => { removedKeys.push(key); delete staleStore[key]; },
            set: async val => Object.assign(staleStore, val),
          },
          onChanged: { addListener() {} },
        },
        runtime: { onMessage: { addListener() {} } },
      },
      fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    });
    vm.runInContext(source('amis-data'), ttlAmis);
    vm.runInContext(source('amis-planner'), ttlAmis);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert(!staleStore.amisApplySchedule?.active, 'amis-planner.js must release a stale amisApplySchedule');
    assert(!createdNodes.some(n => n.attrs['data-gradesim-apply-overlay']), 'stale amisApplySchedule must not mount apply overlay');
  }

  console.log('amis-planner.test.js: extraction, pagination, hidden faculty, account changes, unified tabs, handoff, bridge sync, TTL auto-clear, cache preservation, and failure handling pass');
})().catch(error => { console.error(error); process.exit(1); });
