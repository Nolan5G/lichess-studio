//====================================================================================================
//
//====================================================================================================
//
//
//

import type { ILock } from '../abstractions/lock.ts';

export class WebLock implements ILock
{
    private readonly lockManager: LockManager;

    constructor(lockManager: LockManager = navigator.locks)
    {
        if(!lockManager)
        {
            throw new Error("Web Locks API is not supported in this context.");
        }

        this.lockManager = lockManager;
    }

    public request<T>(name: string, callback: () => Promise<T>): Promise<T>
    {
        return this.lockManager.request(name, callback) as Promise<T>;
    }
}