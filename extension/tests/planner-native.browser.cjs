// Run with a local Room TBA dev server on port 4321 and a built Chrome extension.
// Requests to AMIS are intercepted in a temporary profile. No live enrollment.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const ext = path.resolve(__dirname, '../dist/chrome');
const room = 'https://room-tba.uplb.tools';
const local = 'http://localhost:4321';
const amis = 'https://amis.uplb.edu.ph';
const second = process.argv.includes('--second');
const sections = Array.from({ length: 10 }, (_, i) => ({
  courseCode: 'TEST ' + (101 + i),
  section: 'D',
  type: 'LEC',
  courseTitle: 'Test course ' + i,
  roomCode: null,
  schedule: [
    (i < 5 ? 'M' : 'T') +
      ' ' +
      String(7 + (i % 5)).padStart(2, '0') +
      ':00AM-' +
      String(7 + (i % 5)).padStart(2, '0') +
      ':45AM',
  ],
}));

const enrollment = `
  <div id="active-enlistment">No Active Enlistment</div>
  <label>Course Code<input id="course"></label><label>Section<input id="section"></label>
  <button id="filter">Apply Filter</button>
  <table><tbody></tbody></table>
  <script>
    window.adds = [];
    const list = document.querySelector('#active-enlistment');
    const results = document.querySelector('tbody');
    document.querySelector('#filter').onclick = () => {
      const code = document.querySelector('#course').value;
      const section = document.querySelector('#section').value;
      results.replaceChildren();
      const row = results.insertRow();
      row.insertCell().textContent = code;
      row.insertCell().textContent = 'Lecture/Main 3 units ' + section + ' - (08:00 AM - 09:00 AM)';
      const add = document.createElement('button');
      add.textContent = 'Add';
      row.insertCell().append(add);
      add.onclick = () => {
        adds.push(code + ' ' + section);
        setTimeout(() => {
          if (!list.children.length) list.textContent = '';
          const item = document.createElement('div');
          const remove = document.createElement('button');
          remove.textContent = 'Remove';
          remove.onclick = () => adds.push('unexpected removal');
          item.append(code + ' - ' + section + ' Bookmarked ', remove);
          list.append(item);
        }, 80);
      };
    };
  </script>`;

async function main() {
  const ctx = await chromium.launchPersistentContext('', {
    executablePath: process.env.CHROMIUM_PATH,
    channel: process.env.CHROMIUM_PATH ? undefined : 'chromium',
    headless: !second,
    viewport: null,
    args: [
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
      '--window-position=1960,40',
      '--window-size=1540,920',
      '--disable-extensions-except=' + ext,
      '--load-extension=' + ext,
    ],
  });
  let which = 'setup';
  let stall = false;
  try {
    ctx.setDefaultTimeout(30000);
    await ctx.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.origin === room) {
        // Keep the synthetic subjects independent of the local catalog.
        if (u.pathname === '/api/classes') return route.abort();
        const response = await ctx.request.get(local + u.pathname + u.search, { maxRedirects: 0 });
        return route.fulfill({ response });
      }
      if (u.origin === amis)
        return route.fulfill({
          contentType: 'text/html',
          body:
            u.pathname === '/student/enrollment'
              ? stall
                ? '<div id="active-enlistment">Loading</div><script>window.clicks=0; document.addEventListener("click",()=>clicks++);</script>'
                : enrollment
              : '<main>Simulated student home</main>',
        });
      if (u.hostname === 'api-amis.uplb.edu.ph')
        return route.fulfill({
          json: { activeTerm: { term_id: 1262 }, classes: { data: [], last_page: 1 } },
          headers: {
            'access-control-allow-origin': amis,
            'access-control-allow-credentials': 'true',
            'access-control-allow-headers': 'authorization,x-session-id',
          },
        });
      return route.abort();
    });
    await ctx.addInitScript(
      ({ room, amis, sections }) => {
        if (location.origin === amis) localStorage.setItem('auth._token.local', 'test-only');
        if (location.origin !== room) return;
        const plan = { id: 'test-plan', label: '10 test classes', termId: 1262, sections };
        localStorage.setItem(
          'room-tba-planner',
          JSON.stringify({ v: 1, plans: [plan], activePlanIdByTerm: { 1262: plan.id } }),
        );
      },
      { room, amis, sections },
    );
    const host = ctx.pages()[0];
    const worker = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
    await worker.evaluate(() => chrome.storage.local.set({ amisPlannerTab: 'room-tba' }));
    await host.goto(amis + '/student/home');
    if (second) await host.waitForFunction(() => screenX >= 1920 && screenX + outerWidth <= 3840);
    for (const mode of ['standalone', 'embedded']) {
      which = mode;
      let frame;
      if (mode === 'embedded') {
        await host.bringToFront();
        const ready = host.waitForEvent('framenavigated', {
          predicate: (f) => f.url().startsWith(room + '/amis-planner'),
        });
        const dims = await host.evaluate(() => [innerWidth, innerHeight]);
        await host.mouse.click(dims[0] - 100, dims[1] - 50);
        frame = await ready;
      } else {
        frame = await ctx.newPage();
        await frame.goto(room + '/planner?term=1262', { waitUntil: 'domcontentloaded' });
      }
      await frame.waitForSelector('html[data-gradesim-connected] [data-gradesim-apply-native]');
      const button = frame.getByRole('button', { name: 'Apply to AMIS', exact: true });
      await button.waitFor();
      const client = await ctx.newCDPSession(frame);
      const verifyToolbar = async () => {
        const { nodes } = await client.send('Accessibility.getFullAXTree');
        const buttons = nodes.filter((n) => n.role.value === 'button').map((n) => n.name.value);
        assert.equal(buttons.filter((b) => b === 'Apply to AMIS').length, 1);
        assert.equal(buttons.filter((b) => b === 'Refresh classes from AMIS').length, 1);
        assert(!nodes.some((n) => n.name?.value?.includes('Please wait for the program')));
        assert(await button.evaluate((b) => !!b.closest('.planner-history')));
        assert(await button.isEnabled());
      };
      await frame.waitForSelector('.planner-offering', { state: 'attached' });
      assert.equal(await frame.locator('.planner-offering').count(), 10);
      await verifyToolbar();
      await button.click();
      const dialog = frame.locator('[data-apply-dialog]').first();
      await dialog.waitFor();
      assert.equal(await dialog.getAttribute('data-apply-dialog'), 'confirm', await dialog.innerText());
      await frame
        .locator('[data-apply-dialog="confirm"] .apply-dialog__button--confirm')
        .click({ timeout: 7000 });
      await frame
        .locator('[data-apply-dialog]:not([data-apply-dialog="confirm"])')
        .first()
        .waitFor({ timeout: 45000 });
      assert.equal(await dialog.getAttribute('data-apply-dialog'), 'success', await dialog.innerText());
      const tabs = ctx.pages().filter((page) => page.url() === amis + '/student/enrollment');
      assert.equal(tabs.length, 1);
      const added = await tabs[0].evaluate(() => window.adds);
      assert.deepEqual(added.sort(), sections.map((s) => s.courseCode + ' ' + s.section).sort());
      const state = await worker.evaluate(
        async () => (await chrome.storage.local.get('amisApplySchedule')).amisApplySchedule,
      );
      assert.equal(state.active, false);
      assert.equal(state.status, 'success');
      await tabs[0].close();
      await (mode === 'embedded' ? host : frame).bringToFront();
      await dialog.locator('button.apply-dialog__button').last().click();
      await dialog.waitFor({ state: 'hidden' });
      await verifyToolbar();
      console.log(
        'PASS',
        mode,
        added.length,
        'unique bookmarks. One native Apply control, progress released.',
      );
      // Exercise the same native UI and real background worker with a hung AMIS page.
      stall = true;
      const progress = frame.locator('[data-apply-overlay]');
      async function startWaiting() {
        await button.click();
        const opened = ctx.waitForEvent('page');
        await frame.locator('[data-apply-dialog="confirm"] .apply-dialog__button--confirm').click();
        const runner = await opened;
        await runner.waitForURL(amis + '/student/enrollment');
        await runner.waitForSelector('#active-enlistment');
        await progress.waitFor();
        assert.equal(await progress.count(), 1);
        assert(await button.isDisabled());
        return runner;
      }
      const closed = await startWaiting();
      await closed.close();
      await (mode === 'embedded' ? host : frame).bringToFront();
      await progress.waitFor({ state: 'hidden', timeout: 7000 });
      await frame.locator('[data-apply-dialog="error"]').waitFor({ timeout: 7000 });
      await dialog.locator('button.apply-dialog__button').last().click();
      await dialog.waitFor({ state: 'hidden' });
      await verifyToolbar();
      console.log('PASS', mode, 'closed runner released overlay. No automatic retry.');
      if (mode === 'embedded') {
        const runner = await startWaiting();
        await runner.evaluate(() => {
          const row = document.createElement('div');
          row.className = 'grid';
          const badge = document.createElement('span'),
            cancel = document.createElement('button');
          badge.textContent = 'Enlisted';
          cancel.textContent = 'Cancel';
          row.append('TEST 101 - D ', badge, cancel);
          document.querySelector('#active-enlistment').replaceChildren(row);
        });
        await host.bringToFront();
        await progress.waitFor({ state: 'detached', timeout: 7000 });
        await frame.getByText(/permanently disabled/).waitFor({ timeout: 7000 });
        assert(await button.isDisabled());
        assert.equal(await runner.evaluate(() => window.clicks), 0);
        assert.equal(await dialog.count(), 0);
        console.log(
          'PASS embedded enlistment during Apply releases progress and disables Apply, zero Cancel clicks.',
        );
      } else {
        await frame.close();
      }
      stall = false;
    }
  } catch (error) {
    console.error(which, error.message.slice(0, 420));
    process.exitCode = 1;
  } finally {
    await ctx.close();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
