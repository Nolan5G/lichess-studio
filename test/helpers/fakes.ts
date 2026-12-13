// Test doubles. Nothing here talks to a network or a real browser.
import type { Clock } from '../../src/abstractions/clock.ts';
import type { IIndexedDB } from '../../src/browser/indexedDB.ts';
import { LocalStorageWithJson } from '../../src/browser/localStorage.ts';
import type { WebSocketMessage } from '../../src/browser/webSocketMessage.ts';
import type { IStudyChapterCurrent, IStudyCurrentChapterSnapshot, IStudyPage } from '../../src/lichess/study/webPageModels.ts';

const microticks = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

/** A clock you control. sleep() only finishes when you advance() past it. */
export class FakeClock implements Clock {
  t: number;
  #timers: Array<{ at: number; resolve: () => void }> = [];
  constructor(start = 1_000_000) { this.t = start; }
  now = (): number => this.t;
  sleep = (ms: number): Promise<void> => new Promise<void>((resolve) => {
    this.#timers.push({ at: this.t + ms, resolve });
    this.#timers.sort((a, b) => a.at - b.at);
  });
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    for (;;) {
      await microticks();
      const next = this.#timers[0];
      if (!next || next.at > end) break;
      this.t = Math.max(this.t, next.at);
      this.#timers.shift();
      next.resolve();
    }
    await microticks();
    this.t = end;
  }
}

/** Deterministic random numbers (so "random" jitter is reproducible in tests). */
export function seededRandom(seed = 12345): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * A line-for-line replica of lila-ws's RateLimit (util/RateLimit.scala):
 *   if credits > 0: spend one, accept
 *   else if the interval has passed: refill, accept (this one is free)
 *   else: reject  -> the real server then closes the connection (1008)
 * The literal ping "p" is never counted.
 */
export class ServerRateLimit {
  readonly max: number;
  readonly intervalMs: number;
  credits: number;
  clearAt: number;
  constructor(now0: number, max = 60, intervalMs = 15_000) {
    this.max = max;
    this.intervalMs = intervalMs;
    this.credits = max;
    this.clearAt = now0 + intervalMs;
  }
  accept(now: number, msg = 'x'): boolean {
    if (msg === 'p') return true;
    if (this.credits > 0) { this.credits--; return true; }
    if (this.clearAt < now) { this.credits = this.max; this.clearAt = now + this.intervalMs; return true; }
    return false;
  }
}

type SocketEvent = { data?: unknown; code?: number };

/**
 * Behaves like a browser WebSocket where it matters for us: send() on a CLOSING
 * or CLOSED socket silently discards the data and does NOT throw.
 */
export class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  url: string;
  readyState: number;
  sent: string[] = [];
  discarded: string[] = [];
  #listeners: Record<string, Array<(ev: SocketEvent) => void>> = {};
  constructor(url: string, readyState = 1) { this.url = url; this.readyState = readyState; }
  addEventListener(type: string, fn: (ev: SocketEvent) => void): void { (this.#listeners[type] ??= []).push(fn); }
  #emit(type: string, ev: SocketEvent): void { for (const fn of this.#listeners[type] ?? []) fn(ev); }
  send(data: string): void {
    if (this.readyState === 0) throw new Error('InvalidStateError');
    if (this.readyState === 1) this.sent.push(data); else this.discarded.push(data);
  }
  open(): void { this.readyState = 1; this.#emit('open', {}); }
  receive(obj: unknown): void { this.#emit('message', { data: typeof obj === 'string' ? obj : JSON.stringify(obj) }); }
  drop(code = 1006): void { this.readyState = 3; this.#emit('close', { code }); }
}

/** Same interface as the browser's IndexedDB wrapper. */
export class MemoryAsyncStore implements IIndexedDB {
  #m = new Map<string, string>();
  async get(k: string): Promise<string | null> { return this.#m.get(k) ?? null; }
  async set(k: string, v: string): Promise<void> { this.#m.set(k, v); }
  async delete(k: string): Promise<void> { this.#m.delete(k); }
  async keys(prefix = ''): Promise<string[]> { return [...this.#m.keys()].filter((k) => k.startsWith(prefix)).sort(); }
}

/** The part of the browser's Storage that LocalStorageWithJson uses, kept in memory. */
export class MemoryStorage implements Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  #m = new Map<string, string>();
  getItem(k: string): string | null { return this.#m.get(k) ?? null; }
  setItem(k: string, v: string): void { this.#m.set(k, v); }
  removeItem(k: string): void { this.#m.delete(k); }
}

/** A LocalStorageWithJson backed by memory (each call is a fresh, empty "localStorage"). */
export const memoryLocalStorage = (): LocalStorageWithJson => new LocalStorageWithJson(new MemoryStorage());

/** Builds a WebSocketMessage the way the parser would produce it. */
export const message = (typeName: string, data?: unknown): WebSocketMessage =>
  (data === undefined ? { typeName } : { typeName, data });

export const okResponse = (): { status: number; headers: { get(n: string): string | null } } =>
  ({ status: 200, headers: { get: () => null } });

export const tooMany = (retryAfter: string | null): { status: number; headers: { get(n: string): string | null } } =>
  ({ status: 429, headers: { get: (h) => (h.toLowerCase() === 'retry-after' ? retryAfter : null) } });

/** A study page with a fixed current chapter; snapshots come from the function you give it. */
export class FakeStudyPage implements IStudyPage {
  readonly #current: IStudyChapterCurrent | null;
  readonly #snapshot: () => IStudyCurrentChapterSnapshot;
  constructor(current: IStudyChapterCurrent | null, snapshot: () => IStudyCurrentChapterSnapshot) {
    this.#current = current;
    this.#snapshot = snapshot;
  }
  currentChapter(): IStudyChapterCurrent | null { return this.#current; }
  takeSnapshot(): IStudyCurrentChapterSnapshot { return this.#snapshot(); }
}
