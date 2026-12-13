//====================================================================================================
//  Local Storage
//====================================================================================================
//
//    A client-side web API which lets websites save persistent key-value data directly inside a user's browser.
//    This data has no expiration date and persists until manually cleared.
//
//    Features:
//        - Persistent Storage:  no expiration date, persists until manually cleared.
//        - Origin Isolation:  storage is strictly scoped to a specific origin.  e.g. `http://` and `https://` do not match.
//        - String-Only Key-Value Pairs:  stored as UTF-16 strings.  Serialize with `JSON.stringify()` and deserialize with `JSON.parse()`.
//        - Generous Capacity:  most modern browsers provide 5 MB to 10 MB of storage per origin.
//        - Zero Network Overhead:  unlike cookies, this data stays strictly with the client and does not auto-attach to HTTP requests.
//        - Simple Synchronous API:  use the `Window.localStorage` object with methods like `setItem`, `getItem`, `removeItem`, and `clear`.
//
//    Use Cases:
//        - UI Preferences
//        - Draft & Form Recovery
//        - Dismissed UI States
//        - Lightweight Client Caching
//        - Guest Shopping Carts

export interface ILocalStorageWithJson {
    get(key: string): string | null;
    set(key: string, value: string): void;
    remove(key: string): void;
    readJson<T>(key: string, fallback: T): T;
    writeJson<T>(key: string, value: T): void;
}

export class LocalStorageWithJson implements ILocalStorageWithJson
{
    private readonly _storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

    constructor(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = window.localStorage)
    {
        this._storage = storage;
    }

    public get(key: string): string | null
    {
        try
        {
            return this._storage.getItem(key);
        }
        catch
        {
            return null;
        }
    }

    public set(key: string, value: string): void
    {
        try
        {
            this._storage.setItem(key, value);
        }
        catch
        {
            // Ignore QuotaExceededError or SecurityError
        }
    }

    public remove(key: string): void
    {
        try
        {
            this._storage.removeItem(key);
        }
        catch
        {
            // Ignore SecurityError
        }
    }

    public readJson<T>(key: string, fallback: T): T
    {
        try
        {
            const rawValue = this.get(key);

            if (rawValue === null)
            {
                return fallback;
            }

            const jsonValue = JSON.parse(rawValue) as T | null;

            return jsonValue ?? fallback;
        }
        catch
        {
            return fallback;
        }
    }

    public writeJson<T>(key: string, value: T): void
    {
        if (value === undefined)
        {
            this.remove(key);
            return;
        }

        const jsonValue = JSON.stringify(value);

        this.set(key, jsonValue);
    }
}