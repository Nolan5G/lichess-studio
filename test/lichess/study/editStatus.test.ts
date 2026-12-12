import test from 'node:test';
import assert from 'node:assert/strict';
import { computeStatus } from '../../../src/lichess/study/editStatus.ts';

test('status: priorities and wording', () => {
  assert.equal(computeStatus({}).level, 'ok');
  assert.equal(computeStatus({ unconfirmed: 2 }).code, 'waiting');
  assert.match(computeStatus({ unconfirmed: 1 }).text, /^1 recent edit not yet/);
  assert.equal(computeStatus({ webSocketReadyState: 3, unconfirmed: 3 }).code, 'offline');
  assert.match(computeStatus({ webSocketReadyState: 3, unconfirmed: 3 }).text, /NOT being saved.*3/);
  assert.equal(computeStatus({ online: false }).code, 'offline');
  const rescue = { edits: [{}, {}] };
  assert.equal(computeStatus({ webSocketReadyState: 3, rescues: [rescue] }).code, 'rescued');
  assert.deepEqual(computeStatus({ rescues: [rescue] }).actions, ['copyPgn', 'downloadPgn', 'dismiss']);
  assert.match(computeStatus({ rescues: [rescue] }).text, /^2 edits did not reach Lichess/);
  assert.match(computeStatus({ rescues: [{ edits: [{}] }] }).text, /^1 edit did not reach Lichess/);
  assert.equal(computeStatus({ rescues: [rescue], tripwire: { state: 'stopped' } }).code, 'stopped');
  assert.deepEqual(computeStatus({ tripwire: { state: 'stopped' } }).actions, ['resume']);
});

test('status: a cooldown alone is not alarming (the banner stays quiet)', () => {
  assert.equal(computeStatus({ tripwire: { state: 'cooldown' } }).code, 'ok');
});
