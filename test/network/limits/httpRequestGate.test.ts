import test from 'node:test';
import assert from 'node:assert/strict';
import { InProcessLock } from '../../../src/abstractions/lock.ts';
import type { ILock } from '../../../src/abstractions/lock.ts';
import type { ILocalStorageWithJson } from '../../../src/browser/localStorage.ts';
import { resolveConfig } from '../../../src/network/limits/config.ts';
import type { ConfigOverrides } from '../../../src/network/limits/config.ts';
import { GateBlockedError, HttpGate, RateLimitedError, parseRetryAfter } from '../../../src/network/limits/httpRequestGate.ts';
import { Tripwire } from '../../../src/network/limits/tripwire.ts';
import { UsageLog } from '../../../src/network/limits/usageLog.ts';
import { FakeClock, memoryLocalStorage, okResponse, seededRandom, tooMany } from '../../helpers/fakes.ts';

interface Shared { clock?: FakeClock; store?: ILocalStorageWithJson; locks?: ILock }

function make(overrides: ConfigOverrides = {}, shared: Shared = {}) {
  const config = resolveConfig(overrides);
  const clock = shared.clock ?? new FakeClock();
  const store = shared.store ?? memoryLocalStorage();
  const locks = shared.locks ?? new InProcessLock();
  const log = new UsageLog({ store });
  const tripwire = new Tripwire({ store, config, log });
  const gate = new HttpGate({ config, tripwire, store, locks, clock, random: seededRandom(5), log });
  return { config, clock, store, locks, log, tripwire, gate };
}

test('requests never overlap and are spaced by >= 1 s (+ jitter)', async () => {
  const { gate, clock } = make();
  const events: Array<[string, string, number]> = [];
  const job = (name: string) => gate.run(async () => {
    events.push(['start', name, clock.now()]);
    await clock.sleep(200);                       // pretend the network takes 200 ms
    events.push(['end', name, clock.now()]);
    return okResponse();
  });
  const all = Promise.all([job('a'), job('b'), job('c')]);
  await clock.advance(10_000);
  await all;
  assert.equal(events.map((e) => e[0] + e[1]).join(','), 'starta,enda,startb,endb,startc,endc'); // strictly one at a time
  const starts = events.filter((e) => e[0] === 'start').map((e) => e[2]);
  const gap1 = (starts[1] ?? 0) - (starts[0] ?? 0);
  const gap2 = (starts[2] ?? 0) - (starts[1] ?? 0);
  assert.ok(gap1 >= 1_025 && gap2 >= 1_025, `gaps were ${gap1} and ${gap2}`);
});

test('two TABS (separate gates, shared storage + lock) still obey one-at-a-time and the gap', async () => {
  const shared: Shared = { clock: new FakeClock(), store: memoryLocalStorage(), locks: new InProcessLock() };
  const tabA = make({}, shared);
  const tabB = make({}, shared);
  const starts: number[] = [];
  const mk = (tab: typeof tabA) => tab.gate.run(async () => { starts.push(tab.clock.now()); return okResponse(); });
  const all = Promise.all([mk(tabA), mk(tabB), mk(tabA), mk(tabB)]);
  await tabA.clock.advance(20_000);
  await all;
  assert.equal(starts.length, 4);
  for (let i = 1; i < starts.length; i++) assert.ok((starts[i] ?? 0) - (starts[i - 1] ?? 0) >= 1_025);
});

test('hourly cap blocks with a precise retry time, then frees up', async () => {
  const { gate, clock } = make({ http: { maxPerHour: 3, minGapMs: 0, jitterMinMs: 0, jitterMaxMs: 0 } });
  const start = clock.now();
  for (let i = 0; i < 3; i++) await gate.run(async () => okResponse());
  await assert.rejects(() => gate.run(async () => okResponse()), (e: unknown) =>
    e instanceof GateBlockedError && e.reason === 'hourly-cap' && e.retryAt === start + 3_600_000);
  await clock.advance(3_600_001);
  await gate.run(async () => okResponse());
});

test('a long wait is refused instead of slept inside the lock', async () => {
  const { gate } = make({ http: { minGapMs: 30_000, jitterMinMs: 0, jitterMaxMs: 0, maxInlineWaitMs: 5_000 } });
  await gate.run(async () => okResponse());
  await assert.rejects(() => gate.run(async () => okResponse()), (e: unknown) =>
    e instanceof GateBlockedError && e.reason === 'gap');
});

test('plan() is a pure preview: go, wait, or blocked, with the right fields', async () => {
  const { gate, clock } = make({ http: { jitterMinMs: 0, jitterMaxMs: 0 } });
  assert.deepEqual(gate.plan(clock.now()), { action: 'go' });
  await gate.run(async () => okResponse());
  assert.deepEqual(gate.plan(clock.now()), { action: 'wait', waitMs: 1_000, reason: 'gap' });
  assert.deepEqual(gate.plan(clock.now() + 1_000), { action: 'go' });
});

test('429: throws, honours Retry-After, blocks everything, never retries by itself', async () => {
  const { gate, clock } = make();
  let calls = 0;
  await assert.rejects(gate.run(async () => { calls++; return tooMany('120'); }), (e: unknown) => e instanceof RateLimitedError);
  assert.equal(calls, 1);
  const hit = clock.now();

  await assert.rejects(() => gate.run(async () => { calls++; return okResponse(); }),
    (e: unknown) => e instanceof GateBlockedError && e.reason === 'cooldown' && e.retryAt === hit + 120_000);
  assert.equal(calls, 1, 'no request may be made during the cooldown');

  await clock.advance(119_000);
  await assert.rejects(() => gate.run(async () => okResponse()), (e: unknown) => e instanceof GateBlockedError && e.reason === 'cooldown');
  await clock.advance(2_000);
  assert.equal((await gate.run(async () => okResponse())).status, 200);
});

test('429 with no Retry-After still waits at least a full minute', async () => {
  const { gate, clock } = make();
  await assert.rejects(gate.run(async () => tooMany(null)), RateLimitedError);
  await clock.advance(59_000);
  await assert.rejects(() => gate.run(async () => okResponse()), (e: unknown) => e instanceof GateBlockedError && e.reason === 'cooldown');
  await clock.advance(2_000);
  await gate.run(async () => okResponse());
});

test('second 429 within the hour: STOPPED, even after the cooldown passes, until resume()', async () => {
  const { gate, clock, tripwire } = make();
  await assert.rejects(gate.run(async () => tooMany(null)), RateLimitedError);
  await clock.advance(61_000);
  await assert.rejects(gate.run(async () => tooMany(null)), RateLimitedError);
  await clock.advance(10 * 60_000);
  await assert.rejects(() => gate.run(async () => okResponse()),
    (e: unknown) => e instanceof GateBlockedError && e.reason === 'stopped' && e.retryAt === null);

  await clock.advance(5 * 60_000); // cooldown is long over
  tripwire.resume(clock.now());
  const t0 = clock.now();
  await gate.run(async () => okResponse());
  const second = gate.run(async () => ({ ...okResponse(), at: clock.now() }));
  await clock.advance(5_000);
  const res = await second;
  assert.ok(res.at - t0 >= 2_025, `after resume the gap should double (was ${res.at - t0})`);
});

test('the cooldown survives a page reload (new objects, same storage)', async () => {
  const a = make();
  await assert.rejects(a.gate.run(async () => tooMany(null)), RateLimitedError);
  const b = make({}, { clock: a.clock, store: a.store });  // "reload"
  await assert.rejects(() => b.gate.run(async () => okResponse()), (e: unknown) => e instanceof GateBlockedError && e.reason === 'cooldown');
});

test('a network error is rethrown and still counts against the gap (no tight retry loops)', async () => {
  const { gate, clock } = make();
  await assert.rejects(gate.run(async (): Promise<ReturnType<typeof okResponse>> => { throw new Error('offline'); }), /offline/);
  const t0 = clock.now();
  const next = gate.run(async () => ({ ...okResponse(), at: clock.now() }));
  await clock.advance(3_000);
  assert.ok((await next).at - t0 >= 1_025);
});

test('usage log records requests and 429s, and persists the important events', async () => {
  const { gate, log, store, clock } = make();
  await gate.run(async () => okResponse(), { label: 'fetch-pgn' });
  await clock.advance(2_000);
  await assert.rejects(gate.run(async () => tooMany('90')), RateLimitedError);
  assert.equal(log.summary().counts['http-request'], 2);
  assert.equal(log.summary().counts['http-429'], 1);
  assert.equal(new UsageLog({ store }).summary().counts['http-429'], 1);
});

test('Retry-After parsing: seconds, HTTP date, junk, and a one-hour clamp', () => {
  const now = Date.parse('2026-11-06T12:00:00Z');
  assert.equal(parseRetryAfter('30', now), 30_000);
  assert.equal(parseRetryAfter('Fri, 06 Nov 2026 12:02:00 GMT', now), 120_000);
  assert.equal(parseRetryAfter('banana', now), 0);
  assert.equal(parseRetryAfter(null, now), 0);
  assert.equal(parseRetryAfter('999999', now), 3_600_000);
});
