/**
 *  Specifies a named lock, primarily used to enforce "one request at a time" which must hold across ALL tabs (Web Locks).
 */
export interface ILock {
    request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

export class InProcessLock implements ILock
{
    private readonly _tails = new Map<string, Promise<void>>();

    public request<T>(name: string, callback: () => Promise<T>): Promise<T>
    {
        const previous = this._tails.get(name) ?? Promise.resolve();

        const run = previous.then(() => callback());

        this._tails.set(name, run.then(() => undefined, () => undefined));

        return run;
    }
}