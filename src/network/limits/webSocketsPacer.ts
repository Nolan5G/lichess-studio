// Decides WHEN we may send our own messages down the study websocket.
//
// The server gives each connection a budget (60 messages / 15 s) and closes the
// connection when it is exceeded. We keep a mirror of that budget, count the
// PAGE's own sends against it too (they spend the same credits), and only let
// our own sends through when all of these hold:
//   * no tripwire cooldown / stop is active
//   * the socket is open and has been open for a while (not flapping)
//   * at least minGap + a little random jitter has passed since ANY send
//   * fewer than our ceiling of sends happened in the last 15 s
//
// Pure logic: time and randomness are passed in; nothing here touches a socket.

import type { LimitsConfig, WsLimits } from './config.ts';
import { jitterMs } from './jitter.ts';
import type { UsageRecorder } from '../../abstractions/usageRecorder.ts';
import type { ITripwire } from './tripwire.ts';

export type CheckReason = 'ok' | 'stopped' | 'cooldown' | 'disconnected' | 'unstable' | 'gap' | 'window';

/** waitMs === null means "until something changes" (reconnect, resume), not "until a known time". */
export interface CheckResult
{
    ok: boolean;
    waitMs: number | null;
    reason: CheckReason
}

/**
 *  Specifies the study WebSocket send budget (see `WsPacer`).
 */
export interface IWsPacer
{
    onOpen(now: number, options?: { alreadyOpen?: boolean }): void;
    onClose(now: number, code: number): void;

    /**
     *  The page sent something on its own.  We cannot delay it, but it uses budget and pushes our next send back.
     */
    notePageSend(now: number): void;

    check(now: number): CheckResult;

    /**
     *  Check and, if allowed, reserve the slot immediately so two callers are never both told "go".
     */
    tryAcquire(now: number): CheckResult;

    inWindow(now: number): number;
}

export class WsPacer implements IWsPacer
{
    #cfg: WsLimits;
    readonly #tripwire: ITripwire;
    #random: () => number;
    #log: UsageRecorder | null;
    #sends: number[] = [];   // timestamps of every send on this connection (page + ours)
    #nextAt = 0;             // earliest time for our next send
    #connected = false;
    #openedAt = -Infinity;

    constructor
    (
        { config, tripwire, random = Math.random, log = null }:
        { config: LimitsConfig; tripwire: ITripwire; random?: () => number; log?: UsageRecorder | null }
    )
    {
        this.#cfg = config.ws;
        this.#tripwire = tripwire;
        this.#random = random;
        this.#log = log;
    }

    onOpen(now: number, { alreadyOpen = false }: { alreadyOpen?: boolean } = {}): void
    {
        this.#connected = true;
        this.#openedAt = alreadyOpen ? -Infinity : now;
    }

    onClose(now: number, code: number): void
    {
        this.#connected = false;

        // the server's "rate limit exceeded" close

        if (code === 1008)
        {
            this.#log?.record('ws-1008', now);
            this.#tripwire.trip('ws-1008', now);
        }
    }

    /** The page sent something on its own. We cannot delay it, but it uses budget and pushes our next send back. */
    notePageSend(now: number): void
    {
        this.#sends.push(now);
        this.#nextAt = Math.max(this.#nextAt, now + this.#gap(now));
        this.#log?.record('ws-send-page', now);
    }

    #gap(now: number): number
    {
        return this.#cfg.minGapMs / this.#tripwire.rateFactor(now) + jitterMs(this.#cfg, this.#random);
    }

    #prune(now: number): void
    {
        while (this.#sends.length > 0 && now - (this.#sends[0] ?? now) >= this.#cfg.windowMs)
        {
            this.#sends.shift();
        }
    }

    check(now: number): CheckResult
    {
        const t = this.#tripwire.status(now);

        if (t.state === 'stopped')
        {
            return { ok: false, waitMs: null, reason: 'stopped' };
        }

        if (t.state === 'cooldown')
        {
            return { ok: false, waitMs: t.until - now, reason: 'cooldown' };
        }

        if (!this.#connected)
        {
            return { ok: false, waitMs: null, reason: 'disconnected' };
        }

        const stableAt = this.#openedAt + this.#cfg.stableAfterOpenMs;

        if (now < stableAt)
        {
            return { ok: false, waitMs: stableAt - now, reason: 'unstable' };
        }

        if (now < this.#nextAt)
        {
            return { ok: false, waitMs: this.#nextAt - now, reason: 'gap' };
        }

        this.#prune(now);

        const ceiling = Math.max(1, Math.floor(this.#cfg.ourMaxInWindow * this.#tripwire.rateFactor(now)));

        if (this.#sends.length >= ceiling)
        {
            const mustExpire = this.#sends[this.#sends.length - ceiling] ?? now;
            return { ok: false, waitMs: mustExpire + this.#cfg.windowMs - now, reason: 'window' };
        }

        return { ok: true, waitMs: 0, reason: 'ok' };
    }

    /** Check and, if allowed, reserve the slot immediately so two callers are never both told "go". */
    tryAcquire(now: number): CheckResult
    {
        const c = this.check(now);

        if (c.ok)
        {
            this.#sends.push(now);
            this.#nextAt = now + this.#gap(now);
            this.#log?.record('ws-send-ours', now);
        }

        return c;
    }

    inWindow(now: number): number
    {
        this.#prune(now);

        return this.#sends.length;
    }
}
