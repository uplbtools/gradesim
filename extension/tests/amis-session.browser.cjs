// Built Chrome extension, fresh profile, simulated AMIS only. Run with Playwright.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

const extension = path.resolve(__dirname, '../dist/chrome');
const amis = 'https://amis.uplb.edu.ph';
const room = 'https://room-tba.uplb.tools';
const tokenKey = 'auth._token.local';
const planner = `
  <div data-amis-refresh data-term="1253"></div>
  <button data-gradesim-apply-native="true" onclick="postMessage(request, location.origin)">Apply to AMIS</button>
  <script>
    window.replies = [];
    addEventListener('message', e => {
      if (e.data?.type?.endsWith('_RESULT')) replies.push(e.data);
    });
  </script>`;
const bookmark = code => '<div><button>' + code + ' - A</button>Bookmarked<button class="remove">Remove</button></div>';
const match = '<div id="active-enlistment">' + bookmark('TEST 1') + '</div>';

async function main() {
  const ctx = await chromium.launchPersistentContext('', {
    executablePath: process.env.CHROMIUM_PATH,
    channel: process.env.CHROMIUM_PATH ? undefined : 'chromium',
    headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-extensions-except=' + extension,
      '--load-extension=' + extension],
  });
  ctx.setDefaultTimeout(7500);
  let enrollment = match;
  let enrollmentLoads = 0;
  let status = 200;
  let grades = {};
  let holdProbe;
  let scheduleCalls = 0;
  let checks = 0;
  const clicks = [];
  try {
    await ctx.exposeFunction('recordClick', label => clicks.push(label));
    await ctx.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.protocol === 'chrome-extension:') return route.continue();
      if (url.origin === room) return route.fulfill({ contentType: 'text/html', body: planner });
      if (url.origin === amis) {
        const runner = url.pathname === '/student/enrollment';
        if (runner) enrollmentLoads++;
        return route.fulfill({ contentType: 'text/html', body: runner ? enrollment : '<body>AMIS</body>' });
      }
      if (url.hostname !== 'api-amis.uplb.edu.ph') return route.abort();
      const probe = url.pathname.includes('/scheduled-features/') && route.request().method() === 'GET';
      if (probe) {
        scheduleCalls++;
        if (holdProbe) await holdProbe();
      }
      return route.fulfill({
        status: probe ? status : 200,
        headers: {
          'access-control-allow-origin': amis, 'access-control-allow-credentials': 'true',
          'access-control-allow-headers': 'authorization,x-session-id',
        },
        json: { activeTerm: { term_id: 1253 }, classes: { data: [], last_page: 1 }, student_grades: grades },
      });
    });
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    const page = ctx.pages()[0];
    await page.goto(room + '/planner');
    await page.waitForSelector('html[data-gradesim-apply-version][data-gradesim-connected]');
    const setToken = (tab, value) => tab.evaluate(([key, value]) => {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }, [tokenKey, value]);
    async function request(id, apply = false) {
      await page.bringToFront();
      await page.evaluate(({ id, apply }) => {
        window.request = apply ? {
          type: 'ROOM_TBA_APPLY_AMIS', requestId: id, runId: id,
          payload: { term: 1253, courses: [{ courseCode: 'TEST 1', lectureSection: 'A', sections: ['A'] }] },
        } : { type: 'ROOM_TBA_AMIS_AUTH_CHECK', requestId: id };
      }, { id, apply });
      await page.locator('button[data-gradesim-apply-native]').click();
      const response = await page.waitForFunction(id => replies.find(item => item.requestId === id), id);
      return response.jsonValue();
    }
    async function settled() {
      const store = await worker.evaluate(() => chrome.storage.local.get(null));
      assert.ok(!store.amisApplySchedule?.active, 'Apply must stop');
      assert.ok(!store.amisApplyHeartbeat, 'no stale heartbeat');
      assert.doesNotMatch(JSON.stringify(store), /synthetic-user-|synthetic-session-/);
      const replies = await page.evaluate(() => window.replies);
      assert.doesNotMatch(JSON.stringify(replies), /synthetic-user-|synthetic-session-/);
    }
    function pass(name) { console.log('PASS', ++checks, name); }

    const client = await ctx.newCDPSession(page);
    const { nodes } = await client.send('Accessibility.getFullAXTree');
    await client.detach();
    const buttons = nodes.filter(n => n.role?.value === 'button').map(n => n.name?.value);
    assert.deepEqual(buttons, ['Refresh classes from AMIS', 'Apply to AMIS']);
    pass('one native Apply beside a refresh-only GradeSim toolbar');

    assert.equal((await request('no-tab')).status, 'not_logged_in');
    assert.equal(ctx.pages().length, 1);
    pass('passive check with no AMIS tab');
    const [home, first] = await Promise.all([ctx.waitForEvent('page'), request('logged-out', true)]);
    assert.equal(first.code, 'LOGIN_OPENED');
    await home.waitForURL(amis + '/');
    assert.equal((await request('retry', true)).code, 'LOGIN_OPENED');
    assert.equal(ctx.pages().length, 2);
    assert.equal(enrollmentLoads, 0);
    pass('logged out, explicit retry reuses sign-in tab');
    const signIn = () => setToken(home, 'synthetic-user-one');
    await signIn();
    assert.equal((await request('signed-in')).status, 'authenticated');
    assert.equal(enrollmentLoads, 0);
    pass('login alone never starts Apply');
    await home.bringToFront();
    await setToken(home, 'false');
    await page.bringToFront();
    await page.waitForSelector('html[data-gradesim-auth-status="not_logged_in"]');
    await home.bringToFront();
    await signIn();
    await page.bringToFront();
    await page.waitForSelector('html[data-gradesim-auth-status="authenticated"]');
    assert.equal(ctx.pages().length, 2);
    assert.equal(enrollmentLoads, 0);
    pass('tab activation after logout and a second login refreshes the planner');
    for (status of [401, 403]) {
      const [login, result] = await Promise.all([ctx.waitForEvent('page'), request('expired-' + status, true)]);
      assert.equal(result.code, 'LOGIN_OPENED');
      assert.equal(enrollmentLoads, 0);
      await login.close();
      pass('expired credential, HTTP ' + status);
    }
    status = 503;
    const down = await request('unavailable', true);
    assert.equal(down.code, 'AMIS_AUTH_UNAVAILABLE');
    assert.equal(down.loggedOut, false);
    assert.equal(ctx.pages().length, 2);
    pass('server unavailable is not logout');
    status = 200;
    holdProbe = async () => {
      holdProbe = null;
      await new Promise(resolve => setTimeout(resolve, 4400));
    };
    assert.equal((await request('timeout', true)).code, 'AMIS_AUTH_UNAVAILABLE');
    assert.equal(enrollmentLoads, 0);
    pass('slow login verification fails without opening a runner');
    assert.equal((await request('recovered', true)).ok, true);
    await ctx.pages().at(-1).close();
    await settled();
    pass('existing bookmark after recovery');

    for (const [id, change, code] of [
      ['logout', "localStorage.setItem('auth._token.local', 'false')", 'LOGIN_OPENED'],
      ['switch', "localStorage.setItem('auth._token.local', 'synthetic-user-two')", 'AMIS_SESSION_CHANGED'],
      ['session', "localStorage.setItem('x-session-id', 'synthetic-session-two')", 'AMIS_SESSION_CHANGED'],
      ['redirect', "history.replaceState({}, '', '/auth/login')", 'LOGIN_OPENED'],
    ]) {
      clicks.length = 0;
      enrollment = '<div id="active-enlistment">' + bookmark('OLD 1') + bookmark('OLD 2') + bookmark('TEST 1') +
        '</div><script>for (const button of document.querySelectorAll(".remove")) button.onclick = () => {' +
        'recordClick(button.parentElement.firstElementChild.textContent); button.parentElement.remove();' + change +
        '};</script>';
      const result = await request(id, true);
      assert.deepEqual(clicks, ['OLD 1 - A'], id + ': another removal after the session changed');
      assert.equal(result.code, code);
      await settled();
      await ctx.pages().at(-1).close();
      await signIn();
      await home.evaluate(() => localStorage.removeItem('x-session-id'));
      pass(id + ' between two removals');
    }

    enrollment = '<script>localStorage.setItem("auth._token.local", "synthetic-user-two")</script>' + match;
    assert.equal((await request('runner-swap', true)).code, 'AMIS_SESSION_CHANGED');
    await ctx.pages().at(-1).close();
    await signIn();
    pass('account changed between confirmation and runner load');

    clicks.length = 0;
    enrollment = '<div id="active-enlistment">No Active Enlistment</div>' +
      '<table><tr><td>TEST 1</td><td>A</td><td><button id="add">Add</button></td></tr></table>' +
      '<script>document.getElementById("add").onclick = () => {' +
      'recordClick("add"); localStorage.removeItem("auth._token.local");' +
      'const dialog = document.createElement("div"); dialog.setAttribute("role", "dialog");' +
      'const confirm = document.createElement("button"); confirm.textContent = "Confirm";' +
      'confirm.onclick = () => recordClick("confirm"); dialog.append("Add class?", confirm); document.body.append(dialog);' +
      '};</script>';
    assert.equal((await request('logout-add', true)).code, 'LOGIN_OPENED');
    assert.deepEqual(clicks, ['add'], 'no confirmation click after logout');
    await settled();
    await ctx.pages().at(-1).close();
    await signIn();
    pass('logout before Add confirmation');

    enrollment = '<body>Loading enrollment</body>';
    const waiting = request('waiting', true);
    await worker.evaluate(async () => {
      for (let i = 0; i < 100; i++) {
        if ((await chrome.storage.local.get('amisApplyHeartbeat')).amisApplyHeartbeat?.requestId === 'waiting') return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw Error('No heartbeat');
    });
    await setToken(home, null);
    assert.equal((await waiting).code, 'LOGIN_OPENED');
    await settled();
    await ctx.pages().at(-1).close();
    pass('logout in another tab while waiting for enrollment');
    await signIn();
    const prior = enrollmentLoads;
    await request('stable');
    holdProbe = async () => {
      holdProbe = null;
      await setToken(home, null);
    };
    assert.equal((await request('stale-response')).status, 'not_logged_in');
    assert.equal(enrollmentLoads, prior);
    pass('late successful login response after logout');

    const before = scheduleCalls;
    for (const token of ['false', 'null', 'undefined', '  ', 'Bearer false']) {
      await setToken(home, token);
      assert.equal((await request('invalid-' + checks)).status, 'not_logged_in');
      pass('missing credential ' + JSON.stringify(token));
    }
    assert.equal(scheduleCalls, before);
    await settled();

    const popup = await ctx.newPage();
    await popup.goto(new URL('popup.html', worker.url()).href);
    await popup.locator('#refreshBtn').click();
    await popup.getByText('Signed out of AMIS', { exact: true }).waitFor();
    pass('popup refresh while signed out');
    grades = { 1253: { term: '1st Semester AY 2025-2026', values: [
      { id: 1, grade: '1.25', unit_taken: 3, course: { course_code: 'CMSC 11', title: 'Intro' },
        grade_term: { term: '1st Semester', ay: '2025-2026' } },
    ] } };
    await signIn();
    await popup.locator('#refreshBtn').click();
    const gwa = popup.locator('#currentGWA');
    await gwa.filter({ hasText: '1.2500' }).waitFor();
    pass('popup refresh after login computes GWA');
    await setToken(home, null);
    await popup.locator('.refresh-btn').first().click();
    await popup.locator('#syncNotice').filter({ hasText: 'Signed out of AMIS' }).waitFor();
    assert.equal(await gwa.textContent(), '1.2500');
    pass('failed refresh leaves the last successful GWA intact');
    await worker.evaluate(() => chrome.storage.local.set({
      amisInstructors: { term: '1253', names: {}, classes: [] },
      amisClassMeta: { term: '1253', count: 1 },
    }));
    await home.reload();
    await home.waitForFunction(() => !localStorage.getItem('auth._token.local'));
    await worker.evaluate(async () => {
      for (let i = 0; i < 100; i++) {
        if (!(await chrome.storage.local.get('amisInstructors')).amisInstructors) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw Error('Class cache survived logout');
    });
    pass('logout on a new document clears the previous class cache');
  } finally {
    await ctx.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
