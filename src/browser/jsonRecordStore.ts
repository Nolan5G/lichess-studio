//====================================================================================================
//  JSON Record Store
//====================================================================================================
//
//    A typed collection of JSON records in IndexedDB, all under one key prefix  (e.g. `rescue:<id>`).
//
//    - Reading validates every record, so a corrupt or out-of-date record is skipped instead of being
//      trusted as `T`.
//    - Writing happens in the background and never throws into the caller;  `flush()` waits for it.
//      Failures go to `onError`.

import type { IIndexedDB } from './indexedDB.ts';

export interface JsonRecordStoreOptions<T>
{
    storage: IIndexedDB;

    /**
     *  Prepended to every id to make the storage key, e.g.  `rescue:`.
     */
    prefix: string;

    /**
     *  Decides whether a parsed value really is a `T`.
     */
    isRecord: (value: unknown) => value is T;

    onError?: (error: unknown) => void;
}

export class JsonRecordStore<T>
{
    private readonly _storage: IIndexedDB;
    private readonly _prefix: string;
    private readonly _isRecord: (value: unknown) => value is T;
    private readonly _onError: (error: unknown) => void;
    private readonly _writes = new Set<Promise<void>>();

    constructor({ storage, prefix, isRecord, onError = () => {} }: JsonRecordStoreOptions<T>)
    {
        this._storage = storage;
        this._prefix = prefix;
        this._isRecord = isRecord;
        this._onError = onError;
    }

    /**
     *  @Returns  Every valid record, in key order.  Records which fail to parse or validate are skipped.
     */
    public async loadAll(): Promise<T[]>
    {
        const records: T[] = [];

        for (const key of await this._storage.keys(this._prefix))
        {
            const rawValue = await this._storage.get(key);

            if (!rawValue)
            {
                continue;
            }

            const record = this.parse(rawValue);

            if (record !== null)
            {
                records.push(record);
            }
        }

        return records;
    }

    /**
     *  Saves a record in the background.
     */
    public save(id: string, record: T): void
    {
        this.track(this._storage.set(this.keyOf(id), JSON.stringify(record)));
    }

    /**
     *  Deletes a record.  Awaiting is optional;  `flush()` also waits for it.
     */
    public delete(id: string): Promise<void>
    {
        return this.track(this._storage.delete(this.keyOf(id)));
    }

    /**
     *  Waits for every pending save and delete.
     */
    public async flush(): Promise<void>
    {
        await Promise.all([...this._writes]);
    }

    private keyOf(id: string): string
    {
        return `${this._prefix}${id}`;
    }

    private parse(rawValue: string): T | null
    {
        try
        {
            const value: unknown = JSON.parse(rawValue);

            return this._isRecord(value) ? value : null;
        }
        catch
        {
            return null;
        }
    }

    private track(write: Promise<void>): Promise<void>
    {
        const p: Promise<void> = write
            .catch((error: unknown) => { this._onError(error); })
            .finally(() => { this._writes.delete(p); });

        this._writes.add(p);

        return p;
    }
}
