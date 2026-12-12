//====================================================================================================
//  Limit Configurations
//====================================================================================================
//
//    This configures our self-policing rules used to try remaining within Lichess's limitations.
//
//    The values in this file don't necessarily reflect Lichess's limits or policies.
//    Our goal is enforce slightly stricter constraints to avoid IP bans or rate limit timeouts.
//
//    References (as of 11/1/2026):
//        * lila-ws / Controller.study:
//            The study websocket allows 60 messages per 15 seconds per connection.
//            Crossing the limit makes the server CLOSE the connection (close code 1008).
//            A ping "p" is free; everything else is counted.
//        * Lichess Client:
//            The website and mobile app seem to throttle study edits to 1 per 500 ms (comments, glyphs, tags).
//            Sync-mode navigation is throttled to 1 per 300 ms.
//        * Lichess API Documentation:
//            If we use the Lichess public API, then it is recommended to only make one request at a time.
//            Also after any HTTP response code of 429, we should wait a full minute before resuming.
//            Otherwise we risk longer timeouts or potentially an ban if repeatedly offending.
//

export interface WsLimits
{
    serverBudget: number;      // what the server allows (documentation only)
    windowMs: number;          // ...per this long
    ourMaxInWindow: number;    // OUR ceiling, counting the page's own sends too
    minGapMs: number;          // never faster than Lichess's own client
    jitterMinMs: number;       // random extra delay, added never subtracted
    jitterMaxMs: number;
    stableAfterOpenMs: number; // wait this long after a (re)connect before sending
}

export interface HttpLimits {
    minGapMs: number;
    jitterMinMs: number;
    jitterMaxMs: number;
    maxPerHour: number;        // our own cap (not a Lichess number)
    maxInlineWaitMs: number;   // longer waits are refused instead of slept
}

export interface TripwireLimits {
    cooldownMs: number;        // minimum pause after any 429 / forced disconnect
    repeatWindowMs: number;    // how long a "trip" is remembered
    stopAfterTrips: number;    // this many trips inside the window => stop until resume()
    rateFactorAfterTrip: number; // run at this fraction of normal speed while a trip is remembered
}

export interface LimitsConfig { ws: WsLimits; http: HttpLimits; tripwire: TripwireLimits }
export type ConfigOverrides = { [K in keyof LimitsConfig]?: Partial<LimitsConfig[K]> };

/**
 *  This is the actual limit configurations.
 */
export const DEFAULTS: LimitsConfig = Object.freeze({
    ws: Object.freeze({
        serverBudget: 60,
        windowMs: 15_000,
        ourMaxInWindow: 30,
        minGapMs: 500,
        jitterMinMs: 25,
        jitterMaxMs: 100,
        stableAfterOpenMs: 12_000,
    }),
    http: Object.freeze({
        minGapMs: 1_000,
        jitterMinMs: 25,
        jitterMaxMs: 100,
        maxPerHour: 60,
        maxInlineWaitMs: 5_000,
    }),
    tripwire: Object.freeze({
        cooldownMs: 60_000,
        repeatWindowMs: 3_600_000,
        stopAfterTrips: 2,
        rateFactorAfterTrip: 0.5,
    }),
});

export function resolveConfig(overrides: ConfigOverrides = {}): LimitsConfig {
    return {
        ws: { ...DEFAULTS.ws, ...overrides.ws },
        http: { ...DEFAULTS.http, ...overrides.http },
        tripwire: { ...DEFAULTS.tripwire, ...overrides.tripwire },
    };
}
