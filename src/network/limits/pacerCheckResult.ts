//====================================================================================================
//  Pacer Check Result
//====================================================================================================
//
//    The answer `WsPacer.check()` gives to "may we send now?".
//

/**
 *  We may send right now.
 */
export interface CheckGo
{
    ok: true;
    reason: 'ok';
    waitMs: 0;
}

/**
 *  We may send after a known delay.
 */
export interface CheckWait
{
    ok: false;
    reason: 'cooldown' | 'unstable' | 'gap' | 'window';
    waitMs: number;
}

/**
 *  We may not send until something changes (a reconnect, or a human calling resume), so there is no known delay.
 */
export interface CheckBlocked
{
    ok: false;
    reason: 'stopped' | 'disconnected';
    waitMs: null;
}

/**
 *  The answer to "may we send now?".  Check `ok` (or switch on `reason`) to narrow it.
 */
export type CheckResult = CheckGo | CheckWait | CheckBlocked;

export type CheckReason = CheckResult['reason'];
