//====================================================================================================
//  Study Safety Net
//====================================================================================================
//
//    Connects the parts:  socket events -> journal, guard, pacer -> status.
//
//    Everything it touches is passed in, so tests can drive it with fakes and a fake clock.
//    It never touches the browser itself (see `safetyNetRuntime.ts` for that).
//

import { parseWebSocketMessage } from '../browser/webSocketMessage.ts';
import type { RescueRecord, StudyEditGuard } from '../lichess/study/editGuard.ts';
import type { StudyEditJournal } from '../lichess/study/editJournal.ts';
import { sriFromUrl, studyIdFromUrl } from '../lichess/study/editProtocol.ts';
import { computeStatus } from '../lichess/study/editStatus.ts';
import type { Status } from '../lichess/study/editStatus.ts';
import type { IStudyChapterCurrent } from '../lichess/study/webPageModels.ts';
import type { TripStatus, Tripwire } from '../network/limits/tripwire.ts';
import type { WsPacer } from '../network/limits/webSocketsPacer.ts';
import type {
    LichessWebSocketHandlers,
    WatchedLichessWebSocketClose,
    WatchedLichessWebSocketMessage,
    WatchedLichessWebSocketOpen,
    WatchedLichessWebSocketSend,
} from './webSocketWatcher.ts';

const OPEN = 1;
const CLOSED = 3;

export interface StudySafetyNetOptions
{
    journal: StudyEditJournal;
    guard: StudyEditGuard;
    pacer: WsPacer;
    tripwire: Tripwire;
    now?: () => number;
    getOnline?: () => boolean;
    getCurrent?: () => IStudyChapterCurrent | null;
}

export class StudySafetyNet implements LichessWebSocketHandlers
{
    #journal: StudyEditJournal;
    #guard: StudyEditGuard;
    #pacer: WsPacer;
    #tripwire: Tripwire;
    #now: () => number;
    #getOnline: () => boolean;
    #getCurrent: () => IStudyChapterCurrent | null;
    #socket: { readyState: number; url: string | null } = { readyState: OPEN, url: null };

    constructor({ journal, guard, pacer, tripwire, now = Date.now, getOnline = () => true, getCurrent = () => null }: StudySafetyNetOptions)
    {
        this.#journal = journal;
        this.#guard = guard;
        this.#pacer = pacer;
        this.#tripwire = tripwire;
        this.#now = now;
        this.#getOnline = getOnline;
        this.#getCurrent = getCurrent;
    }

    //------------------------------------------------------------------------------------------
    //  Socket events (LichessWebSocketHandlers).
    //  Arrow properties, so they can be passed around without losing `this`.
    //------------------------------------------------------------------------------------------

    onOpen = ({ url }: WatchedLichessWebSocketOpen): void =>
    {
        this.#socket = { readyState: OPEN, url };

        // We cannot know how long a socket we are seeing for the first time has been open.
        // Lichess sends its first message from inside its own "open" handler, so a socket first seen
        // already-open is almost always brand new.  Treating it as fresh is the conservative choice:
        // at worst it costs one stability wait.

        this.#pacer.onOpen(this.#now());
    };

    onClose = ({ code }: WatchedLichessWebSocketClose): void =>
    {
        this.#socket = { ...this.#socket, readyState: CLOSED };
        this.#pacer.onClose(this.#now(), code);
    };

    onSend = ({ url, data, readyState }: WatchedLichessWebSocketSend): void =>
    {
        this.#socket = { readyState, url };

        // The literal ping is free for the server too.

        if (data === 'p')
        {
            return;
        }

        const now = this.#now();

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

        const { signals } = this.#journal.recordIncoming(message, { studyId, sri: sriFromUrl(url), now: this.#now() });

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

            const chapterId = typeof fromServer === 'string' ? fromServer : this.#getCurrent()?.chapterId;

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
        const current = this.#getCurrent();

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

        return this.#journal.prune(this.#now());
    }

    status(): Status
    {
        const current = this.#getCurrent();

        return computeStatus({
            online: this.#getOnline(),
            webSocketReadyState: this.#socket.readyState,
            unconfirmed: this.#journal.unconfirmedCount(current ?? {}),
            rescues: this.#guard.rescues(),
            tripwire: this.#tripwire.status(this.#now()),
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
        return this.#tripwire.resume(this.#now());
    }
}
