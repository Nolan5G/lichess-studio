// Every HTTP request we make to Lichess goes through run(). Rules:
//   * ONE request at a time, across all tabs (shared lock)
//   * a minimum gap + jitter between requests, also shared across tabs
//   * our own hourly cap
//   * a 429 trips the tripwire; we never retry on our own ("fail closed")
//   * long waits are refused (GateBlockedError), never slept inside the lock

import type { HttpLimits, LimitsConfig } from './config.ts';
import { jitterMs } from './jitter.ts';
import type { IClock } from '../../abstractions/clock.ts';
import type { ILock } from '../../abstractions/lock.ts';
import type { IUsageRecorder } from '../../abstractions/usageRecorder.ts';
import type { ITripwire } from './tripwire.ts';
import type { ILocalStorageWithJson } from '../../browser/localStorage.ts';

const KEY = 'lsn:http:v1';
const LOCK = 'lsn:http-lock';
const HOUR = 3_600_000;

export type BlockReason = 'stopped' | 'cooldown' | 'hourly-cap' | 'gap';

export class GateBlockedError extends Error
{
    readonly reason: BlockReason;

    /** Epoch ms when it may work again, or null = needs a human (resume). */
    readonly retryAt: number | null;

    constructor(reason: BlockReason, retryAt: number | null)
    {
        super(`HTTP gate blocked: ${reason}`);
        this.name = 'GateBlockedError';
        this.reason = reason;
        this.retryAt = retryAt;
    }
}

export class RateLimitedError extends Error
{
    readonly retryAt: number;

    constructor(retryAt: number)
    {
        super('Lichess answered HTTP 429');
        this.name = 'RateLimitedError';
        this.retryAt = retryAt;
    }
}

/** The part of a fetch Response the gate looks at. */
export interface HttpResponseLike
{
    status: number;
    headers?: { get(name: string): string | null }
}

/** What would happen if a request wanted to start right now. */
export type Plan =
    | { action: 'go' }
    | { action: 'wait'; waitMs: number; reason: 'gap' }
    | { action: 'blocked'; reason: Exclude<BlockReason, 'gap'>; retryAt: number | null };

export function parseRetryAfter(value: string | null | undefined, now: number): number
{
    if (value === null || value === undefined)
    {
        return 0;
    }

    const s = value.trim();

    let ms = 0;

    if (/^\d+$/.test(s))
    {
        ms = Number(s) * 1000;
    }
    else
    {
        const at = Date.parse(s);
        if (!Number.isNaN(at)) ms = at - now;
    }

    return Math.min(Math.max(ms, 0), HOUR);
}

interface HttpState
{
    recent: number[];
    nextAt: number
}

export class HttpGate
{
    #cfg: HttpLimits;
    readonly #tripwire: ITripwire;
    #store: ILocalStorageWithJson;
    #locks: ILock;
    #clock: IClock;
    #random: () => number;
    #log: IUsageRecorder | null;

    constructor
    (
        { config, tripwire, store, locks, clock, random = Math.random, log = null }:
        {
            config: LimitsConfig;
            tripwire: ITripwire;
            store: ILocalStorageWithJson;
            locks: ILock;
            clock: IClock;
            random?: () => number;
            log?: IUsageRecorder | null;
        }
    )
    {
        this.#cfg = config.http;
        this.#tripwire = tripwire;
        this.#store = store;
        this.#locks = locks;
        this.#clock = clock;
        this.#random = random;
        this.#log = log;
    }

    #state(now: number): HttpState
    {
        const s = this.#store.readJson<HttpState>(KEY, { recent: [], nextAt: 0 });

        s.recent = s.recent.filter((ts) => now - ts < HOUR);

        return s;
    }

    plan(now: number): Plan
    {
        const t = this.#tripwire.status(now);

        if (t.state === 'stopped')
        {
            return { action: 'blocked', reason: 'stopped', retryAt: null };
        }

        if (t.state === 'cooldown')
        {
            return { action: 'blocked', reason: 'cooldown', retryAt: t.until };
        }

        const s = this.#state(now);
        const oldest = s.recent[0];

        if (s.recent.length >= this.#cfg.maxPerHour && oldest !== undefined)
        {
            return { action: 'blocked', reason: 'hourly-cap', retryAt: oldest + HOUR };
        }

        if (now < s.nextAt)
        {
            return { action: 'wait', waitMs: s.nextAt - now, reason: 'gap' };
        }

        return { action: 'go' };
    }

    run<T extends HttpResponseLike>(fn: () => Promise<T>, { label = 'request' }: { label?: string } = {}): Promise<T>
    {
        return this.#locks.request(LOCK, async () =>
        {
            for (let i = 0; ; i++) {

                const now = this.#clock.now();
                const p = this.plan(now);

                if (p.action === 'go')
                {
                    break;
                }

                if (p.action === 'blocked')
                {
                    this.#log?.record('blocked', now, { reason: p.reason });
                    throw new GateBlockedError(p.reason, p.retryAt);
                }

                if (p.waitMs > this.#cfg.maxInlineWaitMs || i >= 5)
                {
                    this.#log?.record('blocked', now, { reason: 'wait-too-long' });
                    throw new GateBlockedError('gap', now + p.waitMs);
                }

                await this.#clock.sleep(p.waitMs);
            }

            const start = this.#clock.now();

            const s = this.#state(start);
            s.recent.push(start);
            s.nextAt = start + this.#cfg.minGapMs / this.#tripwire.rateFactor(start) + jitterMs(this.#cfg, this.#random);

            this.#store.writeJson(KEY, s);

            this.#log?.record('http-request', start, { label });

            const res = await fn();

            if (res.status === 429)
            {
                const now = this.#clock.now();
                const retryAfterMs = parseRetryAfter(res.headers?.get('Retry-After'), now);

                this.#log?.record('http-429', now, { label });

                const t = this.#tripwire.trip('http-429', now, { cooldownMs: retryAfterMs });

                throw new RateLimitedError(t.until);
            }

            return res;
        });
    }
}
