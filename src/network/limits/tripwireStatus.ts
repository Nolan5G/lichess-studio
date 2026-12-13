//====================================================================================================
//  Tripwire Status
//====================================================================================================
//
//    The state `Tripwire.status()` reports:  ok, paused until a known time, or stopped until resume().
//

/**
 *  No cooldown and not stopped.  Recent trips may still slow us down (see `rateFactor`).
 */
export interface TripOk
{
    state: 'ok';
    trips: number;
}

/**
 *  Paused until a known time.
 */
export interface TripCooldown
{
    state: 'cooldown';
    until: number;
    trips: number;
}

/**
 *  Stopped until a human calls resume().
 */
export interface TripStopped
{
    state: 'stopped';
    /**
     *  When the cooldown ends (it may already have);  resume() does not skip it.
     */
    until: number;
    trips: number;
}

/**
 *  The tripwire's state.  Switch on `state` to narrow it.
 */
export type TripStatus = TripOk | TripCooldown | TripStopped;
