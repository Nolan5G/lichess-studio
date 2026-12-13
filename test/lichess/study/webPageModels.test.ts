import test from 'node:test';
import assert from 'node:assert/strict';
import { LichessStudyPage } from '../../../src/lichess/study/webPageModels.ts';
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

const studyPage = (study?: LichessStudyModel): LichessStudyPage => new LichessStudyPage(fakePage(study).page);

test('currentChapter: needs both study and chapter; prefers currentChapter() over vm', () => {
  assert.equal(studyPage().currentChapter(), null);
  assert.equal(studyPage({ data: { id: 's1' } }).currentChapter(), null);
  assert.deepEqual(studyPage({ data: { id: 's1' }, vm: { chapterId: 'c1' } }).currentChapter(), { studyId: 's1', chapterId: 'c1' });
  assert.deepEqual(studyPage({ data: { id: 's1' }, vm: { chapterId: 'old' }, currentChapter: () => ({ id: 'c2' }) }).currentChapter(),
    { studyId: 's1', chapterId: 'c2' });
});

test('treeRoot and title degrade gracefully when the page is not what we expect', () => {
  assert.equal(studyPage().treeRoot(), null);
  assert.equal(studyPage().title(), 'Study / chapter (rescued)');
  assert.equal(studyPage({ data: { id: 's', name: 'Najdorf' }, currentChapter: () => ({ id: 'c', name: 'Main line' }) }).title(),
    'Najdorf / Main line (rescued)');
});

test('takeSnapshot: throws when the tree is missing; otherwise gives PGN + tree for the current chapter', () => {
  assert.throws(() => studyPage().takeSnapshot(), /analysis tree not available/);
  const snapshot = studyPage({ data: { id: 's', name: 'Najdorf' }, vm: { chapterId: 'c1' } }).takeSnapshot();
  assert.equal(snapshot.studyId, 's');
  assert.equal(snapshot.chapterId, 'c1');
  assert.match(snapshot.pgn, /\[Event "Najdorf \/ chapter \(rescued\)"\]/);
  assert.deepEqual(JSON.parse(snapshot.treeJson), { ply: 0, fen: 'x' });
});

test('hookReload: waits for the study to exist, wraps onReload once, still calls the original', () => {
  const study: LichessStudyModel = { data: { id: 's' } };
  const { page, tick, cleared } = fakePage(study);
  let hits = 0;
  new LichessStudyPage(page).hookReload(() => { hits++; });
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

test('hookReload: a throwing callback never breaks the page; dispose() restores the original', () => {
  const original = (): string => 'orig';
  const study: LichessStudyModel = { data: { id: 's' }, onReload: original };
  const { page } = fakePage(study);
  const warn = console.warn;
  console.warn = () => {};
  try {
    const hook = new LichessStudyPage(page).hookReload(() => { throw new Error('boom'); });
    assert.notEqual(study.onReload, original);
    assert.equal(study.onReload?.(), 'orig');
    hook.dispose();
    assert.equal(study.onReload, original);
  } finally { console.warn = warn; }
});

test('hookReload: dispose() does not clobber a method someone else replaced afterwards', () => {
  const study: LichessStudyModel = { data: { id: 's' }, onReload: () => 'orig' };
  const { page } = fakePage(study);
  const hook = new LichessStudyPage(page).hookReload(() => {});
  const theirs = (): string => 'theirs';
  study.onReload = theirs;
  hook.dispose();
  assert.equal(study.onReload, theirs);
});

test('hookReload: dispose() before the study exists stops polling', () => {
  const { page, cleared } = fakePage();
  const hook = new LichessStudyPage(page).hookReload(() => {});
  hook.dispose();
  assert.equal(cleared.length, 1);
});
