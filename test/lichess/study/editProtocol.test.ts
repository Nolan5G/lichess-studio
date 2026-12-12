import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EDIT_KINDS, asEchoData, asEditData, isEditKindName, isStudySocketUrl, sriFromUrl, studyIdFromUrl,
} from '../../../src/lichess/study/editProtocol.ts';

const URL1 = 'wss://socket5.lichess.org/study/abc12345/socket/v6?sri=SRI1&v=7';

test('URL helpers: study id, sri, and which sockets count as study sockets', () => {
  assert.equal(studyIdFromUrl(URL1), 'abc12345');
  assert.equal(sriFromUrl(URL1), 'SRI1');
  assert.equal(studyIdFromUrl(null), null);
  assert.equal(sriFromUrl('not a url'), null);
  assert.equal(isStudySocketUrl('wss://socket5.lichess.org/lobby/socket/v6'), false);
  assert.equal(isStudySocketUrl(URL1), true);
});

test('asEditData / asEchoData tolerate garbage', () => {
  assert.deepEqual(asEditData(null), {});
  assert.deepEqual(asEditData([1]), {});
  assert.deepEqual(asEchoData('x'), {});
  assert.equal(asEditData({ ch: 'c1' }).ch, 'c1');
});

test('every tracked edit kind has a label, and the ones we claim to handle are present', () => {
  assert.deepEqual(Object.keys(EDIT_KINDS).sort(), [
    'anaDrop', 'anaMove', 'deleteComment', 'deleteNode', 'forceVariation', 'promote',
    'setComment', 'setTag', 'shapes', 'toggleGlyph',
  ]);
  assert.equal(EDIT_KINDS.anaMove.label({ orig: 'e2', dest: 'e4' }), 'move e2e4');
  assert.equal(EDIT_KINDS.setComment.label({ text: 'x'.repeat(50) }), `comment "${'x'.repeat(30)}"`);
});

test('isEditKindName accepts only our own keys', () => {
  assert.equal(isEditKindName('anaMove'), true);
  assert.equal(isEditKindName('setPath'), false);
  assert.equal(isEditKindName('constructor'), false);
});

test('echo matching: position, chapter and connection id must all agree', () => {
  const kind = EDIT_KINDS.anaMove;
  const sent = { ch: 'c1', path: 'Bd', orig: 'e7', dest: 'e5' };
  const echo = (path: string, ch: string, s: string) => ({ p: { chapterId: ch, path }, w: { u: 'me', s } });
  assert.equal(kind.match(sent, echo('Bd', 'c1', 'SRI1'), 'SRI1'), true);
  assert.equal(kind.match(sent, echo('', 'c1', 'SRI1'), 'SRI1'), false);          // other position
  assert.equal(kind.match(sent, echo('Bd', 'c2', 'SRI1'), 'SRI1'), false);        // other chapter
  assert.equal(kind.match(sent, echo('Bd', 'c1', 'OTHER'), 'SRI1'), false);       // someone else's edit
  assert.equal(kind.match(sent, { p: { chapterId: 'c1', path: 'Bd' } }, 'SRI1'), true);  // no "w" (broadcast): accept
  assert.equal(kind.match(sent, echo('Bd', 'c1', 'OTHER'), null), true);          // sri unknown: cannot reject
});
