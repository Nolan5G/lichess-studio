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
import type { IUsageRecorder } from '../../abstractions/usageRecorder.ts';

const KEY = 'lsn:usage:v1';

const IMPORTANT = new Set(['trip', 'http-429', 'ws-1008', 'blocked']);

export interface UsageEvent
{
    at: number;
    kind: string;
    [detail: string]: unknown
}

interface Saved
{
    counts: Record<string, number>;
    events: UsageEvent[]
}

export class UsageLog implements IUsageRecorder
{
    #store: ILocalStorageWithJson;
    #max: number;
    counts: Record<string, number>;
    events: UsageEvent[];

    constructor({ store, maxEvents = 200 }: { store: ILocalStorageWithJson; maxEvents?: number })
    {
        this.#store = store;
        this.#max = maxEvents;

        const saved = this.#store.readJson<Saved | null>(KEY, null);

        this.counts = saved?.counts ?? {};
        this.events = saved?.events ?? [];
    }

    record(kind: string, now: number, detail: Record<string, unknown> = {}): void
    {
        this.counts[kind] = (this.counts[kind] ?? 0) + 1;

        this.events.push({ at: now, kind, ...detail });

        if (this.events.length > this.#max)
        {
            this.events.splice(0, this.events.length - this.#max);
        }

        if (IMPORTANT.has(kind))
        {
            this.persist();
        }
    }

    persist(): void
    {
        const saved: Saved = { counts: this.counts, events: this.events };

        this.#store.writeJson(KEY, saved);
    }

    summary(): { counts: Record<string, number>; recent: UsageEvent[] }
    {
        return { counts: { ...this.counts }, recent: this.events.slice(-20) };
    }
}
