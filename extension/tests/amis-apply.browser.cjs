/** Run after build.sh chrome with Playwright available. No live accounts or network. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

const room = 'https://room-tba.uplb.tools';
const amis = 'https://amis.uplb.edu.ph';
const extension = path.resolve(__dirname, '../dist/chrome');
const planner = `
  <div data-amis-connect data-term="1253"></div>
  <button data-gradesim-apply-native="true">Apply to AMIS</button>
  <script>
    window.responses = [];
    addEventListener('message', event => {
      if (/AMIS_RESULT|AMIS_STATUS|AUTH_RESULT/.test(event.data?.type)) responses.push(event.data);
    });
    document.querySelector('button').onclick = () => parent.postMessage(window.request,
      parent === window ? location.origin : 'https://amis.uplb.edu.ph');
  </script>`;

// Reversed field order, required-field captions and separate Bookmarked rows.
// The delayed response outlasts the former four-second automatic retry.
const enrollment = `
  <div id="active-enlistment">No Active Enlistment</div>
  <div>
    <label for="course">Course Code *</label><label for="section">Section *</label>
    <input id="section"><input id="course"><button id="filter">Apply Filter</button>
  </div>
  <div id="results"></div>
  <script>
    window.adds = 0;
    document.querySelector('#filter').onclick = () => {
      if (document.querySelector('#course').value !== 'CHEM 32.1' ||
          document.querySelector('#section').value !== 'A-1L') return;
      const row = document.createElement('div');
      row.setAttribute('role', 'row');
      const add = document.createElement('button');
      add.textContent = 'Add';
      row.append('CHEM 32.1 A-1L ', add);
      document.querySelector('#results').replaceChildren(row);
      add.onclick = () => {
        window.adds++;
        setTimeout(() => {
          const rows = ['A', 'A-1L'].map(section => {
            const item = document.createElement('div');
            item.className = 'grid grid-cols-5';
            for (const value of ['CHEM 32.1', section, 'Bookmarked', 'Remove']) {
              const cell = document.createElement(value === 'Remove' ? 'button' : 'span');
              cell.textContent = value;
              item.append(cell);
            }
            return item;
          });
          document.querySelector('#active-enlistment').replaceChildren(...rows);
        }, 5100);
      };
    };
  </script>`;

let held = false;
let existing = '';
let paged = false;
let customEnrollment = '';
const pagedEnrollment = `
  <div id="active-enlistment">No Active Enlistment</div>
  <button id="open">Open Filter/Search</button>
  <div role="dialog" hidden><label>Course Code<input id="course"></label>
    <label>Section<input id="section"></label><button id="filter">Apply Filter</button></div>
  <table><tbody></tbody></table>
  <nav aria-label="Pagination Navigation"></nav>
  <script>
    const panel = document.querySelector('[role=dialog]');
    const body = document.querySelector('tbody');
    const nav = document.querySelector('nav');
    const list = document.querySelector('#active-enlistment');
    window.clicks = [];
    window.pagesRead = [];
    document.querySelector('#open').onclick = () => { panel.hidden = false; };
    document.querySelector('#filter').onclick = () => {
      panel.hidden = true;
      const code = document.querySelector('#course').value;
      function render(n) {
        pagesRead.push([code,n]);
        const econ = code === 'ECON 11';
        const lecture = econ ? (n === 6 ? 'W' : 'B') : 'D';
        const lab = n === 6 ? 'W-3R' : n === 5 ? 'W-3R' : 'B-' + n + 'R';
        body.replaceChildren();
        const row = body.insertRow();
        row.insertCell().textContent = code;
        row.insertCell().textContent = 'Lecture/Main 3 units ' + lecture +
          ' - (08:00 AM - 09:00 AM) Faculty: TBA Location: CAS 108 W ' +
          (econ ? 'Lab/Recit ' + lab + ' - (02:00 PM - 03:00 PM) Faculty: TBA W' : '');
        const add = document.createElement('a');
        add.textContent = 'Add';
        add.href = '#active-enlistment';
        row.insertCell().append(add);
        add.onclick = () => {
          clicks.push([code, lecture, econ ? lab : '', list.children.length]);
          setTimeout(() => {
            if (!list.children.length) list.textContent = '';
            const item = document.createElement('div');
            const remove = document.createElement('button');
            remove.textContent = 'Remove';
            item.append(code + ' - ' + lecture + (econ ? ' / ' + lab : '') + ' Bookmarked ',remove);
            list.append(item);
          }, econ ? 800 : 80);
        };
        nav.replaceChildren();
        for (let i=1; i <= (econ ? 6 : 1); i++) {
          const link = document.createElement('a');
          link.textContent = i;
          link.setAttribute('aria-label',(n === i ? 'Current page, ' : '') + 'Page ' + i);
          link.onclick = () => setTimeout(() => render(i), 20);
          nav.append(link);
        }
      }
      setTimeout(() => render(1), 20);
    };
  </script>`;
async function fixture(route) {
  const url = new URL(route.request().url());
  if (url.origin === room) return route.fulfill({ contentType: 'text/html', body: planner });
  if (url.origin === amis) {
    const contents = held ? enrollment.replace('No Active Enlistment',
      '<div class="grid grid-cols-5"><span>PI 10</span><span>A</span><span>Enlisted</span>' +
      '<button onclick="window.removed=true">Remove</button></div>')
      : existing ? enrollment.replace('No Active Enlistment', existing) : enrollment;
    return route.fulfill({
      contentType: 'text/html',
      body: url.pathname === '/student/enrollment' ? customEnrollment || (paged ? pagedEnrollment : contents) : '<body>AMIS test home</body>',
    });
  }
  if (url.hostname === 'api-amis.uplb.edu.ph') return route.fulfill({
    json: { activeTerm: { term_id: 1253 }, classes: { data: [], last_page: 1 } },
    headers: {
      'access-control-allow-origin': amis,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'authorization,x-session-id',
    },
  });
  return route.abort();
}

async function send(frame, id, term = 1253, courses) {
  await frame.evaluate(({ id, term, courses }) => {
    window.request = {
      type: 'ROOM_TBA_APPLY_AMIS', requestId: id, runId: id,
      payload: { term, courses: courses || [{
        courseCode: 'CHEM 32.1', lectureSection: 'A', childSection: 'A-1L', sections: ['A', 'A-1L'],
      }] },
    };
  }, { id, term, courses });
  await frame.locator('[data-gradesim-apply-native]').click();
}

async function result(frame, id) {
  const reply = await frame.waitForFunction(id => window.responses.find(message =>
    message.type === 'ROOM_TBA_APPLY_AMIS_RESULT' && message.requestId === id), id);
  return reply.jsonValue();
}

// Read the actual accessible content, including the extension's closed
// shadow root. Checking the URL alone misses a broken login reminder.
async function expectLoginReminder(page, visible) {
  const client = await page.context().newCDPSession(page);
  try {
    const deadline = Date.now() + 5000;
    do {
      const { nodes } = await client.send('Accessibility.getFullAXTree');
      const names = nodes.map(node => node.name?.value).join(' ');
      if (names.includes('Sign in to AMIS first') === visible) {
        if (visible) assert.match(names, /Use your UPmail account.*return to Room TBA/);
        return;
      }
      await page.waitForTimeout(60);
    } while (Date.now() < deadline);
    assert.fail('Expected AMIS sign-in reminder visible = ' + visible);
  } finally {
    await client.detach();
  }
}

async function run(protectedCase) {
  const ctx = await chromium.launchPersistentContext('', {
    executablePath: process.env.CHROMIUM_PATH,
    channel: process.env.CHROMIUM_PATH ? undefined : 'chromium',
    headless: true,
    args: ['--headless=new', '--disable-extensions-except=' + extension,
      '--load-extension=' + extension, '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  try {
    ctx.setDefaultTimeout(20000);
    await ctx.route('**/*', fixture);
    await ctx.addInitScript(() => {
      if (location.hostname === 'amis.uplb.edu.ph' && location.pathname.startsWith('/student/')) localStorage.setItem('auth._token.local', 'test-only');
    });
    const page = await ctx.newPage();
    await page.goto(room + '/planner');
    await page.waitForSelector('html[data-gradesim-apply-version="1"]');
    await page.evaluate(() => window.postMessage({ type: 'ROOM_TBA_AMIS_AUTH_CHECK', requestId: 'offline' }, location.origin));
    await page.waitForFunction(() => window.responses.some(m => m.requestId === 'offline' && !m.loggedIn));

    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    // No login tab on a passive probe. A user click focuses a new tab and
    // subsequent clicks return there without creating another or applying.
    const count = ctx.pages().length;
    const loginCheck = async id => {
      await page.bringToFront();
      await page.evaluate(id => {
        window.request = { type: 'ROOM_TBA_AMIS_AUTH_CHECK', requestId: id, openLogin: true };
      }, id);
      await page.locator('[data-gradesim-apply-native]').click();
      await page.waitForFunction(id => window.responses.some(m =>
        m.requestId === id && m.code === 'LOGIN_OPENED'), id);
    };
    const [login] = await Promise.all([ctx.waitForEvent('page'), loginCheck('first-login')]);
    await login.waitForURL(amis + '/');
    await expectLoginReminder(login, true);
    await login.goto(amis + '/auth/login?next=planner');
    await expectLoginReminder(login, true);
    const unrelated = await ctx.newPage();
    await unrelated.goto(amis + '/auth/login');
    await unrelated.waitForLoadState('networkidle');
    await expectLoginReminder(unrelated, false);
    await unrelated.close();
    await loginCheck('repeat-login');
    assert.equal(ctx.pages().length, count + 1);
    assert.equal(await worker.evaluate(async () =>
      (await chrome.tabs.query({ active: true, currentWindow: true }))[0].url), amis + '/auth/login?next=planner');
    assert.equal(await worker.evaluate(async () =>
      Boolean((await chrome.storage.local.get('amisApplySchedule')).amisApplySchedule)), false);
    await login.evaluate(() => localStorage.setItem('auth._token.local', 'test-only'));
    await page.bringToFront();
    await page.waitForSelector('html[data-gradesim-auth-status="authenticated"]');
    await expectLoginReminder(login, false);
    await login.close();
    paged = true;
    const session = await ctx.newPage();
    await session.goto(amis + '/student/home');
    const plan = [
      { courseCode: 'PHLO 150', lectureSection: 'D', sections: ['D'] },
      { courseCode: 'ECON 11', lectureSection: 'W', childSection: 'W-3R', sections: ['W','W-3R'] },
    ];
    const checkSchedule = async (id, courses, html) => {
      customEnrollment = html;
      await send(page, id, 1253, courses);
      const reply = await result(page, id);
      const tab = ctx.pages().at(-1);
      const clicks = await tab.evaluate(() => window.clicks || []);
      await tab.close();
      customEnrollment = '';
      return { reply, clicks };
    };
    // A positive detection locks this profile for good. Each protected
    // scenario needs its own context, separate from bookmark tests.
    if (protectedCase) {
      if (protectedCase === 'no-action') {
        const mixed = await checkSchedule('held-without-action', [plan[0]], `
          <div id="active-enlistment">
            <div><button>PHLO 150 - D</button>Bookmarked<button>Remove</button></div>
            <div><button>HK 12 - X</button><span>Enrolled</span></div>
          </div>`);
        assert.match(mixed.reply.error, /enlisted courses/);
      } else if (protectedCase === 'mid-removal') {
        const interrupted = await checkSchedule('new-enlistment', [plan[0]], `
          <div id="active-enlistment">
            <div><button>OLD 1 - A</button>Bookmarked<button class="remove">Remove</button></div>
            <div><button>OLD 2 - B</button>Bookmarked<button class="remove">Remove</button></div>
            <template><div class="grid"><button>TEST 3 - C</button><span>Enlisted</span><button id="cancel">Cancel</button></div></template>
          </div>
          <script>
            window.clicks = [];
            const enlisted = document.querySelector('template').content;
            enlisted.querySelector('#cancel').onclick = () => clicks.push('cancel');
            for (const button of document.querySelectorAll('.remove')) {
              button.onclick = () => {
                clicks.push('remove');
                button.parentElement.remove();
                document.querySelector('#active-enlistment').append(enlisted);
              };
            }
          </script>`);
        assert.deepEqual(interrupted.clicks, ['remove']);
        assert.match(interrupted.reply.error, /enlisted courses/);
      } else {
        paged = false;
        held = true;
        await send(page, 'held-course');
        assert.match((await result(page, 'held-course')).error, /enlisted courses/);
        assert.equal(await ctx.pages().at(-1).evaluate(() => Boolean(window.removed || window.adds)), false);
        held = false;
      }
      await page.waitForSelector('html[data-gradesim-enrollment-locked] button:disabled');
      console.log('Protected enrollment passed:', protectedCase);
      return;
    }
    // Resume a real runner just before the deadline. A healthy tab heartbeat
    // alone cannot keep a hung enrollment page alive or allow a late click.
    const stalled = await ctx.newPage();
    await stalled.goto(amis + '/student/home?test=deadline');
    customEnrollment = '<h2>Active Enlistment</h2><section id="active-enlistment">Loading</section>';
    await worker.evaluate(async () => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find(tab => tab.url?.endsWith('/student/home?test=deadline'));
      const now = Date.now();
      await chrome.storage.local.set({ amisApplySchedule: {
        requestId: 'deadline', runnerTabId: tab.id, active: true, status: 'adding',
        startedAt: now - 297000, updatedAt: now, term: 1253,
        courses: [{ courseCode: 'TEST 1', sections: ['A'] }],
      } });
    });
    await stalled.goto(amis + '/student/enrollment');
    const outcome = await worker.evaluate(async () => {
      for (let i = 0; i < 100; i++) {
        const { amisApplySchedule: state } = await chrome.storage.local.get('amisApplySchedule');
        if (!state?.active) return state;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return null;
    });
    assert.equal(outcome?.code, 'APPLY_TIMEOUT');
    assert.equal(outcome.active, false);
    assert.equal(await stalled.evaluate(() => !!window.removed || !!window.adds), false);
    await stalled.close();
    customEnrollment = '';
    console.log('Stalled runner stopped by its original deadline');
    const numeric = await checkSchedule('numeric-section', [
      { courseCode: 'MATH 10', lectureSection: '3', sections: ['3'] },
    ], `
      <div id="active-enlistment">
        <div><button>MATH 10 - 2 <span>3 units</span></button>Bookmarked<button id="remove">Remove</button></div>
      </div>
      <table><tr><td>MATH 10</td><td>3</td><td><button id="add">Add</button></td></tr></table>
      <script>
        window.clicks = [];
        const list = document.querySelector('#active-enlistment');
        const row = list.firstElementChild;
        document.querySelector('#remove').onclick = () => { clicks.push('remove'); list.textContent = 'No Active Enlistment'; };
        document.querySelector('#add').onclick = () => {
          clicks.push('add');
          row.firstElementChild.textContent = 'MATH 10 - 3 3 units';
          list.replaceChildren(row);
        };
      </script>`);
    assert.equal(numeric.reply.ok, true, numeric.reply.error);
    assert.deepEqual(numeric.clicks, ['remove','add'], 'unit counts cannot stand in for a numeric section');
    const differentTerm = await checkSchedule('displayed-term', [plan[0]], `
      <div id="vs1__combobox">1252 - Second Semester</div>
      <div id="active-enlistment">
        <div><button>PI 10 - A</button>Bookmarked<button onclick="window.clicks=['removed']">Remove</button></div>
      </div>`);
    assert.match(differentTerm.reply.error, /different term/);
    assert.deepEqual(differentTerm.clicks, []);
    // Simulate navigation before the first Add is acknowledged. The new page
    // should wait for the delayed result, never pressing that Add twice.
    const resumed = await checkSchedule('reloaded-after-add', [plan[0]], `
      <div id="active-enlistment">No Active Enlistment</div>
      <div role="row">PHLO 150 D <button id="add">Add</button></div>
      <script>
        window.clicks = JSON.parse(sessionStorage.getItem('clicks') || '[]');
        document.querySelector('#add').onclick = () => {
          clicks.push('add');
          sessionStorage.setItem('clicks', JSON.stringify(clicks));
          if (clicks.length === 1) location.reload();
        };
        if (clicks.length) setTimeout(() => {
          const row = document.createElement('div');
          const remove = document.createElement('button');
          remove.textContent = 'Remove';
          row.append('PHLO 150 - D Bookmarked', remove);
          document.querySelector('#active-enlistment').replaceChildren(row);
        }, 350);
      </script>`);
    assert.equal(resumed.reply.ok, true, resumed.reply.error);
    assert.deepEqual(resumed.clicks, ['add']);
    const compact = await checkSchedule('wrong-lecture', [plan[1]], `
      <div id="active-enlistment">No Active Enlistment</div>
      <div role="row">ECON 11 B / W-3R <button onclick="clicks.push('wrong')">Add</button></div>
      <div role="row">ECON 11 W / W-3R <button id="right">Add</button></div>
      <script>
        window.clicks = [];
        document.querySelector('#right').onclick = () => {
          clicks.push('right');
          const row = document.createElement('div');
          const remove = document.createElement('button');
          remove.textContent = 'Remove';
          row.append('ECON 11 W / W-3R Bookmarked', remove);
          document.querySelector('#active-enlistment').replaceChildren(row);
        };
      </script>`);
    assert.equal(compact.reply.ok, true, compact.reply.error);
    assert.deepEqual(compact.clicks, ['right']);
    await send(page, 'later-page', 1253, plan);
    const laterPage = await result(page, 'later-page');
    assert.equal(laterPage.ok, true, laterPage.error);
    const search = ctx.pages().at(-1);
    assert.deepEqual(await search.evaluate(() => window.clicks), [
      ['ECON 11','W','W-3R',0], ['PHLO 150','D','',0],
    ], 'only the exact pair is clicked and the next Add overlaps the first confirmation');
    assert.equal(await search.getByText(/Bookmarked/).count(), 2);
    await search.close();
    const missing = { ...plan[1], childSection: 'W-5R', sections: ['W','W-5R'] };
    await send(page, 'missing-recitation', 1253, [plan[0],missing]);
    const partial = await result(page, 'missing-recitation');
    assert.equal(partial.ok, false);
    assert.equal(partial.status, 'partial');
    assert.equal(partial.failedItems[0].section, 'W / W-5R');
    assert.match(partial.error, /ECON 11.*W-5R/);
    assert.deepEqual(await ctx.pages().at(-1).evaluate(() => window.clicks), [['PHLO 150','D','',0]]);
    await ctx.pages().at(-1).close();
    await session.close();
    paged = false;
    await worker.evaluate(() => chrome.storage.local.set({ amisPlannerTab: 'room-tba' }));
    const host = await ctx.newPage();
    await host.goto(amis + '/student/home');
    // The launch control is inside a closed shadow root, fixed to the bottom right.
    const { width, height } = host.viewportSize();
    const frameReady = host.waitForEvent('framenavigated', { predicate: f => f.url().startsWith(room + '/') });
    await host.mouse.click(width - 100, height - 50);
    const embedded = await frameReady;
    await embedded.waitForSelector('html[data-gradesim-apply-version="1"]');
    await send(embedded, 'embedded');
    assert.equal((await result(embedded, 'embedded')).ok, true);
    assert.equal(host.url(), amis + '/student/home');
    const runner = ctx.pages().find(p => p.url() === amis + '/student/enrollment');
    assert.equal(await runner.evaluate(() => window.adds), 1);

    await send(embedded, 'wrong-term', 1252);
    assert.match((await result(embedded, 'wrong-term')).error, /term/);
    assert.equal(await ctx.pages().at(-1).evaluate(() => window.adds), 0);
    // AMIS renders a disabled Enlist All before the first bookmark arrives.
    // The course/section labels are buttons, including the associated class.
    existing = `<button disabled>Enlist All</button><div>Class</div><div>Status/Action</div>
      <script>
        setTimeout(() => {
          document.getElementById('active-enlistment').insertAdjacentHTML('beforeend',
            '<div class="grid grid-cols-5"><button>CHEM 32.1 - A</button>' +
            '<button>CHEM 32.1 - A-1L <span>3 units</span></button>' +
            '<span>Bookmarked</span><button disabled>Enlist</button>' +
            '<button onclick="window.removed=true">Remove</button></div>');
        }, 800);
      </script>`;
    await send(page, 'header-before-rows');
    const delayed = await result(page, 'header-before-rows');
    assert.equal(delayed.ok, true, delayed.error);
    assert.equal(await ctx.pages().at(-1).evaluate(() => Boolean(window.removed || window.adds)), false);
    // AMIS includes unselected sections in textContent. Only the two selected
    // options should be kept, even when another lab shares the lecture.
    existing = `<div class="grid grid-cols-5">
      <select><option>CHEM 32.1 - A</option></select>
      <select><option>CHEM 32.1 - A-2L</option><option selected>CHEM 32.1 - A-1L</option></select>
      <span>Bookmarked</span>
      <button onclick="window.removed=true;this.parentNode.remove()">Remove</button></div>`;
    await send(page, 'already-matched');
    assert.equal((await result(page, 'already-matched')).ok, true);
    assert.equal(await ctx.pages().at(-1).evaluate(() => Boolean(window.removed || window.adds)), false);
    // The column header is adjacent to the empty-state block in AMIS.
    existing = '<button disabled>Enlist All</button><div>Status/Action</div><div>' +
      existing.replace(' selected', '').replace('this.parentNode.remove()',
        "this.parentNode.parentNode.textContent='No Active Enlistment'") + '</div>';
    await send(page, 'wrong-lab');
    assert.equal((await result(page, 'wrong-lab')).ok, true);
    assert.deepEqual(await ctx.pages().at(-1).evaluate(() => [window.removed, window.adds]), [true, 1]);
    existing = '';
    await send(page, 'standalone');
    await page.waitForFunction(() => window.responses.some(m => m.requestId === 'standalone' && m.status === 'adding'));
    await ctx.pages().at(-1).close();
    assert.match((await result(page, 'standalone')).error, /closed/);
    // AMIS may send the runner straight to login even if its expired
    // credential is still present in storage after a successful preflight.
    let expired = false;
    await ctx.route(amis + '/student/enrollment', route => {
      expired = true;
      return route.fulfill({ status: 302, headers: { location: amis + '/auth/login' } });
    });
    await ctx.route('https://api-amis.uplb.edu.ph/**', route => expired
      ? route.fulfill({ status: 401, headers: {
        'access-control-allow-origin': amis, 'access-control-allow-credentials': 'true',
      } }) : route.fallback());
    await send(page, 'expired-runner');
    const interrupted = await result(page, 'expired-runner');
    assert.equal(interrupted.code, 'LOGIN_OPENED');
    const redirected = ctx.pages().at(-1);
    await expectLoginReminder(redirected, true);
    assert.equal(await worker.evaluate(async () =>
      (await chrome.storage.local.get('amisApplySchedule')).amisApplySchedule.active), false);
    const beforeRetry = ctx.pages().length;
    await loginCheck('reuse-interrupted');
    assert.equal(ctx.pages().length, beforeRetry);
    await expectLoginReminder(redirected, true);
    console.log('AMIS pagination, exact pairs, overlapping Add, partial schedule, login and tab reuse, delayed Add, term mismatch, held course, exact match, wrong lab and closed tab passed.');
  } finally {
    await ctx.close();
  }
}

run('no-action').then(() => run('remove')).then(() => run('mid-removal')).then(() => run()).catch(error => { console.error(error); process.exitCode = 1; });
