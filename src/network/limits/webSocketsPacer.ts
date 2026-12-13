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
import type { IUsageRecorder } from '../../abstractions/usageRecorder.ts';
import type { ITripwire } from './tripwire.ts';
import type { CheckResult } from './pacerCheckResult.ts';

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
    private readonly _cfg: WsLimits;
    private readonly _tripwire: ITripwire;
    private readonly _random: () => number;
    private readonly _log: IUsageRecorder | null;
    private readonly _sends: number[] = [];   // timestamps of every send on this connection (page + ours)
    private _nextAt = 0;             // earliest time for our next send
    private _connected = false;
    private _openedAt = -Infinity;

    constructor
    (
        { config, tripwire, random = Math.random, log = null }:
        { config: LimitsConfig; tripwire: ITripwire; random?: () => number; log?: IUsageRecorder | null }
    )
    {
        this._cfg = config.ws;
        this._tripwire = tripwire;
        this._random = random;
        this._log = log;
    }

    public onOpen(now: number, { alreadyOpen = false }: { alreadyOpen?: boolean } = {}): void
    {
        this._connected = true;
        this._openedAt = alreadyOpen ? -Infinity : now;
    }

    public onClose(now: number, code: number): void
    {
        this._connected = false;

        // the server's "rate limit exceeded" close

        if (code === 1008)
        {
            this._log?.record('ws-1008', now);
            this._tripwire.trip('ws-1008', now);
        }
    }

    /** The page sent something on its own. We cannot delay it, but it uses budget and pushes our next send back. */
    public notePageSend(now: number): void
    {
        this._sends.push(now);
        this._nextAt = Math.max(this._nextAt, now + this.gap(now));
        this._log?.record('ws-send-page', now);
    }

    private gap(now: number): number
    {
        return this._cfg.minGapMs / this._tripwire.rateFactor(now) + jitterMs(this._cfg, this._random);
    }

    private prune(now: number): void
    {
        while (this._sends.length > 0 && now - (this._sends[0] ?? now) >= this._cfg.windowMs)
        {
            this._sends.shift();
        }
    }

    public check(now: number): CheckResult
    {
        const t = this._tripwire.status(now);

        if (t.state === 'stopped')
        {
            return { ok: false, waitMs: null, reason: 'stopped' };
        }

        if (t.state === 'cooldown')
        {
            return { ok: false, waitMs: t.until - now, reason: 'cooldown' };
        }

        if (!this._connected)
        {
            return { ok: false, waitMs: null, reason: 'disconnected' };
        }

        const stableAt = this._openedAt + this._cfg.stableAfterOpenMs;

        if (now < stableAt)
        {
            return { ok: false, waitMs: stableAt - now, reason: 'unstable' };
        }

        if (now < this._nextAt)
        {
            return { ok: false, waitMs: this._nextAt - now, reason: 'gap' };
        }

        this.prune(now);

        const ceiling = Math.max(1, Math.floor(this._cfg.ourMaxInWindow * this._tripwire.rateFactor(now)));

        if (this._sends.length >= ceiling)
        {
            const mustExpire = this._sends[this._sends.length - ceiling] ?? now;
            return { ok: false, waitMs: mustExpire + this._cfg.windowMs - now, reason: 'window' };
        }

        return { ok: true, waitMs: 0, reason: 'ok' };
    }

    /** Check and, if allowed, reserve the slot immediately so two callers are never both told "go". */
    public tryAcquire(now: number): CheckResult
    {
        const c = this.check(now);

        if (c.ok)
        {
            this._sends.push(now);
            this._nextAt = now + this.gap(now);
            this._log?.record('ws-send-ours', now);
        }

        return c;
    }

    public inWindow(now: number): number
    {
        this.prune(now);

        return this._sends.length;
    }
}
