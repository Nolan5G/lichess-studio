/**
 *  Specifies a service which can record "what happened" (see usageLog.ts).
 */
export interface IUsageRecorder {
    record(kind: string, now: number, detail?: Record<string, unknown>): void;
}
