//====================================================================================================
//
//====================================================================================================
//
//
//

import type { ILock } from '../abstractions/lock.ts';

export class WebLock implements ILock
{
    private readonly _lockManager: LockManager;

    constructor(lockManager: LockManager = navigator.locks)
    {
        if(!lockManager)
        {
            throw new Error("Web Locks API is not supported in this context.");
        }

        this._lockManager = lockManager;
    }

    public request<T>(name: string, callback: () => Promise<T>): Promise<T>
    {
        return this._lockManager.request(name, callback) as Promise<T>;
    }
}