//====================================================================================================
//  Usage Log
//====================================================================================================
//
//    A local record of how much we have talked to Lichess.
//
//    It exists so that
//      (a) We can see our own communication footprint.
//      (b) If we ever ask Lichess for their blessing, we have some evidence.
//

import type { ILocalStorageWithJson } from '../../browser/localStorage.ts';
import type { IUsageRecorder, UsageKind } from '../../abstractions/usageRecorder.ts';

const KEY = 'lsn:usage:v1';

/**
 *  Kinds which are saved at once;  the rest wait for the next `persist()`.
 */
const IMPORTANT: ReadonlySet<UsageKind> = new Set<UsageKind>(['trip', 'http-429', 'ws-1008', 'blocked']);

export type UsageCounts = Partial<Record<UsageKind, number>>;

export interface UsageEvent
{
    at: number;
    kind: UsageKind;
    [detail: string]: unknown
}

export interface UsageSummary
{
    counts: UsageCounts;
    recent: UsageEvent[];
}

interface Saved
{
    counts: UsageCounts;
    events: UsageEvent[]
}

export class UsageLog implements IUsageRecorder
{
    private readonly _store: ILocalStorageWithJson;
    private readonly _max: number;
    private readonly _counts: UsageCounts;
    private readonly _events: UsageEvent[];

    constructor({ store, maxEvents = 200 }: { store: ILocalStorageWithJson; maxEvents?: number })
    {
        this._store = store;
        this._max = maxEvents;

        const saved = this._store.readJson<Saved | null>(KEY, null);

        this._counts = saved?.counts ?? {};
        this._events = saved?.events ?? [];
    }

    public record(kind: UsageKind, now: number, detail: Record<string, unknown> = {}): void
    {
        this._counts[kind] = (this._counts[kind] ?? 0) + 1;

        this._events.push({ at: now, kind, ...detail });

        if (this._events.length > this._max)
        {
            this._events.splice(0, this._events.length - this._max);
        }

        if (IMPORTANT.has(kind))
        {
            this.persist();
        }
    }

    public persist(): void
    {
        const saved: Saved = { counts: this._counts, events: this._events };

        this._store.writeJson(KEY, saved);
    }

    /**
     *  A copy of the counts and the 20 most recent events.
     */
    public summary(): UsageSummary
    {
        return { counts: { ...this._counts }, recent: this._events.slice(-20) };
    }
}
