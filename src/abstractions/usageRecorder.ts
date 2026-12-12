/**
 *  Specifies a service which can record "what happened" (see usageLog.ts).
 */
export interface UsageRecorder {
    record(kind: string, now: number, detail?: Record<string, unknown>): void;
}
