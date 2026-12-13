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

const OPEN = 1;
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
    readonly #journal: IStudyEditJournal;
    readonly #guard: IStudyEditGuard;
    readonly #pacer: IWsPacer;
    readonly #tripwire: ITripwire;
    readonly #clock: IClock;
    readonly #getOnline: () => boolean;
    readonly #page: IStudyPage;
    #socket: { readyState: number; url: string | null } = { readyState: OPEN, url: null };

    constructor({ journal, guard, pacer, tripwire, page, clock, getOnline = () => true }: StudySafetyNetOptions)
    {
        this.#journal = journal;
        this.#guard = guard;
        this.#pacer = pacer;
        this.#tripwire = tripwire;
        this.#clock = clock;
        this.#getOnline = getOnline;
        this.#page = page;
    }

    //------------------------------------------------------------------------------------------
    //  Socket events (ILichessWebSocketHandlers).
    //  Arrow properties, so they can be passed around without losing `this`.
    //------------------------------------------------------------------------------------------

    onOpen = ({ url }: WatchedLichessWebSocketOpen): void =>
    {
        this.#socket = { readyState: OPEN, url };

        // We cannot know how long a socket we are seeing for the first time has been open.
        // Lichess sends its first message from inside its own "open" handler, so a socket first seen
        // already-open is almost always brand new.  Treating it as fresh is the conservative choice:
        // at worst it costs one stability wait.

        this.#pacer.onOpen(this.#clock.now());
    };

    onClose = ({ code }: WatchedLichessWebSocketClose): void =>
    {
        this.#socket = { ...this.#socket, readyState: CLOSED };
        this.#pacer.onClose(this.#clock.now(), code);
    };

    onSend = ({ url, data, readyState }: WatchedLichessWebSocketSend): void =>
    {
        this.#socket = { readyState, url };

        // The literal ping is free for the server too.

        if (data === 'p')
        {
            return;
        }

        const now = this.#clock.now();

        this.#pacer.notePageSend(now);

        const message = parseWebSocketMessage(data);
        const studyId = studyIdFromUrl(url);

        if (message && studyId)
        {
            this.#journal.recordSent(message, { studyId, now, readyState });
        }
    };

    onMessage = ({ url, data }: WatchedLichessWebSocketMessage): void =>
    {
        const message = parseWebSocketMessage(data);
        const studyId = studyIdFromUrl(url);

        if (!message || !studyId)
        {
            return;
        }

        const { signals } = this.#journal.recordIncoming(message, { studyId, sri: sriFromUrl(url), now: this.#clock.now() });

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

            const chapterId = typeof fromServer === 'string' ? fromServer : this.#page.currentChapter()?.chapterId;

            if (chapterId)
            {
                this.#guard.capture({ studyId, chapterId, reason: 'server-reload', force: true });
            }
        }
    };

    //------------------------------------------------------------------------------------------
    //  Everything else.
    //------------------------------------------------------------------------------------------

    /**
     *  The page is about to apply a reload itself (second line of defense).
     */
    onStudyReload(): void
    {
        const current = this.#page.currentChapter();

        if (current)
        {
            this.#guard.capture({ ...current, reason: 'reload', force: true });
        }
    }

    /**
     *  Call every ~2 seconds.
     */
    tick(): Promise<void>
    {
        this.#guard.tick();

        return this.#journal.prune(this.#clock.now());
    }

    status(): Status
    {
        const current = this.#page.currentChapter();

        return computeStatus({
            online: this.#getOnline(),
            webSocketReadyState: this.#socket.readyState,
            unconfirmed: this.#journal.unconfirmedCount(current ?? {}),
            rescues: this.#guard.rescues(),
            tripwire: this.#tripwire.status(this.#clock.now()),
        });
    }

    rescues(): RescueRecord[]
    {
        return this.#guard.rescues();
    }

    dismiss(key: string): void
    {
        this.#guard.dismiss(key);
    }

    resume(): TripStatus
    {
        return this.#tripwire.resume(this.#clock.now());
    }
}
