import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveConfig } from '../../../src/network/limits/config.ts';
import type { ConfigOverrides } from '../../../src/network/limits/config.ts';
import { Tripwire } from '../../../src/network/limits/tripwire.ts';
import { UsageLog } from '../../../src/network/limits/usageLog.ts';
import { WsPacer } from '../../../src/network/limits/webSocketsPacer.ts';
import { memoryLocalStorage, ServerRateLimit, seededRandom } from '../../helpers/fakes.ts';

const T0 = 1_000_000;
function make(overrides: ConfigOverrides = {}, random: () => number = seededRandom(1)) {
  const config = resolveConfig(overrides);
  const store = memoryLocalStorage();
  const log = new UsageLog({ store });
  const tripwire = new Tripwire({ store, config, log });
  const pacer = new WsPacer({ config, tripwire, random, log });
  return { config, store, tripwire, pacer, log };
}
const open = (pacer: WsPacer, t = T0): void => pacer.onOpen(t, { alreadyOpen: true });

test('jitter is always added on top of 500 ms and stays within 25-100 ms', () => {
  for (const [rnd, expected] of [[() => 0, 525], [() => 0.999999, 600]] as const) {
    const { pacer } = make({}, rnd);
    open(pacer);
    assert.equal(pacer.tryAcquire(T0).ok, true);
    assert.equal(pacer.check(T0 + expected - 1).reason, 'gap');
    assert.equal(pacer.check(T0 + expected).ok, true);
  }
});

test('never sends while disconnected, and waits for a stable connection after (re)connect', () => {
  const { pacer } = make();
  assert.deepEqual(pacer.check(T0), { ok: false, waitMs: null, reason: 'disconnected' });
  pacer.onOpen(T0); // a real, fresh connection
  assert.equal(pacer.check(T0 + 5_000).reason, 'unstable');
  assert.equal(pacer.check(T0 + 11_999).reason, 'unstable');
  assert.equal(pacer.check(T0 + 12_000).ok, true);
  pacer.onClose(T0 + 13_000, 1006);
  assert.equal(pacer.check(T0 + 13_001).reason, 'disconnected');
});

test("window ceiling counts the PAGE's own sends and tells us exactly when to retry", () => {
  const { pacer } = make({ ws: { minGapMs: 0, jitterMinMs: 0, jitterMaxMs: 0 } });
  open(pacer);
  for (let i = 0; i < 20; i++) pacer.notePageSend(T0);                        // page spends 20
  for (let i = 0; i < 10; i++) assert.equal(pacer.tryAcquire(T0).ok, true);   // we spend 10 -> 30
  const blocked = pacer.check(T0 + 1);
  assert.equal(blocked.reason, 'window');
  assert.equal(blocked.waitMs, 15_000 - 1);
  assert.equal(pacer.check(T0 + 15_000).ok, true);
});

test('a page send pushes our next send back (we yield to live editing)', () => {
  const { pacer } = make({}, () => 0);
  open(pacer);
  pacer.notePageSend(T0);
  assert.equal(pacer.check(T0 + 524).reason, 'gap');
  assert.equal(pacer.check(T0 + 525).ok, true);
});

test('1008 from the server trips: cooldown, then a 2nd trip stops us until resume', () => {
  const { pacer, tripwire } = make();
  open(pacer);
  pacer.onClose(T0, 1008);
  assert.equal(pacer.check(T0 + 1).reason, 'cooldown');
  assert.equal(tripwire.status(T0 + 1).state, 'cooldown');

  pacer.onOpen(T0 + 70_000);
  pacer.onClose(T0 + 80_000, 1008); // second trip inside the hour
  assert.equal(pacer.check(T0 + 500_000).reason, 'stopped');
  assert.equal(pacer.check(T0 + 500_000).waitMs, null);
});

test('other close codes do not trip anything', () => {
  const { pacer, tripwire } = make();
  open(pacer);
  pacer.onClose(T0, 1006);
  pacer.onClose(T0 + 1, 1000);
  assert.equal(tripwire.status(T0 + 2).state, 'ok');
});

test('after resume() we run at HALF speed, and one more trip stops us again', () => {
  const { pacer, tripwire } = make({}, () => 0);
  tripwire.trip('ws-1008', T0);
  tripwire.trip('ws-1008', T0 + 1);            // -> stopped
  const later = T0 + 200_000;                  // cooldown long over
  assert.equal(tripwire.status(later).state, 'stopped');
  tripwire.resume(later);
  assert.equal(tripwire.status(later).state, 'ok');
  assert.equal(tripwire.rateFactor(later), 0.5);

  pacer.onOpen(later, { alreadyOpen: true });
  assert.equal(pacer.tryAcquire(later).ok, true);
  assert.equal(pacer.check(later + 1_024).reason, 'gap');   // 500/0.5 + 25 = 1025
  assert.equal(pacer.check(later + 1_025).ok, true);

  tripwire.trip('ws-1008', later + 2_000);     // trips still remembered
  assert.equal(tripwire.status(later + 2_000).state, 'stopped');
});

test('resume() does not skip the cooldown', () => {
  const { tripwire } = make();
  tripwire.trip('http-429', T0);
  tripwire.trip('http-429', T0 + 10);          // stopped
  tripwire.resume(T0 + 20);
  assert.equal(tripwire.status(T0 + 20).state, 'cooldown');
});

test('trip() reports the cooldown / stop it caused; status() carries `until` only while paused', () => {
  const { tripwire } = make();
  assert.deepEqual(tripwire.status(T0), { state: 'ok', trips: 0 });
  assert.deepEqual(tripwire.trip('http-429', T0), { state: 'cooldown', until: T0 + 60_000, trips: 1 });
  assert.deepEqual(tripwire.trip('http-429', T0 + 10, { cooldownMs: 120_000 }), { state: 'stopped', until: T0 + 120_010, trips: 2 });
  assert.deepEqual(tripwire.status(T0 + 10), { state: 'stopped', until: T0 + 120_010, trips: 2 });
});

test('trips are forgotten after an hour', () => {
  const { tripwire } = make();
  tripwire.trip('http-429', T0);
  assert.equal(tripwire.rateFactor(T0 + 3_599_999), 0.5);
  assert.equal(tripwire.rateFactor(T0 + 3_600_000), 1);
  tripwire.trip('http-429', T0 + 3_600_000);   // only 1 remembered trip -> not stopped
  assert.equal(tripwire.status(T0 + 3_600_001).state, 'cooldown');
});

test('a reload cannot clear a cooldown: a new tripwire on the same storage still sees it', () => {
  const { store, config } = make();
  new Tripwire({ store, config }).trip('http-429', T0);
  assert.equal(new Tripwire({ store, config }).status(T0 + 1_000).state, 'cooldown');
});

// ---- The important ones: check our pacing against a replica of the SERVER's rule ----

test('SIMULATION: 10 minutes of relentless replay + a busy page never exhausts the server budget', () => {
  const rnd = seededRandom(42);
  const { pacer } = make({}, seededRandom(7));
  const server = new ServerRateLimit(T0);
  open(pacer);
  let ours = 0;
  let page = 0;
  for (let t = T0; t < T0 + 600_000; t += 10) {
    if (rnd() < 0.01) { pacer.notePageSend(t); page++; assert.ok(server.accept(t), `page send rejected at +${t - T0}ms`); }
    if (pacer.tryAcquire(t).ok) { ours++; assert.ok(server.accept(t), `our send rejected at +${t - T0}ms`); }
  }
  assert.ok(ours > 500, `we should still make steady progress (sent ${ours})`);
  assert.ok(page > 300);
});

test('SIMULATION: even a page that bursts hard cannot be made worse by us', () => {
  const { pacer } = make({}, seededRandom(3));
  const server = new ServerRateLimit(T0);
  open(pacer);
  for (let i = 0; i < 25; i++) { pacer.notePageSend(T0 + i * 10); assert.ok(server.accept(T0 + i * 10)); }
  for (let t = T0 + 250; t < T0 + 60_000; t += 10) {
    if (pacer.tryAcquire(t).ok) assert.ok(server.accept(t));
  }
});

test('CONTROL: the suggested 200 ms and 100 ms spacings DO get a connection closed by the server', () => {
  for (const [spacing, latest] of [[200, 15_000], [100, 8_000]] as const) {
    const server = new ServerRateLimit(T0);
    let firstRejection: number | null = null;
    for (let t = T0; t < T0 + 60_000; t += spacing) {
      if (!server.accept(t)) { firstRejection = t - T0; break; }
    }
    assert.ok(firstRejection !== null && firstRejection < latest, `${spacing} ms spacing was rejected at ${firstRejection}`);
  }
});

test('CONTROL: our spacing (500 ms + jitter) is accepted for an hour by the same replica', () => {
  const server = new ServerRateLimit(T0);
  const rnd = seededRandom(9);
  let t = T0;
  for (let i = 0; i < 6_000; i++) {
    assert.ok(server.accept(t), `rejected at message ${i}`);
    t += 500 + 25 + Math.floor(rnd() * 76);
  }
});
