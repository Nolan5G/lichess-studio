/**
 *  Specifies a provider of the current time and the ability to delay.
 *
 *  @Remarks  This is injected so tests can simulate both.
 */
export interface IClock
{
    now(): number;
    sleep(ms: number): Promise<void>;
}

/**
 *  The real clock:  `Date.now()` and `setTimeout`.
 */
export class SystemClock implements IClock
{
    public now(): number
    {
        return Date.now();
    }

    public sleep(ms: number): Promise<void>
    {
        return new Promise<void>((resolve) => { globalThis.setTimeout(resolve, ms); });
    }
}
