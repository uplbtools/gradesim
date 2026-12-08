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

  let backupBlob;
  const buttons = {};
  const backupContext = vm.createContext({
    Blob, URL: { createObjectURL: blob => { backupBlob = blob; return 'blob:test'; }, revokeObjectURL() {} },
    document: { addEventListener() {}, getElementById: id => buttons[id] ||= { addEventListener(event, callback) { this[event] = callback; } } },
    chrome: { storage: { local: { get: async () => ({ gradesData: { student_grades: {} }, amisInstructors: { names } }) } } },
    h: () => ({ click() {} }),
  });
  for (const file of ['curriculum', 'requirements', 'popup']) vm.runInContext(source(file), backupContext);
  backupContext.wireBackup();
  await buttons.exportBtn.click();
  const backup = JSON.parse(await backupBlob.text());
  assert.deepStrictEqual(backup.gradesData, { student_grades: {} });
  assert.strictEqual(backup.amisInstructors, undefined);
  console.log('amis-planner.test.js: extraction, pagination, hidden faculty, account changes and failure handling pass');
})().catch(error => { console.error(error); process.exit(1); });
