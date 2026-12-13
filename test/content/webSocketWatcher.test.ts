import test from 'node:test';
import assert from 'node:assert/strict';
import { LichessWebSocketWatcher } from '../../src/content/webSocketWatcher.ts';
import type { ILichessWebSocketHandlers } from '../../src/content/webSocketWatcher.ts';
import { isStudySocketUrl } from '../../src/lichess/study/editProtocol.ts';
import { FakeWebSocket } from '../helpers/fakes.ts';

const URL1 = 'wss://socket5.lichess.org/study/abc12345/socket/v6?sri=SRI1&v=7';

function recorder() {
  const log: string[] = [];
  const handlers: ILichessWebSocketHandlers = {
    onSend: (e) => log.push(`send:${String(e.data)}@${e.readyState}`),
    onOpen: (e) => log.push(`open:${e.alreadyOpen}`),
    onMessage: (e) => log.push(`message:${String(e.data)}`),
    onClose: (e) => log.push(`close:${e.code}`),
  };
  return { log, handlers };
}

const install = (WS: typeof FakeWebSocket, onError: (e: unknown) => void = () => {}): LichessWebSocketWatcher => {
  const watcher = new LichessWebSocketWatcher({ webSocketClass: WS as unknown as typeof WebSocket, filter: isStudySocketUrl, onError });
  watcher.install();
  return watcher;
};

test('reports frames and socket state, and never changes what send() does', () => {
  class WS extends FakeWebSocket {}
  const { log, handlers } = recorder();
  const watcher = install(WS);
  watcher.start(handlers);
  const ws = new WS(URL1, 1);
  ws.send('a');
  ws.receive('hello');
  ws.drop(1008);
  ws.send('b');                                   // sent into a CLOSED socket
  assert.deepEqual(ws.sent, ['a']);               // delivered exactly as before
  assert.deepEqual(ws.discarded, ['b']);          // discarded exactly as before
  assert.deepEqual(log, ['open:true', 'send:a@1', 'message:hello', 'close:1008', 'send:b@3']);
  watcher.uninstall();
  ws.send('c');
  assert.equal(log.length, 5, 'nothing is reported after uninstall');
  assert.deepEqual(ws.discarded, ['b', 'c'], 'and send() still behaves normally');
});

test('install() twice does not double-wrap send()', () => {
  class WS extends FakeWebSocket {}
  const { log, handlers } = recorder();
  const watcher = install(WS);
  watcher.install();
  watcher.start(handlers);
  new WS(URL1, 1).send('a');
  assert.deepEqual(log, ['open:true', 'send:a@1']);
  watcher.uninstall();
  assert.equal(WS.prototype.send, FakeWebSocket.prototype.send, 'the original send() is restored');
});

test('events that happen BEFORE start() are buffered and delivered, in order, once it is called', () => {
  class WS extends FakeWebSocket {}
  const { log, handlers } = recorder();
  const watcher = install(WS);                    // hooked immediately...
  const ws = new WS(URL1, 1);
  ws.send('first');                               // ...but the rest of the setup is not ready yet
  ws.receive('early');
  assert.deepEqual(ws.sent, ['first'], 'the page is never held up by us');
  assert.deepEqual(log, []);
  watcher.start(handlers);
  assert.deepEqual(log, ['open:true', 'send:first@1', 'message:early']);
  ws.send('second');
  assert.equal(log.at(-1), 'send:second@1', 'live delivery after start');
  watcher.uninstall();
});

test('the buffer is bounded: a long wait keeps only the newest events', () => {
  class WS extends FakeWebSocket {}
  const { log, handlers } = recorder();
  const watcher = install(WS);
  const ws = new WS(URL1, 1);
  for (let i = 0; i < 700; i++) ws.send(`m${i}`);
  watcher.start(handlers);
  assert.equal(log.length, 500);
  assert.equal(log.at(-1), 'send:m699@1');
  watcher.uninstall();
});

test('ignores non-study sockets entirely', () => {
  class WS extends FakeWebSocket {}
  const { log, handlers } = recorder();
  const watcher = install(WS);
  watcher.start(handlers);
  const lobby = new WS('wss://socket5.lichess.org/lobby/socket/v6', 1);
  lobby.send('x');
  lobby.receive('y');
  assert.deepEqual(log, []);
  assert.deepEqual(lobby.sent, ['x']);
  watcher.uninstall();
});

test('a throwing handler never breaks send(), and the error is reported', () => {
  class WS extends FakeWebSocket {}
  const errors: string[] = [];
  const watcher = install(WS, (e) => errors.push((e as Error).message));
  watcher.start({
    onSend: () => { throw new Error('boom'); },
    onOpen: () => {}, onMessage: () => {}, onClose: () => {},
  });
  const ws = new WS(URL1, 1);
  ws.send('hello');
  assert.deepEqual(ws.sent, ['hello']);
  assert.deepEqual(errors, ['boom']);
  watcher.uninstall();
});

test('the native error for sending while CONNECTING is preserved (we do not swallow it)', () => {
  class WS extends FakeWebSocket {}
  const watcher = install(WS);
  watcher.start(recorder().handlers);
  const ws = new WS(URL1, 0);
  assert.throws(() => ws.send('x'), /InvalidStateError/);
  watcher.uninstall();
});

test('each socket is only wired once, however many times it sends', () => {
  class WS extends FakeWebSocket {}
  const { log, handlers } = recorder();
  const watcher = install(WS);
  watcher.start(handlers);
  const ws = new WS(URL1, 1);
  ws.send('a'); ws.send('b'); ws.send('c');
  ws.receive('once');
  assert.equal(log.filter((l) => l.startsWith('message:')).length, 1);
  assert.equal(log.filter((l) => l.startsWith('open:')).length, 1);
  watcher.uninstall();
});
