import test from 'node:test';
import assert from 'node:assert/strict';
import { InProcessLock } from '../../src/abstractions/lock.ts';
import { WebLock } from '../../src/browser/webLock.ts';

test('InProcessLock: callbacks with the same name run strictly one at a time, in order', async () => {
  const locks = new InProcessLock();
  const events: string[] = [];
  const job = (name: string, ms: number) => locks.request('x', async () => {
    events.push(`start ${name}`);
    await new Promise((r) => setTimeout(r, ms));
    events.push(`end ${name}`);
    return name;
  });
  assert.deepEqual(await Promise.all([job('a', 20), job('b', 1), job('c', 1)]), ['a', 'b', 'c']);
  assert.deepEqual(events, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
});

test('InProcessLock: different names do not block each other; a failure does not jam the lock', async () => {
  const locks = new InProcessLock();
  await assert.rejects(locks.request('x', async () => { throw new Error('bad'); }), /bad/);
  assert.equal(await locks.request('x', async () => 'still works'), 'still works');
  let release: () => void = () => {};
  const held = locks.request('a', () => new Promise<void>((r) => { release = r; }));
  assert.equal(await locks.request('b', async () => 'free'), 'free');
  release();
  await held;
});

test('WebLock passes the name and callback through to navigator.locks and returns its result', async () => {
  const seen: string[] = [];
  const fake = { request: async (name: string, cb: () => Promise<unknown>) => { seen.push(name); return cb(); } } as unknown as LockManager;
  assert.equal(await new WebLock(fake).request('lock-1', async () => 42), 42);
  assert.deepEqual(seen, ['lock-1']);
});
