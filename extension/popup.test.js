const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const readSrc = name => fs.readFileSync(`${__dirname}/src/${name}`, 'utf8');

function makeClassList(initial = '') {
  const set = new Set(initial.split(/\s+/).filter(Boolean));
  return {
    add(...cls) { cls.forEach(c => set.add(c)); },
    remove(...cls) { cls.forEach(c => set.delete(c)); },
    toggle(c, force) {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c); return true;
      }
      if (force) set.add(c); else set.delete(c);
      return !!force;
    },
    contains(c) { return set.has(c); },
    toString() { return [...set].join(' '); },
  };
}

class FakeNode {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attrs = {};
    this.dataset = {};
    this.listeners = {};
    this.classList = makeClassList();
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this._text = '';
  }
  get className() { return this.classList.toString(); }
  set className(v) { this.classList = makeClassList(String(v || '')); }
  get textContent() {
    if (this.children.length) return this.children.map(c => typeof c === 'string' ? c : c.textContent).join('');
    return this._text;
  }
  set textContent(v) {
    this.children = [];
    this._text = String(v ?? '');
  }
  append(...nodes) {
    for (const n of nodes) {
      if (n == null || n === false) continue;
      this.children.push(n);
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this._text = '';
    this.append(...nodes);
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel) {
    const out = [];
    const classes = sel.split(',').map(s => s.trim());
    const match = node => classes.some(c => {
      if (c.startsWith('.')) return node.classList?.contains(c.slice(1));
      if (c.startsWith('#')) return node.id === c.slice(1);
      return node.tagName === c.toUpperCase();
    });
    const walk = node => {
      for (const child of node.children || []) {
        if (child instanceof FakeNode) {
          if (match(child)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  cloneNode() { return new FakeNode(this.tagName); }
  getContext() {
    return new Proxy({}, { get: (_, k) => k === 'measureText' ? () => ({ width: 50 }) : () => {} });
  }
}

function createPopupEnv(initialStore = {}, tabQueryImpl = async () => [], sendMessageImpl = async () => ({ ok: true })) {
  const store = JSON.parse(JSON.stringify(initialStore));
  const byId = new Map();
  const root = new FakeNode('body');
  const getEl = id => {
    if (!byId.has(id)) {
      const el = new FakeNode('div');
      el.id = id;
      byId.set(id, el);
      root.append(el);
    }
    return byId.get(id);
  };
  ['loading', 'noData', 'mainContent', 'noDataTitle', 'noDataHint', 'syncNotice',
    'latestSemTerm', 'latestSemValue', 'latestSemMeta', 'currentGWA', 'overallMeta',
    'latestSemGwa', 'honorStatus', 'honorsNeed', 'gwaStats', 'honorsGwa', 'exportBtn',
    'programSelect', 'refreshBtn', 'gradesList', 'shareGwaBtn', 'simpleCardPanel',
    'simpleCardScope', 'simpleCardShow', 'simpleCardCanvas', 'simpleCardName',
    'whatifQuality', 'whatifNow', 'whatifResults', 'trackInfo', 'subRequired',
    'subTaken', 'substitutionsList', 'wrappedSem', 'wrappedPanel', 'wrappedId',
    'wrappedCard', 'wrappedShow', 'wrappedPhoto', 'wrappedPhotoRemove', 'wrappedName',
    'wrappedAmisHint', 'wrappedExport', 'wrappedProgress', 'wrappedPrev', 'wrappedNext',
  ].forEach(getEl);
  getEl('noData').classList.add('hidden');
  getEl('mainContent').classList.add('hidden');
  const radio = new FakeNode('input');
  radio.name = 'targetHonor';
  radio.value = '1.75';
  radio.checked = true;
  root.append(radio);
  const origQSA = root.querySelectorAll.bind(root);
  root.querySelectorAll = sel => {
    if (sel.includes('targetHonor')) return [radio];
    return origQSA(sel);
  };

  const context = {
    Node: FakeNode,
    Image: class { decode() { return Promise.resolve(); } },
    URL,
    CSS: { escape: s => String(s) },
    setTimeout,
    clearTimeout,
    localStorage: { getItem: () => null, setItem() {} },
    DOMParser: class {
      parseFromString() { return { documentElement: new FakeNode('svg') }; }
    },
    document: {
      documentElement: new FakeNode('html'),
      body: root,
      fonts: { load: async () => [] },
      createElement: tag => new FakeNode(tag),
      importNode: node => node.cloneNode(),
      getElementById: getEl,
      querySelector: sel => root.querySelector(sel),
      querySelectorAll: sel => root.querySelectorAll(sel),
      addEventListener() {},
    },
    chrome: {
      storage: {
        local: {
          get: async keys => {
            if (keys == null) return { ...store };
            if (typeof keys === 'string') return { [keys]: store[keys] };
            if (Array.isArray(keys)) return Object.fromEntries(keys.map(k => [k, store[k]]));
            return { ...store };
          },
          set: async vals => Object.assign(store, vals),
          remove: async key => { delete store[key]; },
        },
      },
      tabs: {
        query: tabQueryImpl,
        sendMessage: sendMessageImpl,
        create: async () => ({}),
      },
      runtime: { sendMessage: async () => ({ ok: true }) },
    },
  };
  context.window = context;
  vm.createContext(context);
  for (const file of ['components.js', 'curriculum.js', 'rules.js', 'requirements.js', 'catalog.js', 'scheduler.js', 'popup.js']) {
    vm.runInContext(readSrc(file), context);
  }
  return { context, store, getEl };
}

(async () => {
  // 1. Static hygiene checks: no innerHTML/outerHTML/insertAdjacentHTML, no uplbtools.me comments, collapsed tools, app links.
  for (const file of ['popup.js', 'components.js', 'room-tba.js', 'amis-planner.js']) {
    assert(!/\.\s*(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(readSrc(file)), `${file} must not use dynamic HTML assignment`);
  }
  assert(!readSrc('popup.css').includes('uplbtools.me'), 'popup.css must not reference uplbtools.me');
  assert(!readSrc('tokens.css').includes('uplbtools.me'), 'tokens.css must not reference uplbtools.me');

  assert(!/\u00b7|&middot;|&#183;/.test(readSrc('popup.js')), 'popup labels must not use interpuncts');
  const html = readSrc('popup.html');
  assert(html.includes('<details class="popup-tools">'), 'old popup tools must stay collapsed by default');
  assert(!html.includes('<details class="popup-tools" open'), 'old popup tools must not be open by default');
  assert(html.includes('id="openTabBtn"'), 'Open GradeSim button must exist');
  for (const hash of ['#grades', '#whatif', '#planner', '#wrapped']) {
    assert(html.includes(`https://gradesim.uplb.tools/?from=extension${hash}`), `direct link for ${hash} must exist`);
  }

  // 2. Compact popup summary: Latest Semester GWA hero (with standing + units) and Overall GWA secondary via rules.js.
  const sampleGrades = {
    student_grades: {
      1251: {
        term: '1st Semester AY 2025-2026',
        values: [
          { id: 1, grade: '2.00', unit_taken: 3, course: { course_code: 'CMSC 11', title: 'Intro' }, grade_term: { term: '1st Semester', ay: '2025-2026' } },
          { id: 2, grade: '2.00', unit_taken: 15, course: { course_code: 'MATH 27', title: 'Calc' }, grade_term: { term: '1st Semester', ay: '2025-2026' } },
        ],
      },
      1252: {
        term: '2nd Semester AY 2025-2026',
        values: [
          { id: 3, grade: '1.25', unit_taken: 15, course: { course_code: 'CMSC 21', title: 'Prog' }, grade_term: { term: '2nd Semester', ay: '2025-2026' } },
          { id: 4, grade: '1.50', unit_taken: 3, course: { course_code: 'CMSC 56', title: 'Discrete' }, grade_term: { term: '2nd Semester', ay: '2025-2026' } },
        ],
      },
    },
  };
  const recentFetchedAt = Date.now() - 5 * 60 * 1000;
  const { context, getEl } = createPopupEnv({ gradesData: sampleGrades, fetchedAt: recentFetchedAt });
  await context.loadGradesData();

  assert.strictEqual(getEl('latestSemTerm').textContent, '2nd Semester AY 2025-2026');
  assert.strictEqual(getEl('latestSemValue').textContent, '1.2917');
  assert(getEl('latestSemMeta').textContent.includes('University Scholar'), 'latest sem hero must show University Scholar');
  assert(getEl('latestSemMeta').textContent.includes('18 units'), 'latest sem hero must show latest sem units');
  assert.strictEqual(getEl('currentGWA').textContent, '1.6458');
  assert(getEl('overallMeta').textContent.includes('36 units'), 'overall secondary must show total units');
  assert(getEl('gwaStats').textContent.includes('Last AMIS read 5 minutes ago.'), 'syncStatus must show recent AMIS read timestamp');

  // 3. Stale capture (> 24h) is flagged without erasing last good capture.
  const staleEnv = createPopupEnv({ gradesData: sampleGrades, fetchedAt: Date.now() - 3 * 24 * 60 * 60 * 1000 });
  await staleEnv.context.loadGradesData();
  assert.strictEqual(staleEnv.getEl('latestSemValue').textContent, '1.2917');
  assert(staleEnv.getEl('gwaStats').textContent.includes('may be outdated'), 'stale capture must be flagged');
  assert(staleEnv.getEl('gwaStats').querySelector('.sync-status').classList.contains('stale'));

  // 4. Empty & error states distinguish signed out, no grades, AMIS failure, and no compatible tab without erasing last good capture.
  const emptyEnv = createPopupEnv({ gradesData: null });
  await emptyEnv.context.loadGradesData();
  assert.strictEqual(emptyEnv.getEl('noDataTitle').textContent, 'No grades yet');
  emptyEnv.context.showSyncError('not-logged-in');
  assert.strictEqual(emptyEnv.getEl('noDataTitle').textContent, 'Signed out of AMIS');
  emptyEnv.context.showSyncError('amis-error');
  assert.strictEqual(emptyEnv.getEl('noDataTitle').textContent, "AMIS couldn't be reached");
  emptyEnv.context.showSyncError('no-tab');
  assert.strictEqual(emptyEnv.getEl('noDataTitle').textContent, 'No AMIS tab open');
  emptyEnv.context.showSyncError('no-grades');
  assert.strictEqual(emptyEnv.getEl('noDataTitle').textContent, 'No grades on AMIS yet');

  // 5. Refresh disables buttons while running and preserves last good capture on error.
  let resolveFetch;
  const refreshEnv = createPopupEnv(
    { gradesData: sampleGrades, fetchedAt: recentFetchedAt },
    async () => [{ id: 42 }],
    () => new Promise(resolve => { resolveFetch = resolve; }),
  );
  await refreshEnv.context.loadGradesData();
  const refreshPromise = refreshEnv.context.refreshGrades();
  await new Promise(resolve => setTimeout(resolve, 0));
  const refreshBtn = refreshEnv.getEl('gwaStats').querySelector('.refresh-btn');
  assert.strictEqual(refreshEnv.getEl('refreshBtn').disabled, true, '#refreshBtn must be disabled while running');
  assert.strictEqual(refreshBtn.disabled, true, '.refresh-btn must be disabled while running');
  resolveFetch({ ok: false, lastError: 'amis-error' });
  await refreshPromise;
  assert.strictEqual(refreshEnv.getEl('refreshBtn').disabled, false, '#refreshBtn must re-enable after refresh');
  assert.strictEqual(refreshBtn.disabled, false, '.refresh-btn must re-enable after refresh');
  assert.strictEqual(refreshEnv.getEl('latestSemValue').textContent, '1.2917', 'failed refresh must keep last good capture');
  assert(refreshEnv.getEl('syncNotice').textContent.includes('Showing your last saved grades'));

  const queried = [];
  const staleTabs = createPopupEnv(
    { gradesData: null }, async () => [{ id: 1 }, { id: 2, active: true }, { id: 3 }],
    async id => {
      queried.push(id);
      if (id === 2) throw new Error('No listener');
      if (id === 1) return undefined;
      return { ok: false, lastError: 'session-changed' };
    },
  );
  await staleTabs.context.loadGradesData();
  await staleTabs.context.refreshGrades();
  assert.deepStrictEqual(queried, [2, 1, 3]);
  assert.strictEqual(staleTabs.getEl('noDataTitle').textContent, 'AMIS account changed');
  const missingReply = createPopupEnv({ gradesData: null }, async () => [{ id: 1 }], async () => undefined);
  await missingReply.context.loadGradesData();
  await missingReply.context.refreshGrades();
  assert.strictEqual(missingReply.getEl('noDataTitle').textContent, 'AMIS tab needs a reload');

  console.log('popup.test.js: semestral hero, rules.js standing, stale capture, error states, refresh lock, and static checks pass');
})().catch(error => { console.error(error); process.exit(1); });
