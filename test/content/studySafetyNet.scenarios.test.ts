import test from 'node:test';
import assert from 'node:assert/strict';
import type { IIndexedDB } from '../../src/browser/indexedDB.ts';
import { StudySafetyNet } from '../../src/content/studySafetyNet.ts';
import { LichessWebSocketWatcher } from '../../src/content/webSocketWatcher.ts';
import { StudyEditGuard } from '../../src/lichess/study/editGuard.ts';
import { StudyEditJournal } from '../../src/lichess/study/editJournal.ts';
import { isStudySocketUrl } from '../../src/lichess/study/editProtocol.ts';
import type { IStudyChapterCurrent, IStudyCurrentChapterSnapshot } from '../../src/lichess/study/webPageModels.ts';
import { resolveConfig } from '../../src/network/limits/config.ts';
import { Tripwire } from '../../src/network/limits/tripwire.ts';
import { UsageLog } from '../../src/network/limits/usageLog.ts';
import { WsPacer } from '../../src/network/limits/webSocketsPacer.ts';
import { FakeClock, FakeStudyPage, FakeWebSocket, MemoryAsyncStore, memoryLocalStorage, seededRandom } from '../helpers/fakes.ts';

const URL1 = 'wss://socket5.lichess.org/study/abc12345/socket/v6?sri=SRI1&v=7';
const CUR: IStudyChapterCurrent = { studyId: 'abc12345', chapterId: 'c1' };
const frame = (t: string, d: Record<string, unknown>): string => JSON.stringify({ t, d: { ch: 'c1', ...d } });
const echo = (t: string, d: { path?: string } & Record<string, unknown>): Record<string, unknown> =>
  ({ t, d: { p: { chapterId: 'c1', path: d.path ?? '' }, w: { u: 'me', s: 'SRI1' }, ...d }, v: 1 });

// Builds the whole system around a fake WebSocket class and a fake clock.
async function build({ storage = new MemoryAsyncStore(), snapshot, current = CUR, deferStart = false }: {
  storage?: IIndexedDB; snapshot?: () => IStudyCurrentChapterSnapshot; current?: IStudyChapterCurrent | null; deferStart?: boolean;
} = {}) {
  class WS extends FakeWebSocket {}
  const clock = new FakeClock();
  const config = resolveConfig();
  const store = memoryLocalStorage();
  const log = new UsageLog({ store });
  const tripwire = new Tripwire({ store, config, log });
  const pacer = new WsPacer({ config, tripwire, random: seededRandom(1), log });
  const journal = new StudyEditJournal(storage);
  await journal.init();
  let snapshots = 0;
  const page = new FakeStudyPage(current,
    snapshot ?? (() => { snapshots++; return { ...CUR, pgn: `PGN#${snapshots}`, treeJson: '{}' }; }));
  const guard = new StudyEditGuard({ journal, storage, page, now: clock.now });
  await guard.init();
  const net = new StudySafetyNet({ journal, guard, pacer, tripwire, page, now: clock.now });
  const watcher = new LichessWebSocketWatcher({
    webSocketClass: WS as unknown as typeof WebSocket, filter: isStudySocketUrl, onError: (e) => { throw e; },
  });
  watcher.install();
  const start = (): void => watcher.start(net);
  if (!deferStart) start();
  return { WS, clock, net, journal, guard, pacer, tripwire, storage, watcher, start, snapshotCount: () => snapshots };
}

test('SCENARIO: connection drops, edits go into a dead socket, the server orders a reload, nothing is lost', async () => {
  const s = await build();
  const ws = new s.WS(URL1, 1);

  // 1. Normal editing while connected: move, then the server echoes it back.
  ws.send(frame('anaMove', { orig: 'e2', dest: 'e4', path: '' }));
  ws.receive(echo('addNode', { path: '' }));
  await s.net.tick();
  assert.equal(s.net.status().level, 'ok');
  assert.equal(s.net.rescues().length, 0);

  // 2. The connection drops. The page keeps accepting edits...
  ws.drop(1006);
  s.clock.t += 1_000;
  ws.send(frame('anaMove', { orig: 'e7', dest: 'e5', path: 'Bd' }));
  ws.send(frame('setComment', { path: 'BdXx', text: 'my deep idea' }));
  assert.equal(ws.discarded.length, 2, 'the browser silently discarded both frames');
  assert.equal(s.net.status().code, 'offline');
  assert.match(s.net.status().text, /NOT being saved.*2/);

  // 3. Within one tick we have already saved a rescue copy (before any reload).
  await s.net.tick();
  assert.equal(s.net.rescues().length, 1);
  const r = s.net.rescues()[0];
  assert.ok(r);
  assert.equal(r.pgn, 'PGN#1');
  assert.deepEqual(r.edits.map((e) => e.label), ['move e7e5', 'comment "my deep idea"']);
  assert.equal(s.net.status().code, 'rescued');

  // 4. The connection returns, and the server tells us to reload (the wipe trigger).
  const ws2 = new s.WS(URL1, 1);
  ws2.send('p');                                   // first contact attaches our watcher
  ws2.receive({ t: 'reload', d: { chapterId: 'c1' } });
  assert.equal(s.net.rescues().length, 1, 'still one record per chapter');
  assert.equal(s.net.rescues()[0]?.reason, 'server-reload');
  assert.equal(s.net.rescues()[0]?.pgn, 'PGN#2', 'refreshed the copy at the last possible moment');

  // 5. Dismissing clears the rescue and stops counting those edits.
  s.net.dismiss(r.key);
  assert.equal(s.net.rescues().length, 0);
  assert.equal(s.journal.unconfirmedCount(CUR), 0);
});

test('SCENARIO: half-dead connection (looks open, never answers) is caught after the grace period, not before', async () => {
  const s = await build();
  const ws = new s.WS(URL1, 1);
  ws.send(frame('anaMove', { orig: 'e2', dest: 'e4', path: '' }));
  ws.send(frame('toggleGlyph', { path: 'Bd', id: 1 }));
  s.clock.t += 9_000;
  await s.net.tick();
  assert.equal(s.net.rescues().length, 0, 'inside the grace period: not alarming yet');
  assert.equal(s.net.status().code, 'waiting');
  s.clock.t += 1_001;
  await s.net.tick();
  assert.equal(s.net.rescues().length, 1);
  assert.equal(s.net.rescues()[0]?.edits.length, 2);
});

test('SCENARIO: a late echo cancels the rescue (false alarms clean up after themselves)', async () => {
  const s = await build();
  const ws = new s.WS(URL1, 1);
  ws.send(frame('anaMove', { orig: 'e2', dest: 'e4', path: '' }));
  s.clock.t += 11_000;
  await s.net.tick();
  assert.equal(s.net.rescues().length, 1);
  ws.receive(echo('addNode', { path: '' }));       // the server was merely slow
  await s.net.tick();
  assert.equal(s.net.rescues().length, 0);
  assert.equal(s.net.status().level, 'ok');
});

test('SCENARIO: ordinary editing creates no rescues and no noise', async () => {
  const s = await build();
  const ws = new s.WS(URL1, 1);
  for (let i = 0; i < 20; i++) {
    ws.send(frame('setComment', { path: 'Bd', text: `v${i}` }));
    ws.receive(echo('setComment', { path: 'Bd' }));
    s.clock.t += 700;
    await s.net.tick();
  }
  assert.equal(s.net.rescues().length, 0);
  assert.equal(s.snapshotCount(), 0, 'no snapshots are even taken when nothing is at risk');
  assert.equal(s.journal.unconfirmedCount(CUR), 0);
});

test('SCENARIO: the rescue survives a full page reload (new objects, same stores)', async () => {
  const storage = new MemoryAsyncStore();
  const a = await build({ storage });
  const ws = new a.WS(URL1, 1);
  ws.drop(1006);
  ws.send(frame('anaMove', { orig: 'd2', dest: 'd4', path: '' }));
  await a.net.tick();
  await a.journal.flush();
  await a.guard.flush();
  a.watcher.uninstall();

  const b = await build({ storage });              // "the page reloaded"
  assert.equal(b.net.rescues().length, 1);
  assert.equal(b.net.rescues()[0]?.pgn, 'PGN#1');
  assert.equal(b.net.status().code, 'rescued');
});

test('SCENARIO: if the copy cannot be taken, we still record WHAT was lost', async () => {
  const s = await build({ snapshot: () => { throw new Error('tree not ready'); } });
  const ws = new s.WS(URL1, 1);
  ws.drop(1006);
  ws.send(frame('anaMove', { orig: 'd2', dest: 'd4', path: '' }));
  await s.net.tick();
  const r = s.net.rescues()[0];
  assert.ok(r);
  assert.equal(r.pgn, null);
  assert.equal(r.snapshotError, 'tree not ready');
  assert.equal(r.edits.length, 1);
});

test("SCENARIO: a copy of a DIFFERENT chapter is never stored as this chapter's rescue", async () => {
  const s = await build({ snapshot: () => ({ studyId: 'abc12345', chapterId: 'other', pgn: 'WRONG', treeJson: '{}' }) });
  const ws = new s.WS(URL1, 1);
  ws.drop(1006);
  ws.send(frame('anaMove', { orig: 'd2', dest: 'd4', path: '' }));
  await s.net.tick();
  assert.equal(s.net.rescues()[0]?.pgn, null);
  assert.match(s.net.rescues()[0]?.snapshotError ?? '', /changed/);
});

test('SCENARIO: the literal ping is free; any other frame (even a JSON ping) spends budget', async () => {
  const s = await build();
  const ws = new s.WS(URL1, 1);
  ws.send('p');
  ws.send('p');
  assert.equal(s.pacer.inWindow(s.clock.now()), 0);
  ws.send('{"t":"p","l":42}');
  assert.equal(s.pacer.inWindow(s.clock.now()), 1);
});

test('SCENARIO: the server closing with 1008 trips the tripwire; a second time stops everything until resume', async () => {
  const s = await build();
  const ws = new s.WS(URL1, 1);
  ws.send('p');
  ws.drop(1008);
  assert.equal(s.tripwire.status(s.clock.now()).state, 'cooldown');
  assert.equal(s.net.status().code, 'offline', 'a single trip is quiet; the socket is simply down');
  s.clock.t += 120_000;
  const ws2 = new s.WS(URL1, 1);
  ws2.send('p');
  ws2.drop(1008);
  assert.equal(s.net.status().code, 'stopped');
  assert.deepEqual(s.net.status().actions, ['resume']);
  s.clock.t += 200_000;
  s.net.resume();
  assert.notEqual(s.net.status().code, 'stopped');
});

test('SCENARIO: a socket we first see is treated as freshly opened, so the stability wait is never skipped', async () => {
  const s = await build();
  const ws = new s.WS(URL1, 1);
  ws.send('p');                                    // first sighting: Lichess sends from inside its open handler
  const t = s.clock.now();
  assert.equal(s.pacer.check(t + 5_000).reason, 'unstable');
  assert.equal(s.pacer.check(t + 12_000).ok, true);
  ws.drop(1006);
  assert.equal(s.pacer.check(t + 12_001).reason, 'disconnected');
  const ws2 = new s.WS(URL1, 1);                   // reconnect
  ws2.send('p');
  assert.equal(s.pacer.check(s.clock.now() + 1_000).reason, 'unstable');
  assert.equal(s.pacer.check(s.clock.now() + 12_000).ok, true);
});

test('SCENARIO: edits made before our async setup finishes are not lost (the watcher buffers them)', async () => {
  const s = await build({ deferStart: true });     // hooked at document_start; IndexedDB still opening
  const ws = new s.WS(URL1, 1);
  ws.drop(1006);
  ws.send(frame('anaMove', { orig: 'e2', dest: 'e4', path: '' }));
  assert.equal(s.journal.all().length, 0, 'not delivered yet');
  s.start();
  assert.equal(s.journal.all().length, 1, 'delivered once setup completes');
  await s.net.tick();
  assert.equal(s.net.rescues().length, 1);
});

test('SCENARIO: a reload ordered for a chapter that is NOT on screen still records what was lost', async () => {
  const s = await build();
  const ws = new s.WS(URL1, 1);
  ws.drop(1006);
  ws.send(JSON.stringify({ t: 'anaMove', d: { ch: 'c2', orig: 'a2', dest: 'a4', path: '' } }));
  const ws2 = new s.WS(URL1, 1);
  ws2.send('p');
  ws2.receive({ t: 'reload', d: { chapterId: 'c2' } });
  const r = s.net.rescues()[0];
  assert.ok(r);
  assert.equal(r.chapterId, 'c2');
  assert.equal(r.pgn, null, 'we only have the tree of the chapter on screen');
  assert.match(r.snapshotError ?? '', /changed/);
  assert.equal(r.edits.length, 1);
});

test("SCENARIO: the page's own reload hook is a second line of defence", async () => {
  const s = await build();
  const ws = new s.WS(URL1, 1);
  ws.drop(1006);
  ws.send(frame('setComment', { path: 'Bd', text: 'x' }));
  s.net.onStudyReload();
  assert.equal(s.net.rescues()[0]?.reason, 'reload');
  assert.equal(s.net.rescues()[0]?.pgn, 'PGN#1');
});

test('SCENARIO: with nothing at risk, reload hooks do nothing (no snapshots, no banner)', async () => {
  const s = await build();
  s.net.onStudyReload();
  assert.equal(s.snapshotCount(), 0);
  assert.equal(s.net.status().level, 'ok');
});
