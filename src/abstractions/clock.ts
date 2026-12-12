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