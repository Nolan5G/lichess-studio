import test from 'node:test';
import assert from 'node:assert/strict';
import { flattenWebSocketMessages, parseWebSocketMessage } from '../../src/browser/webSocketMessage.ts';

test('parseWebSocketMessage: pings, junk and non-messages give null; real messages parse', () => {
  assert.equal(parseWebSocketMessage('p'), null);
  assert.equal(parseWebSocketMessage('0'), null);
  assert.equal(parseWebSocketMessage('{not json'), null);
  assert.equal(parseWebSocketMessage('{"d":{}}'), null);       // no "t"
  assert.equal(parseWebSocketMessage('[1,2]'), null);
  assert.equal(parseWebSocketMessage(42), null);
});

test('parseWebSocketMessage renames the wire fields {t, d, v}', () => {
  assert.deepEqual(parseWebSocketMessage('{"t":"anaMove","d":{"a":1}}'), { typeName: 'anaMove', data: { a: 1 } });
  assert.deepEqual(parseWebSocketMessage('{"t":"addNode","d":{},"v":7}'), { typeName: 'addNode', data: {}, versionNumber: 7 });
  assert.deepEqual(parseWebSocketMessage('{"t":"x","v":"nope"}'), { typeName: 'x' });
});

test('flattenWebSocketMessages unpacks nested batches and ignores malformed entries', () => {
  const nested = parseWebSocketMessage(JSON.stringify({ t: 'batch', d: [{ t: 'a' }, 'junk', { t: 'batch', d: [{ t: 'b', d: 1 }] }, { nope: 1 }] }));
  assert.deepEqual(flattenWebSocketMessages(nested), [{ typeName: 'a' }, { typeName: 'b', data: 1 }]);
  assert.deepEqual(flattenWebSocketMessages(null), []);
});
