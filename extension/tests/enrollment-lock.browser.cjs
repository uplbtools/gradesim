// Requires Playwright and a built Chrome extension. All sites are intercepted.
// --second targets monitor 2.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const extension = path.resolve(__dirname, '../dist/chrome');
const second = process.argv.includes('--second');
const amis = 'https://amis.uplb.edu.ph';
const room = 'https://room-tba.uplb.tools';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gradesim-safety-'));
const request = { type: 'ROOM_TBA_APPLY_AMIS', requestId: 'guard-test', runId: 'guard-test',
  payload: { term: 1252, courses: [{ courseCode: 'TEST 1', lectureSection: 'A', sections: ['A'] }] } };
const planner = '<div data-amis-refresh data-term="1252"></div><button data-gradesim-apply-native="true">Apply to AMIS</button>' +
  '<script>window.responses=[];addEventListener("message",e=>{if(e.data?.type==="ROOM_TBA_APPLY_AMIS_RESULT")responses.push(e.data)})</script>';
const bookmarked = '<h2>Active Enlistment</h2><section id="active-enlistment">' +
  '<div class="grid grid-cols-5 mb-3"><button>TEST 1 - A</button><span>Bookmarked</span><button class="bg-red-500">Remove</button></div>' +
  '<span>Enlisted Academic Units: 0</span><div hidden><span>Enlisted</span><button>Cancel</button></div></section>' +
  '<button>Cancel</button><script>window.clicks=[];document.addEventListener("click",e=>clicks.push(e.target.textContent),true);</script>';

async function openProfile() {
  const ctx = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROMIUM_PATH,
    channel: process.env.CHROMIUM_PATH ? undefined : 'chromium',
    headless: !second, viewport: null,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--window-position=1960,40','--window-size=1540,920',
      '--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  try {
    ctx.setDefaultTimeout(10000);
    await ctx.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === room || url.origin === amis) return route.fulfill({contentType:'text/html',
        body: url.origin === room ? planner : bookmarked});
      if (url.hostname === 'api-amis.uplb.edu.ph') return route.fulfill({ json: {activeTerm:{term_id:1252},classes:{data:[],last_page:1}},
        headers:{'access-control-allow-headers':'authorization,x-session-id','access-control-allow-origin':amis,'access-control-allow-credentials':'true'} });
      return route.abort();
    });
    const page = ctx.pages()[0];
    const client = await ctx.newCDPSession(page);
    if (second) {
      const {windowId} = await client.send('Browser.getWindowForTarget');
      await client.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'normal'}});
      await client.send('Browser.setWindowBounds',{windowId,bounds:{left:1960,top:40,width:1540,height:920}});
      await page.waitForFunction(() => screenX >= 1920 && screenX+outerWidth <= 3840 && screen.availLeft === 1920);
      console.log(await page.evaluate(() => [navigator.userAgent,screenX,screenY,outerWidth,outerHeight]));
    }
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    await page.goto(room+'/planner');
    await page.waitForSelector('html[data-gradesim-apply-version]');
    return {ctx, worker, page};
  } catch (e) { await ctx.close(); throw e; }
}
async function run() {
  const {ctx,worker,page} = await openProfile();
  try {
    // Include the closed extension shadow root when counting visible controls.
    const client = await ctx.newCDPSession(page);
    const toolbar = async () => {
      const { nodes } = await client.send('Accessibility.getFullAXTree');
      const buttons = nodes.filter(node => node.role.value === 'button').map(node => node.name.value);
      assert.equal(buttons.filter(name => name === 'Apply to AMIS').length, 1);
      assert.equal(buttons.filter(name => name === 'Refresh classes from AMIS').length, 1);
      assert(!nodes.some(node => node.name?.value?.includes('Please wait for the program')));
    };
    await page.waitForSelector('html[data-gradesim-connected]');
    await toolbar();
    const source = await ctx.newPage();
    await source.addInitScript(() => localStorage.setItem('auth._token.local','synthetic'));
    await source.goto(amis+'/student/enrollment');
    await source.waitForLoadState('networkidle');
    await source.waitForTimeout(1450);
    const disabled = () => page.locator('button[data-gradesim-apply-native]').isDisabled();
    assert.equal(await disabled(), false);
    await worker.evaluate(async () => chrome.storage.local.set({amisApplySchedule:{
      active:true, status:'adding', requestId:'mid-flight', runId:'mid-flight', startedAt:Date.now(),updatedAt:Date.now(),
      term:1252,runnerTabId:99999999,courses:[{courseCode:'TEST 1',sections:['A']}]}}));
    await page.bringToFront();
    await toolbar();
    assert.equal(await disabled(), false);
    await source.evaluate(() => {
      const row = document.createElement('div');
      row.className='grid grid-cols-5 mb-3';
      const code = document.createElement('button'), badge = document.createElement('span'), cancel = document.createElement('button');
      code.textContent='TEST 2 - B'; badge.textContent='Enlisted'; cancel.textContent='Cancel';
      row.append(code,badge,cancel);
      document.querySelector('#active-enlistment').append(row);
    });
    await page.waitForSelector('html[data-gradesim-enrollment-locked] button:disabled');
    await source.waitForFunction(() => document.documentElement.hasAttribute('data-gradesim-enrollment-locked'));
    const state = await worker.evaluate(async () => (await chrome.storage.local.get('amisApplySchedule')).amisApplySchedule);
    assert.equal(state.active, false);
    assert.equal(state.code,'HELD_COURSES');
    assert.deepEqual(await source.evaluate(() => window.clicks),[]);
    await source.reload();
    await page.reload();
    await page.waitForSelector('html[data-gradesim-enrollment-locked] button:disabled');
    await page.bringToFront();
    await toolbar();
    await page.evaluate(req => window.postMessage(req,location.origin), request);
    await page.waitForFunction(() => window.responses.length);
    assert.equal(await page.evaluate(() => window.responses.at(-1).code),'HELD_COURSES');
    assert.equal(ctx.pages().length,2);
    const popup = await ctx.newPage();
    await popup.goto(worker.url().replace('background.js','popup.html'));
    await popup.evaluate(() => chrome.runtime.sendMessage({type:'CLEAR_DATA'}));
    assert.equal(await popup.evaluate(async () => (await chrome.storage.local.get('amisEnrollmentLocked')).amisEnrollmentLocked),true);
    console.log('PASS bookmark-only, hidden modal, units, mixed rows, interrupted queue, no clicks, rejected retry, clear data');
  } finally { await ctx.close(); }
  const again = await openProfile();
  try {
    await again.page.waitForSelector('html[data-gradesim-enrollment-locked] button:disabled');
    console.log('PASS restart and remount');
  } finally {await again.ctx.close();}
}
run().catch(err=>{console.error(err);process.exitCode=1}).finally(()=>{
  if (path.dirname(profile)===os.tmpdir() && path.basename(profile).startsWith('gradesim-safety-')) {
    fs.rmSync(profile,{recursive:true,force:true,maxRetries:3});
  }
});
