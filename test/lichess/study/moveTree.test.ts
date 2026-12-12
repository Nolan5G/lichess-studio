import test from 'node:test';
import assert from 'node:assert/strict';
import { serializeTree, treeToPgn } from '../../../src/lichess/study/moveTree.ts';
import type { TreeNode } from '../../../src/lichess/study/moveTree.ts';

const STD = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('treeToPgn: moves, variations, comments, glyphs, shapes; computer nodes are skipped', () => {
  const root: TreeNode = { ply: 0, fen: STD, children: [
    { ply: 1, fen: '', san: 'e4', glyphs: [{ id: 1, symbol: '!' }], children: [
      { ply: 2, fen: '', san: 'e5', comments: [{ id: 'k', by: 'me', text: 'Open game' }],
        shapes: [{ brush: 'red', orig: 'e5' }, { brush: 'green', orig: 'g1', dest: 'f3' }],
        children: [{ ply: 3, fen: '', san: 'Nf3' }, { ply: 3, fen: '', san: 'Qh5', comp: true }] },
      { ply: 2, fen: '', san: 'c5' },
    ] },
    { ply: 1, fen: '', san: 'd4', children: [{ ply: 2, fen: '', san: 'd5' }] },
  ] };
  assert.equal(treeToPgn(root, { headers: { Event: 'Test' } }),
    '[Event "Test"]\n[Site "lichess.org"]\n[Result "*"]\n\n' +
    '1.e4 $1 (1.d4 d5) 1...e5 {Open game} {[%csl Re5][%cal Gg1f3]} (1...c5) 2.Nf3 *\n');
});

test('treeToPgn: braces in comments are neutralised; custom start gets SetUp/FEN and black-first numbering', () => {
  const fen = 'r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 10';
  const root: TreeNode = { ply: 19, fen, comments: [{ id: 'k', by: 'me', text: 'start {here}' }], children: [{ ply: 20, fen: '', san: 'O-O' }] };
  const pgn = treeToPgn(root);
  assert.match(pgn, /\[SetUp "1"\]\n\[FEN "r3k2r\/8\/8\/8\/8\/8\/8\/R3K2R b KQkq - 0 10"\]/);
  assert.match(pgn, /\{start \(here\)\} 10\.\.\.O-O \*/);
});

test('treeToPgn: an empty tree is still a valid PGN', () => {
  assert.equal(treeToPgn({ ply: 0, fen: STD }), '[Event "Rescued study chapter"]\n[Site "lichess.org"]\n[Result "*"]\n\n*\n');
});

test('treeToPgn: quotes in headers cannot break the tag syntax', () => {
  assert.match(treeToPgn({ ply: 0, fen: STD }, { headers: { Event: 'My "best" lines' } }), /\[Event "My 'best' lines"\]/);
});

test('serializeTree drops engine data and functions but keeps the edits', () => {
  const root = { ply: 0, fen: STD, ceval: { huge: 1 }, pos: () => 1,
    children: [{ ply: 1, fen: '', san: 'e4', eval: { x: 1 }, comments: [{ id: 'k', by: 'me', text: 'a' }] }] } as unknown as TreeNode;
  const parsed = JSON.parse(serializeTree(root)) as { ceval?: unknown; children: Array<{ eval?: unknown; comments: Array<{ text: string }> }> };
  assert.equal(parsed.ceval, undefined);
  assert.equal(parsed.children[0]?.eval, undefined);
  assert.equal(parsed.children[0]?.comments[0]?.text, 'a');
});
