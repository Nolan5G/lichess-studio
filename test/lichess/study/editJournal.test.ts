import test from 'node:test';
import assert from 'node:assert/strict';
import type { IIndexedDB } from '../../../src/browser/indexedDB.ts';
import type { WebSocketMessage } from '../../../src/browser/webSocketMessage.ts';
import { StudyEditJournal } from '../../../src/lichess/study/editJournal.ts';
import { MemoryAsyncStore, message } from '../../helpers/fakes.ts';

const move = (orig: string, dest: string, path = '', ch = 'c1'): WebSocketMessage => message('anaMove', { orig, dest, path, ch });
const echoNode = (path: string, sri = 'SRI1', ch = 'c1'): WebSocketMessage =>
  ({ typeName: 'addNode', data: { p: { chapterId: ch, path }, n: { id: 'xx' }, w: { u: 'me', s: sri } }, versionNumber: 1 });
const at = (now: number, readyState = 1) => ({ studyId: 's', now, readyState });
const incoming = (now: number) => ({ studyId: 's', sri: 'SRI1', now });

async function newJournal(storage: IIndexedDB = new MemoryAsyncStore()) {
  const j = new StudyEditJournal(storage);
  await j.init();
  return { j, storage };
}

test('only edits are tracked; pings and navigation are ignored', async () => {
  const { j } = await newJournal();
  assert.equal(j.recordSent(message('setPath', {}), at(1)), null);
  assert.equal(j.recordSent(message('like', {}), at(1)), null);
  assert.equal(j.recordSent(message('toString', {}), at(1)), null, 'inherited object keys are not edit kinds');
  assert.ok(j.recordSent(move('e2', 'e4'), at(1)));
  assert.equal(j.all().length, 1);
});

test('the recorded data is a copy: the page mutating its own object later changes nothing', async () => {
  const { j } = await newJournal();
  const data = { orig: 'e2', dest: 'e4', path: '', ch: 'c1' };
  j.recordSent(message('anaMove', data), at(1));
  data.dest = 'e3';
  assert.equal(j.all()[0]?.data.dest, 'e4');
});

test("the server echo from OUR connection confirms the edit; someone else's does not", async () => {
  const { j } = await newJournal();
  j.recordSent(move('e2', 'e4'), at(1_000));
  assert.equal(j.recordIncoming(echoNode('', 'SOMEONE_ELSE'), incoming(1_100)).confirmed.length, 0);
  assert.equal(j.recordIncoming(echoNode('', 'SRI1'), incoming(1_200)).confirmed.length, 1);
  assert.equal(j.all()[0]?.status, 'confirmed');
});

test('an echo for a different position or chapter does not confirm', async () => {
  const { j } = await newJournal();
  j.recordSent(move('e7', 'e5', 'Bd'), at(1));
  assert.equal(j.recordIncoming(echoNode('', 'SRI1'), incoming(2)).confirmed.length, 0);
  assert.equal(j.recordIncoming(echoNode('Bd', 'SRI1', 'other'), incoming(2)).confirmed.length, 0);
  assert.equal(j.recordIncoming(echoNode('Bd'), incoming(2)).confirmed.length, 1);
});

test('identical pending edits are confirmed oldest-first, one echo each', async () => {
  const { j } = await newJournal();
  j.recordSent(move('e2', 'e4'), at(1));
  j.recordSent(move('e2', 'e4'), at(2));
  j.recordIncoming(echoNode(''), incoming(3));
  assert.deepEqual(j.all().map((e) => e.status), ['confirmed', 'pending']);
});

test('an echo never confirms an edit that was sent into a closed socket', async () => {
  const { j } = await newJournal();
  j.recordSent(move('e2', 'e4'), at(1, 3));
  assert.equal(j.recordIncoming(echoNode(''), incoming(2)).confirmed.length, 0);
  assert.equal(j.all()[0]?.status, 'unsent');
});

test('batches are unpacked; comments, glyphs, shapes, deletes and tags are matched', async () => {
  const { j } = await newJournal();
  j.recordSent(message('setComment', { ch: 'c1', path: 'Bd', text: 'hi' }), at(1));
  j.recordSent(message('toggleGlyph', { ch: 'c1', path: 'Bd', id: 1 }), at(1));
  j.recordSent(message('shapes', { ch: 'c1', path: 'Bd', shapes: [] }), at(1));
  j.recordSent(message('deleteNode', { ch: 'c1', path: 'BdCe' }), at(1));
  j.recordSent(message('setTag', { chapterId: 'c1', name: 'White', value: 'X' }), at(1));
  const p = { chapterId: 'c1', path: 'Bd' };
  const w = { u: 'me', s: 'SRI1' };
  // A batch's inner messages are still in wire format ({t, d}).
  const batch = message('batch', [
    { t: 'setComment', d: { p, c: { text: 'hi' }, w } },
    { t: 'glyphs', d: { p, g: [], w } },
    { t: 'shapes', d: { p, s: [], w } },
    { t: 'deleteNode', d: { p: { chapterId: 'c1', path: 'BdCe' }, w } },
    { t: 'setTags', d: { chapterId: 'c1', tags: [], w } },
  ]);
  assert.equal(j.recordIncoming(batch, incoming(2)).confirmed.length, 5);
});

test('"reload" and "validationError" are reported as signals', async () => {
  const { j } = await newJournal();
  const msg = message('batch', [{ t: 'reload', d: { chapterId: 'c1' } }, { t: 'validationError', d: { error: 'x' } }]);
  assert.deepEqual(j.recordIncoming(msg, incoming(1)).signals.map((s) => s.kind), ['reload', 'validationError']);
});

test('"at risk" = unsent immediately, or pending longer than the grace period', async () => {
  const { j } = await newJournal();
  j.recordSent(move('e2', 'e4'), at(0));            // pending
  j.recordSent(move('e7', 'e5', 'Bd'), at(0, 3));   // unsent (socket closed)
  const q = { studyId: 's', chapterId: 'c1' };
  assert.deepEqual(j.atRisk({ ...q, now: 100 }).map((e) => e.status), ['unsent']);
  assert.deepEqual(j.atRisk({ ...q, now: 10_000 }).map((e) => e.status), ['pending', 'unsent']);
});

test('unconfirmedCount can be scoped to a study and chapter', async () => {
  const { j } = await newJournal();
  j.recordSent(move('e2', 'e4'), at(1));
  j.recordSent(move('e2', 'e4', '', 'c2'), at(1));
  assert.equal(j.unconfirmedCount(), 2);
  assert.equal(j.unconfirmedCount({ studyId: 's', chapterId: 'c2' }), 1);
  assert.equal(j.unconfirmedCount({ studyId: 'nope' }), 0);
});

test('abandon() stops edits from counting; confirmed ones are left alone', async () => {
  const { j } = await newJournal();
  j.recordSent(move('e2', 'e4'), at(1));
  j.recordIncoming(echoNode(''), incoming(2));
  j.recordSent(move('d2', 'd4'), at(3, 3));
  j.abandon({ studyId: 's', chapterId: 'c1' });
  assert.deepEqual(j.all().map((e) => e.status), ['confirmed', 'abandoned']);
  assert.equal(j.unconfirmedCount(), 0);
});

test('survives a restart (new journal on the same storage) and prunes old confirmed entries exactly at the limit', async () => {
  const { j, storage } = await newJournal();
  j.recordSent(move('e2', 'e4'), at(1));
  j.recordSent(move('d2', 'd4'), at(2, 3));
  j.recordIncoming(echoNode(''), incoming(3));
  await j.flush();

  const { j: j2 } = await newJournal(storage);
  assert.deepEqual(j2.all().map((e) => e.status), ['confirmed', 'unsent']);
  assert.equal(j2.recordSent(move('a2', 'a3'), at(9))?.seq, 3);

  await j2.prune(3 + 600_000);                       // exactly at the limit: still kept
  assert.deepEqual(j2.all().map((e) => e.seq), [1, 2, 3]);
  await j2.prune(3 + 600_001);                       // just past it: pruned
  await j2.flush();
  assert.deepEqual(j2.all().map((e) => e.seq), [2, 3]);
  assert.deepEqual(await storage.keys('j:'), ['j:000000002', 'j:000000003']);
});

test('a failing storage never throws into the caller; the error is kept for inspection', async () => {
  const broken: IIndexedDB = {
    get: async () => null, delete: async () => {}, keys: async () => [],
    set: async () => { throw new Error('disk full'); },
  };
  const { j } = await newJournal(broken);
  assert.ok(j.recordSent(move('e2', 'e4'), at(1)));
  await j.flush();
  assert.match(String((j.lastError as Error).message), /disk full/);
  assert.equal(j.all().length, 1, 'memory is still the source of truth');
});
