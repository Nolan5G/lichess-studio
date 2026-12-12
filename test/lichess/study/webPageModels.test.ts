import test from 'node:test';
import assert from 'node:assert/strict';
import { hookStudyReload, readCurrent, readTitle, readTreeRoot } from '../../../src/lichess/study/webPageModels.ts';
import type { LichessPageModel, LichessStudyModel } from '../../../src/lichess/study/webPageModels.ts';

// A fake page whose timers you can fire by hand.
function fakePage(study?: LichessStudyModel): { page: LichessPageModel; tick(): void; cleared: number[] } {
  const timers = new Map<number, () => void>();
  const cleared: number[] = [];
  let next = 1;
  const page: LichessPageModel = {
    ...(study ? { lichess: { analysis: { study, tree: { root: { ply: 0, fen: 'x' } } } } } : {}),
    setInterval: (fn) => { const id = next++; timers.set(id, fn); return id; },
    clearInterval: (id) => { cleared.push(id); timers.delete(id); },
  };
  return { page, tick: () => { for (const fn of [...timers.values()]) fn(); }, cleared };
}

test('readCurrent: needs both study and chapter; prefers currentChapter() over vm', () => {
  assert.equal(readCurrent(fakePage().page), null);
  assert.equal(readCurrent(fakePage({ data: { id: 's1' } }).page), null);
  assert.deepEqual(readCurrent(fakePage({ data: { id: 's1' }, vm: { chapterId: 'c1' } }).page), { studyId: 's1', chapterId: 'c1' });
  assert.deepEqual(readCurrent(fakePage({ data: { id: 's1' }, vm: { chapterId: 'old' }, currentChapter: () => ({ id: 'c2' }) }).page),
    { studyId: 's1', chapterId: 'c2' });
});

test('readTreeRoot and readTitle degrade gracefully when the page is not what we expect', () => {
  assert.equal(readTreeRoot(fakePage().page), null);
  assert.equal(readTitle(fakePage().page), 'Study / chapter (rescued)');
  assert.equal(readTitle(fakePage({ data: { id: 's', name: 'Najdorf' }, currentChapter: () => ({ id: 'c', name: 'Main line' }) }).page),
    'Najdorf / Main line (rescued)');
});

test('hookStudyReload: waits for the study to exist, wraps onReload once, still calls the original', () => {
  const study: LichessStudyModel = { data: { id: 's' } };
  const { page, tick, cleared } = fakePage(study);
  let hits = 0;
  hookStudyReload(page, () => { hits++; });
  tick();
  assert.equal(study.onReload, undefined, 'nothing to hook yet');

  const calls: unknown[][] = [];
  study.onReload = (...args) => { calls.push(args); return 'result'; };
  tick();
  assert.equal(cleared.length, 1, 'polling stops once hooked');
  const wrapped = study.onReload;
  assert.equal(wrapped({ x: 1 }), 'result', 'return value of the original is preserved');
  assert.equal(hits, 1);
  assert.deepEqual(calls, [[{ x: 1 }]], 'arguments are passed through untouched');
  tick();
  assert.equal(study.onReload, wrapped, 'never double-wrapped');
});

test('hookStudyReload: a throwing callback never breaks the page; stop() restores the original', () => {
  const original = (): string => 'orig';
  const study: LichessStudyModel = { data: { id: 's' }, onReload: original };
  const { page } = fakePage(study);
  const warn = console.warn;
  console.warn = () => {};
  try {
    const stop = hookStudyReload(page, () => { throw new Error('boom'); });
    assert.notEqual(study.onReload, original);
    assert.equal(study.onReload?.(), 'orig');
    stop();
    assert.equal(study.onReload, original);
  } finally { console.warn = warn; }
});

test('hookStudyReload: stop() does not clobber a method someone else replaced afterwards', () => {
  const study: LichessStudyModel = { data: { id: 's' }, onReload: () => 'orig' };
  const { page } = fakePage(study);
  const stop = hookStudyReload(page, () => {});
  const theirs = (): string => 'theirs';
  study.onReload = theirs;
  stop();
  assert.equal(study.onReload, theirs);
});
