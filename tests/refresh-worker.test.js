const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createScheduler } = require('../scripts/watch-refresh');
const tick = () => new Promise(resolve => setImmediate(resolve));
test('broadcast starts immediately; duplicate/timer ticks do not overlap; a new in-flight request gets a follow-up', async () => {
  const finishes = []; let calls = 0; let active = 0; let max = 0;
  const worker = createScheduler(() => new Promise(resolve => {
    calls++; max = Math.max(max, ++active); finishes.push(() => { active--; resolve(); });
  }));
  worker.request('one'); await tick(); assert.equal(calls, 1);
  worker.request('one'); worker.request(); await tick(); assert.equal(calls, 1);
  worker.request('two'); worker.request('three');
  finishes.shift()(); await tick(); assert.equal(calls, 2); assert.equal(max, 1);
  finishes.shift()(); await tick(); assert.equal(calls, 2);
});
test('failed publisher does not prevent a later request', async () => {
  let calls = 0; const errors = [];
  const worker = createScheduler(async () => { if (++calls === 1) throw Error('offline'); }, { onError: e => errors.push(e.message) });
  await worker.request('one'); await worker.request('two');
  assert.equal(calls, 2); assert.deepEqual(errors, ['offline']);
});
