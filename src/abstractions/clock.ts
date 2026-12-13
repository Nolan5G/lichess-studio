/**
 *  Specifies a provider of the current time and the ability to delay.
 *
 *  @Remarks  This is injected so tests can simulate both.
 */
export interface Clock
{
    now(): number;
    sleep(ms: number): Promise<void>;
}

/**
 *  The real clock:  `Date.now()` and `setTimeout`.
 */
export class SystemClock implements Clock
{
    now(): number
    {
        return Date.now();
    }

    sleep(ms: number): Promise<void>
    {
        return new Promise<void>((resolve) => { globalThis.setTimeout(resolve, ms); });
    }
}
