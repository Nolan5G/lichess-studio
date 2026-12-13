import test from 'node:test';
import assert from 'node:assert/strict';
import type { IIndexedDB } from '../../src/browser/indexedDB.ts';
import { JsonRecordStore } from '../../src/browser/jsonRecordStore.ts';
import { MemoryAsyncStore } from '../helpers/fakes.ts';

interface Point { x: number; y: number }

const isPoint = (v: unknown): v is Point =>
  typeof v === 'object' && v !== null && typeof (v as Point).x === 'number' && typeof (v as Point).y === 'number';

const newStore = (storage: IIndexedDB = new MemoryAsyncStore(), onError?: (e: unknown) => void) =>
  new JsonRecordStore<Point>({ storage, prefix: 'pt:', isRecord: isPoint, ...(onError ? { onError } : {}) });

test('save + flush + loadAll round-trips records in key order, under the prefix only', async () => {
  const storage = new MemoryAsyncStore();
  await storage.set('other:1', '{"x":9,"y":9}');
  const store = newStore(storage);
  store.save('b', { x: 2, y: 2 });
  store.save('a', { x: 1, y: 1 });
  await store.flush();
  assert.deepEqual(await storage.keys('pt:'), ['pt:a', 'pt:b']);
  assert.deepEqual(await newStore(storage).loadAll(), [{ x: 1, y: 1 }, { x: 2, y: 2 }]);
});

test('loadAll skips records which are not JSON or fail validation', async () => {
  const storage = new MemoryAsyncStore();
  await storage.set('pt:1', '{not json');
  await storage.set('pt:2', '{"x":"one","y":1}');
  await storage.set('pt:3', '{"x":3,"y":3}');
  assert.deepEqual(await newStore(storage).loadAll(), [{ x: 3, y: 3 }]);
});

test('delete removes the record, and flush waits for it', async () => {
  const storage = new MemoryAsyncStore();
  const store = newStore(storage);
  store.save('a', { x: 1, y: 1 });
  await store.flush();
  void store.delete('a');
  await store.flush();
  assert.deepEqual(await storage.keys('pt:'), []);
});

test('storage failures never throw into the caller; they go to onError', async () => {
  const errors: unknown[] = [];
  const broken: IIndexedDB = {
    get: async () => null, keys: async () => [],
    set: async () => { throw new Error('disk full'); },
    delete: async () => { throw new Error('locked'); },
  };
  const store = newStore(broken, (e) => errors.push(e));
  store.save('a', { x: 1, y: 1 });
  await store.delete('a');
  await store.flush();
  assert.deepEqual(errors.map((e) => (e as Error).message), ['disk full', 'locked']);
});
