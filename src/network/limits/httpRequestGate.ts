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
    public readonly reason: BlockReason;

    /** Epoch ms when it may work again, or null = needs a human (resume). */
    public readonly retryAt: number | null;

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
    public readonly retryAt: number;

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
    private readonly _cfg: HttpLimits;
    private readonly _tripwire: ITripwire;
    private readonly _store: ILocalStorageWithJson;
    private readonly _locks: ILock;
    private readonly _clock: IClock;
    private readonly _random: () => number;
    private readonly _log: IUsageRecorder | null;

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
        this._cfg = config.http;
        this._tripwire = tripwire;
        this._store = store;
        this._locks = locks;
        this._clock = clock;
        this._random = random;
        this._log = log;
    }

    private state(now: number): HttpState
    {
        const s = this._store.readJson<HttpState>(KEY, { recent: [], nextAt: 0 });

        s.recent = s.recent.filter((ts) => now - ts < HOUR);

        return s;
    }

    public plan(now: number): Plan
    {
        const t = this._tripwire.status(now);

        if (t.state === 'stopped')
        {
            return { action: 'blocked', reason: 'stopped', retryAt: null };
        }

        if (t.state === 'cooldown')
        {
            return { action: 'blocked', reason: 'cooldown', retryAt: t.until };
        }

        const s = this.state(now);
        const oldest = s.recent[0];

        if (s.recent.length >= this._cfg.maxPerHour && oldest !== undefined)
        {
            return { action: 'blocked', reason: 'hourly-cap', retryAt: oldest + HOUR };
        }

        if (now < s.nextAt)
        {
            return { action: 'wait', waitMs: s.nextAt - now, reason: 'gap' };
        }

        return { action: 'go' };
    }

    public run<T extends HttpResponseLike>(fn: () => Promise<T>, { label = 'request' }: { label?: string } = {}): Promise<T>
    {
        return this._locks.request(LOCK, async () =>
        {
            for (let i = 0; ; i++) {

                const now = this._clock.now();
                const p = this.plan(now);

                if (p.action === 'go')
                {
                    break;
                }

                if (p.action === 'blocked')
                {
                    this._log?.record('blocked', now, { reason: p.reason });
                    throw new GateBlockedError(p.reason, p.retryAt);
                }

                if (p.waitMs > this._cfg.maxInlineWaitMs || i >= 5)
                {
                    this._log?.record('blocked', now, { reason: 'wait-too-long' });
                    throw new GateBlockedError('gap', now + p.waitMs);
                }

                await this._clock.sleep(p.waitMs);
            }

            const start = this._clock.now();

            const s = this.state(start);
            s.recent.push(start);
            s.nextAt = start + this._cfg.minGapMs / this._tripwire.rateFactor(start) + jitterMs(this._cfg, this._random);

            this._store.writeJson(KEY, s);

            this._log?.record('http-request', start, { label });

            const res = await fn();

            if (res.status === 429)
            {
                const now = this._clock.now();
                const retryAfterMs = parseRetryAfter(res.headers?.get('Retry-After'), now);

                this._log?.record('http-429', now, { label });

                const t = this._tripwire.trip('http-429', now, { cooldownMs: retryAfterMs });

                throw new RateLimitedError(t.until);
            }

            return res;
        });
    }
}
