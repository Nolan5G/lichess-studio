//====================================================================================================
//  Study Safety Net
//====================================================================================================
//
//    Connects the parts:  socket events -> journal, guard, pacer -> status.
//
//    Everything it touches is passed in, so tests can drive it with fakes and a fake clock.
//    It never touches the browser itself (see `safetyNetRuntime.ts` for that).
//

import type { IClock } from '../abstractions/clock.ts';
import { parseWebSocketMessage } from '../browser/webSocketMessage.ts';
import { WebSocketReadyState } from '../browser/webSocketReadyState.ts';
import type { IStudyEditGuard, RescueRecord } from '../lichess/study/editGuard.ts';
import type { IStudyEditJournal } from '../lichess/study/editJournal.ts';
import { sriFromUrl, studyIdFromUrl } from '../lichess/study/editProtocol.ts';
import { computeStatus } from '../lichess/study/editStatus.ts';
import type { Status } from '../lichess/study/editStatus.ts';
import type { IStudyPage } from '../lichess/study/webPageModels.ts';
import type { ITripwire } from '../network/limits/tripwire.ts';
import type { TripStatus } from '../network/limits/tripwireStatus.ts';
import type { IWsPacer } from '../network/limits/webSocketsPacer.ts';
import type {
    ILichessWebSocketHandlers,
    WatchedLichessWebSocketClose,
    WatchedLichessWebSocketMessage,
    WatchedLichessWebSocketOpen,
    WatchedLichessWebSocketSend,
} from './webSocketWatcher.ts';
const CLOSED = 3;

export interface StudySafetyNetOptions
{
    journal: IStudyEditJournal;
    guard: IStudyEditGuard;
    pacer: IWsPacer;
    tripwire: ITripwire;
    page: IStudyPage;
    clock: IClock;
    getOnline?: () => boolean;
}

export class StudySafetyNet implements ILichessWebSocketHandlers
{
    private readonly _journal: IStudyEditJournal;
    private readonly _guard: IStudyEditGuard;
    private readonly _pacer: IWsPacer;
    private readonly _tripwire: ITripwire;
    private readonly _clock: IClock;
    private readonly _getOnline: () => boolean;
    private readonly _page: IStudyPage;
    private _socket: { readyState: number; url: string | null } = { readyState: WebSocketReadyState.Open, url: null };

    constructor({ journal, guard, pacer, tripwire, page, clock, getOnline = () => true }: StudySafetyNetOptions)
    {
        this._journal = journal;
        this._guard = guard;
        this._pacer = pacer;
        this._tripwire = tripwire;
        this._clock = clock;
        this._getOnline = getOnline;
        this._page = page;
    }

    //------------------------------------------------------------------------------------------
    //  Socket events (ILichessWebSocketHandlers).
    //------------------------------------------------------------------------------------------

    public onOpen({ url }: WatchedLichessWebSocketOpen): void
    {
        this._socket = { readyState: WebSocketReadyState.Open, url };

        // We cannot know how long a socket we are seeing for the first time has been open.
        // Lichess sends its first message from inside its own "open" handler, so a socket first seen
        // already-open is almost always brand new.  Treating it as fresh is the conservative choice:
        // at worst it costs one stability wait.

        this._pacer.onOpen(this._clock.now());
    }

    public onClose({ code }: WatchedLichessWebSocketClose): void
    {
        this._socket = { ...this._socket, readyState: CLOSED };
        this._pacer.onClose(this._clock.now(), code);
    }

    public onSend({ url, data, readyState }: WatchedLichessWebSocketSend): void
    {
        this._socket = { readyState, url };

        // The literal ping is free for the server too.

        if (data === 'p')
        {
            return;
        }

        const now = this._clock.now();

        this._pacer.notePageSend(now);

        const message = parseWebSocketMessage(data);
        const studyId = studyIdFromUrl(url);

        if (message && studyId)
        {
            this._journal.recordSent(message, { studyId, now, readyState });
        }
    }

    public onMessage({ url, data }: WatchedLichessWebSocketMessage): void
    {
        const message = parseWebSocketMessage(data);
        const studyId = studyIdFromUrl(url);

        if (!message || !studyId)
        {
            return;
        }

        const { signals } = this._journal.recordIncoming(message, { studyId, sri: sriFromUrl(url), now: this._clock.now() });

        for (const signal of signals)
        {
            if (signal.kind !== 'reload')
            {
                continue;
            }

            // The server is about to make the page replace its tree.  Save a copy NOW.

            const fromServer = typeof signal.data === 'object' && signal.data !== null
                ? (signal.data as { chapterId?: unknown }).chapterId
                : undefined;

            const chapterId = typeof fromServer === 'string' ? fromServer : this._page.currentChapter()?.chapterId;

            if (chapterId)
            {
                this._guard.capture({ studyId, chapterId, reason: 'server-reload', force: true });
            }
        }
    }

    //------------------------------------------------------------------------------------------
    //  Everything else.
    //------------------------------------------------------------------------------------------

    /**
     *  The page is about to apply a reload itself (second line of defense).
     */
    public onStudyReload(): void
    {
        const current = this._page.currentChapter();

        if (current)
        {
            this._guard.capture({ ...current, reason: 'reload', force: true });
        }
    }

    /**
     *  Call every ~2 seconds.
     */
    public tick(): Promise<void>
    {
        this._guard.tick();

        return this._journal.prune(this._clock.now());
    }

    public status(): Status
    {
        const current = this._page.currentChapter();

        return computeStatus({
            online: this._getOnline(),
            webSocketReadyState: this._socket.readyState,
            unconfirmed: this._journal.unconfirmedCount(current ?? {}),
            rescues: this._guard.rescues(),
            tripwire: this._tripwire.status(this._clock.now()),
        });
    }

    public rescues(): RescueRecord[]
    {
        return this._guard.rescues();
    }

    public dismiss(key: string): void
    {
        this._guard.dismiss(key);
    }

    public resume(): TripStatus
    {
        return this._tripwire.resume(this._clock.now());
    }
}
