//====================================================================================================
//  Lichess Study - Edit Status
//====================================================================================================
//
//    Pure logic: what should the status banner say right now?
//
//    Priority (highest first):  stopped  >  rescued  >  offline  >  waiting  >  ok
//    A tripwire cooldown alone is not alarming, so the banner stays quiet for it.

import { WebSocketReadyState } from '../../browser/webSocketReadyState.ts';

export type SyncState = 'ok' | 'cooldown' | 'stopped';

export type StatusAction = 'resume' | 'copyPgn' | 'downloadPgn' | 'dismiss';

export type StatusCode = 'ok' | 'waiting' | 'offline' | 'rescued' | 'stopped';

export type StatusLevel = 'ok' | 'info' | 'warn' | 'danger';

export interface Status
{
    level: StatusLevel;
    code: StatusCode;
    text: string;
    actions: StatusAction[];
}

export interface StatusInput
{
    online?: boolean;
    webSocketReadyState?: number;
    unconfirmed?: number;
    rescues?: ReadonlyArray<{ edits: ReadonlyArray<unknown> }>;
    tripwire?: { state: SyncState };
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export function computeStatus({ online = true, webSocketReadyState = WebSocketReadyState.Open, unconfirmed = 0, rescues = [], tripwire = { state: 'ok' } }: StatusInput): Status
{
    if (tripwire.state === 'stopped')
    {
        return {
            level: 'danger',
            code: 'stopped',
            text: 'Automatic syncing is STOPPED after Lichess limited this connection. Nothing will be sent until you resume.',
            actions: ['resume'],
        };
    }

    if (rescues.length > 0)
    {
        const n = rescues.reduce((sum, r) => sum + r.edits.length, 0);

        return {
            level: 'danger',
            code: 'rescued',
            text: `${plural(n, 'edit')} did not reach Lichess. A copy of your chapter is saved on this computer.`,
            actions: ['copyPgn', 'downloadPgn', 'dismiss'],
        };
    }

    if (!online || webSocketReadyState !== WebSocketReadyState.Open)
    {
        return {
            level: 'warn',
            code: 'offline',
            text: `Offline: edits are NOT being saved to Lichess${unconfirmed ? ` (${unconfirmed} so far)` : ''}.`,
            actions: [],
        };
    }

    if (unconfirmed > 0)
    {
        return {
            level: 'info',
            code: 'waiting',
            text: `${plural(unconfirmed, 'recent edit')} not yet confirmed by Lichess.`,
            actions: [],
        };
    }

    return { level: 'ok', code: 'ok', text: '', actions: [] };
}
