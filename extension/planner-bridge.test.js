// Run with node planner-bridge.test.js. Only the extension messaging APIs
// are simulated here. See tests/amis-apply.browser.cjs for the real bridge.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function exercise({ id = 'test', send, state }) {
  const replies = [];
  let listener;
  let attempts = 0;
  const runtime = {
    id,
    sendMessage: async message => {
      attempts++;
      assert.equal(message.requestId, 'apply-1');
      return send();
    },
  };
  const storage = {
    local: { get: async () => ({ amisApplySchedule: state }) },
    onChanged: { addListener: fn => { listener = fn; } },
  };
  const ctx = { chrome: { runtime, storage }, setTimeout, clearTimeout };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'src/planner-bridge.js'), 'utf8'), ctx);
  const apply = () => ctx.GradeSimPlannerBridge.forwardApply(
    { requestId: 'apply-1', payload: {} }, reply => replies.push(reply),
  );
  apply();
  apply();
  await new Promise(resolve => setImmediate(resolve));
  const complete = requestId => listener({
    amisApplySchedule: { newValue: { requestId, active: false, status: 'success' } },
  }, 'local');
  complete('unrelated');
  complete('apply-1');
  assert.equal(replies.filter(r => r.type === 'ROOM_TBA_APPLY_AMIS_RESULT').length, 1);
  assert.equal(replies.at(-1).runId, 'apply-1');
  assert.equal(attempts, id ? 1 : 0);
  return replies.at(-1);
}

async function run() {
  const stale = await exercise({ id: '' });
  assert.equal(stale.code, 'BRIDGE_UNREACHABLE');
  for (const message of ['Extension context invalidated.', 'Could not establish connection. Receiving end does not exist.']) {
    const result = await exercise({ send: () => Promise.reject(new Error(message)) });
    assert.equal(result.code, 'BRIDGE_UNREACHABLE');
  }
  const lost = () => Promise.reject(new Error('The message port closed before a response was received.'));
  const unknown = await exercise({ send: lost, state: { requestId: 'unrelated', active: true } });
  assert.equal(unknown.code, 'APPLY_DELIVERY_UNKNOWN');
  for (const active of [true, false]) {
    const recovered = await exercise({
      send: lost, state: { requestId: 'apply-1', active, status: active ? 'adding' : 'success' },
    });
    assert.equal(recovered.ok, true);
  }
  const loggedOut = await exercise({ send: () => ({ ok: false, loggedOut: true, code: 'LOGIN_REQUIRED' }) });
  assert.equal(loggedOut.loggedOut, true);
  assert.equal(loggedOut.code, 'LOGIN_REQUIRED');
  console.log('GradeSim bridge disconnections, lost replies, correlation and single delivery passed.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
