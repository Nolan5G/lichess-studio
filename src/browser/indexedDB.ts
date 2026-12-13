//====================================================================================================
//  IndexedDB
//====================================================================================================
//
//    IndexedDB is a low-level, asynchronous, transactional NoSQL database built directly into web browsers.
//    It is used for storing structured client-side data.
//
//    Features:
//        - Large Capacity:  can store hundreds of MBs of data, exceeding the limit of 5 MB for `localStorage`.
//        - NoSQL / Object-Oriented:  stores JavaScript objects directly without requiring stringification.
//        - Asynchronous:  this runs outside the main browser thread to prevent UI lag or freezing.
//        - Transactional:  this wraps all operations in transactions to guarantee data integrity and rollback support.
//        - Indexes & Cursor Support:  supports indexing properties for faster lookups / cursors to iterate large record sets.
//
//    Use Cases:
//        - Offline-First Apps:  can store local app state, assets, and data so web apps work without an internet connection.
//        - Caching Data:  can save API responses or large datasets locally to speed up initial page loads.

export interface IIndexedDB
{
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
    keys(prefix?: string): Promise<string[]>;
}

export class IndexedDB implements IIndexedDB
{
    private readonly _db: Promise<IDBDatabase>;

    constructor(factory: IDBFactory, name: string)
    {
        this._db = new Promise<IDBDatabase>((resolve, reject) =>
        {
           const request = factory.open(name, 1);

           request.onupgradeneeded = () => { request.result.createObjectStore('kv'); };
           request.onsuccess = () => resolve(request.result);
           request.onerror = () => reject(request.error);
        });
    }

    private async request<T>(mode: IDBTransactionMode, make: (s: IDBObjectStore) => IDBRequest<T>): Promise<T>
    {
        const database = await this._db;

        return new Promise<T>((resolve, reject) =>
        {
           const transaction = database.transaction('kv', mode);
           const request = make(transaction.objectStore('kv'));

           transaction.oncomplete = () => resolve(request.result);
           transaction.onerror = () => reject(transaction.error);
           transaction.onabort = () => reject(transaction.error);
        });
    }

    public async get(key: string): Promise<string | null>
    {
        const v: unknown = await this.request('readonly', (storage) => storage.get(key));

        return typeof v === 'string' ? v : null;
    }

    public async set(key: string, value: string): Promise<void>
    {
        await this.request('readwrite', (storage) => storage.put(value, key));
    }

    public async delete(key: string): Promise<void>
    {
        await this.request('readwrite', (storage) => storage.delete(key));
    }

    public async keys(prefix = ''): Promise<string[]>
    {
        const keyRange = IDBKeyRange.bound(prefix, `${prefix}\uffff`);

        const allKeys = await this.request('readonly', (storage) => storage.getAllKeys(keyRange));

        return allKeys.map(String).sort();
    }
}