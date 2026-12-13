/**
 *  Something worth counting in our communication with Lichess.
 */
export type UsageKind =
    | 'http-request'    // An HTTP request went out through the gate.
    | 'http-429'        // Lichess answered "Too Many Requests".
    | 'blocked'         // The gate refused to send a request.
    | 'trip'            // The tripwire tripped.
    | 'ws-1008'         // Lichess closed the socket for a policy violation (usually rate).
    | 'ws-send-page'    // The page sent a socket message.
    | 'ws-send-ours';   // We sent a socket message.

/**
 *  Specifies a service which can record "what happened" (see usageLog.ts).
 */
export interface IUsageRecorder
{
    record(kind: UsageKind, now: number, detail?: Record<string, unknown>): void;
}
