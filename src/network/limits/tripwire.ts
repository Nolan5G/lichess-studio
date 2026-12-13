//====================================================================================================
//  Rate Limit Tripwire
//====================================================================================================
//
//    The "fail closed" switch.
//
//    Any HTTP 429 response or forced disconnect is a sign we were already TOO close to the limit.
//    We should try to stop and stay stopped in the aftermath.
//
//    First Trip           |  Cooldown ( >= 60 seconds, or Retry-After if longer ), then half speed.
//    Second Trip < 1 hour |  STOPPED until a human calls resume()
//    Resume               |  Clears "stopped" only;  the cooldown still applies and trips are remembered.
//
//    The tripwire state lives in shared storage and is re-read on every call.
//    A trip in one tab immediately applies to every other tab, and survives page reloads.
//

import type { TripwireLimits } from './config.ts';
import type { IUsageRecorder } from '../../abstractions/usageRecorder.ts';
import type { ILocalStorageWithJson } from '../../browser/localStorage.ts';
import type { TripCooldown, TripStatus, TripStopped } from './tripwireStatus.ts';

const KEY = 'lsn:tripwire:v1';

interface TripState
{
    trips: Array<{ at: number; kind: string }>;
    cooldownUntil: number;
    stopped: boolean
}

/**
 *  Specifies the shared "fail closed" switch (see `Tripwire`).
 */
export interface ITripwire
{
    /**
     *  Records a 429 / forced disconnect.  Always leaves the tripwire in a cooldown, or stopped.
     */
    trip(kind: string, now: number, options?: { cooldownMs?: number }): TripCooldown | TripStopped;
    status(now: number): TripStatus;

    /**
     *  1 normally;  reduced while a recent trip is remembered.  Gaps are divided by this.
     */
    rateFactor(now: number): number;

    resume(now: number): TripStatus;
}

export class Tripwire implements ITripwire
{
    private readonly _store: ILocalStorageWithJson;
    private readonly _cfg: TripwireLimits;
    private readonly _log: IUsageRecorder | null;

    constructor({ store, config, log = null }: { store: ILocalStorageWithJson; config: { tripwire: TripwireLimits }; log?: IUsageRecorder | null })
    {
        this._store = store;
        this._cfg = config.tripwire;
        this._log = log;
    }

    private load(now: number): TripState
    {
        const s = this._store.readJson<TripState>(KEY, { trips: [], cooldownUntil: 0, stopped: false });

        s.trips = s.trips.filter((t) => now - t.at < this._cfg.repeatWindowMs);

        return s;
    }

    public trip(kind: string, now: number, { cooldownMs = 0 }: { cooldownMs?: number } = {}): TripCooldown | TripStopped
    {
        const s = this.load(now);

        s.trips.push({ at: now, kind });
        s.cooldownUntil = Math.max(s.cooldownUntil, now + Math.max(this._cfg.cooldownMs, cooldownMs));

        if (s.trips.length >= this._cfg.stopAfterTrips)
        {
            s.stopped = true;
        }

        this._store.writeJson(KEY, s);

        this._log?.record('trip', now, { kind, stopped: s.stopped });

        return s.stopped
            ? { state: 'stopped', until: s.cooldownUntil, trips: s.trips.length }
            : { state: 'cooldown', until: s.cooldownUntil, trips: s.trips.length };
    }

    public status(now: number): TripStatus
    {
        const s = this.load(now);

        if (s.stopped)
        {
            return { state: 'stopped', until: s.cooldownUntil, trips: s.trips.length };
        }

        if (now < s.cooldownUntil)
        {
            return { state: 'cooldown', until: s.cooldownUntil, trips: s.trips.length };
        }

        return { state: 'ok', trips: s.trips.length };
    }

    /** 1 normally; reduced while a recent trip is remembered. Gaps are divided by this. */
    public rateFactor(now: number): number
    {
        return this.load(now).trips.length > 0 ? this._cfg.rateFactorAfterTrip : 1;
    }

    public resume(now: number): TripStatus
    {
        const s = this.load(now);

        s.stopped = false;

        this._store.writeJson(KEY, s);

        return this.status(now);
    }
}