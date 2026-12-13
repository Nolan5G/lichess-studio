//====================================================================================================
//  Lichess Study - Edit Journal
//====================================================================================================
//
//    A persistent record of every edit we saw the page send, and whether the server ever confirmed it.
//
//        'pending'     Sent on an open socket; waiting for the server's repeat (echo).
//        'unsent'      Handed to a socket which was NOT open.  By the WebSocket rules the data is silently
//                      discarded, so this edit is known-lost at once.
//        'confirmed'   The server repeated it back.
//        'abandoned'   The user dismissed it.
//
//    "At risk" = unsent, or pending for longer than a grace period (a half-dead connection looks open but
//    never answers).
//
//    Memory is the source of truth; writes to storage happen in the background.

import { EDIT_KINDS, asEchoData, asEditData, chapterOf, isEditKindName } from './editProtocol.ts'
import type { EditData, EditKind, EditKindName, Sri } from './editProtocol.ts'
import type { IIndexedDB } from '../../browser/indexedDB.ts';
import { flattenWebSocketMessages } from '../../browser/webSocketMessage.ts';
import type { WebSocketMessage } from '../../browser/webSocketMessage.ts';
import type { IStudyChapterCurrent } from './webPageModels.ts';

export type StudyEditStatus =
    'pending' | 'unsent' | 'confirmed' | 'abandoned';

export interface StudyEditJournalEntry
{
    seq: number;
    studyId: string;
    chapterId: string | null;
    type: EditKindName;
    data: EditData;
    sentAt: number;
    readyState: number;
    label: string;
    status: StudyEditStatus;
    confirmedAt?: number;
}

export type StudyEditJournalSignal =
    | { kind: 'reload'; data: unknown }
    | { kind: 'validationError'; data: unknown };

export interface StudyEditJournalIncomingResult
{
    confirmed: StudyEditJournalEntry[];
    signals: StudyEditJournalSignal[];
}

/**
 *  Where and when the page sent an edit.
 */
export interface StudyEditSentContext
{
    studyId: string;
    now: number;
    readyState: number;
}

/**
 *  Where and when a server message arrived.
 */
export interface StudyEditIncomingContext
{
    studyId: string;
    sri: Sri | null;
    now: number;
}

export interface StudyEditAtRiskQuery extends IStudyChapterCurrent
{
    now: number;
    graceMs?: number;
}

/**
 *  Narrows a count to one study and/or chapter;  an omitted field matches everything.
 */
export interface StudyEditChapterFilter
{
    studyId?: string;
    chapterId?: string;
}

/**
 *  Specifies the persistent record of edits (see `StudyEditJournal`).
 */
export interface IStudyEditJournal
{
    /**
     *  The last storage failure, kept for inspection.  Storage failures never throw into callers.
     */
    readonly lastError: unknown;

    init(): Promise<void>;
    flush(): Promise<void>;

    /**
     *  Called for every message the page sends.
     *
     *  @Returns  The new entry, or null if it is not an edit we track.
     */
    recordSent(message: WebSocketMessage, context: StudyEditSentContext): StudyEditJournalEntry | null;

    /**
     *  Called for every message the server sends.
     */
    recordIncoming(message: WebSocketMessage, context: StudyEditIncomingContext): StudyEditJournalIncomingResult;

    all(): StudyEditJournalEntry[];
    get(seq: number): StudyEditJournalEntry | null;
    statusOf(seq: number): StudyEditStatus | 'gone';
    atRisk(query: StudyEditAtRiskQuery): StudyEditJournalEntry[];
    unconfirmedCount(filter?: StudyEditChapterFilter): number;
    abandon(chapter: IStudyChapterCurrent): void;
    prune(now: number): Promise<void>;
}

interface StudyEditJournalConfig
{
    graceMs: number;
    keepConfirmedMs: number;
    maxEntries: number;
}

const OPEN = 1;

const key = (seq: number): string => `j:${String(seq).padStart(9, '0')}`;

const isOpenStatus = (s: StudyEditStatus): boolean => s === 'pending' || s === 'unsent';

const isDoneStatus = (s: StudyEditStatus): boolean => s === 'confirmed' || s === 'abandoned';

export class StudyEditJournal implements IStudyEditJournal
{
    #storage: IIndexedDB;
    #config: StudyEditJournalConfig;
    #entries = new Map<number, StudyEditJournalEntry>();
    #seq = 0;
    #writes = new Set<Promise<void>>();

    lastError: unknown = null;

    constructor(storage: IIndexedDB, config?: Partial<StudyEditJournalConfig>)
    {
        this.#storage = storage;
        this.#config = { graceMs: 10_000, keepConfirmedMs: 600_000, maxEntries: 2_000, ...config };
    }

    async init(): Promise<void>
    {
        for (const key of await this.#storage.keys('j:'))
        {
            const rawValue = await this.#storage.get(key);

            if (!rawValue)
            {
                continue;
            }

            try
            {
                const entry = JSON.parse(rawValue) as StudyEditJournalEntry;

                this.#entries.set(entry.seq, entry);

                this.#seq = Math.max(this.#seq, entry.seq);
            }
            catch
            {
                // Skip a corrupt entry.
            }
        }
    }

    #persist(entry: StudyEditJournalEntry): void
    {
        const p: Promise<void> = this.#storage
            .set(
                key(entry.seq),
                JSON.stringify(entry),
            )
            .catch(
                (error: unknown) => { this.lastError = error }
            )
            .finally(
                () => { this.#writes.delete(p); }
            );

        this.#writes.add(p);
    }

    async flush(): Promise<void>
    {
        await Promise.all([...this.#writes]);
    }

    /**
     *  Called for every message the page sends.
     *
     *  @Returns  The new entry, or null if it is not an edit we track.
     */
    recordSent(message: WebSocketMessage, { studyId, now, readyState }: StudyEditSentContext): StudyEditJournalEntry | null
    {
        if (!isEditKindName(message.typeName))
        {
            return null;
        }

        const kind = EDIT_KINDS[message.typeName];

        // A deep copy, so the page mutating its own object later cannot change our record.
        const data = asEditData(JSON.parse(JSON.stringify(message.data ?? {})));

        const entry: StudyEditJournalEntry =
        {
            seq: ++this.#seq,
            studyId,
            chapterId: chapterOf(data),
            type: message.typeName,
            data,
            sentAt: now,
            readyState,
            label: kind.label(data),
            status: readyState === OPEN ? 'pending' : 'unsent',
        };

        this.#entries.set(entry.seq, entry);
        this.#persist(entry);
        this.#trim();

        return entry;
    }

    /**
     *  Called for every message the server sends.
     *
     *  Confirms the oldest matching pending edit, and reports the signals we care about.
     *  A 'reload' signal means the server is about to make the page replace its tree.
     */
    recordIncoming(message: WebSocketMessage, { studyId, sri, now }: StudyEditIncomingContext): StudyEditJournalIncomingResult
    {
        const result: StudyEditJournalIncomingResult = { confirmed: [], signals: [] };

        for (const m of flattenWebSocketMessages(message))
        {
            if (m.typeName === 'reload')
            {
                result.signals.push({ kind: 'reload', data: m.data ?? null });
            }

            if (m.typeName === 'validationError')
            {
                result.signals.push({ kind: 'validationError', data: m.data ?? null });
            }

            const echo = asEchoData(m.data);

            for (const entry of this.all())
            {
                if (entry.status !== 'pending' || entry.studyId !== studyId)
                {
                    continue;
                }

                const kind: EditKind = EDIT_KINDS[entry.type];

                if (kind.echo !== m.typeName || !kind.match(entry.data, echo, sri))
                {
                    continue;
                }

                entry.status = 'confirmed';
                entry.confirmedAt = now;

                this.#persist(entry);

                result.confirmed.push(entry);

                break;
            }
        }

        return result;
    }

    all(): StudyEditJournalEntry[]
    {
        return [...this.#entries.values()].sort((a, b) => a.seq - b.seq);
    }

    get(seq: number): StudyEditJournalEntry | null
    {
        return this.#entries.get(seq) ?? null;
    }

    statusOf(seq: number): StudyEditStatus | 'gone'
    {
        return this.#entries.get(seq)?.status ?? 'gone';
    }

    atRisk({ studyId, chapterId, now, graceMs = this.#config.graceMs }: StudyEditAtRiskQuery): StudyEditJournalEntry[]
    {
        return this.all().filter((e) =>
            e.studyId === studyId
            && e.chapterId === chapterId
            && (e.status === 'unsent' || (e.status === 'pending' && now - e.sentAt >= graceMs)));
    }

    unconfirmedCount({ studyId, chapterId }: StudyEditChapterFilter = {}): number
    {
        return this.all().filter((e) =>
            isOpenStatus(e.status)
            && (studyId === undefined || e.studyId === studyId)
            && (chapterId === undefined || e.chapterId === chapterId)).length;
    }

    abandon({ studyId, chapterId }: IStudyChapterCurrent): void
    {
        for (const e of this.#entries.values())
        {
            if (e.studyId === studyId && e.chapterId === chapterId && isOpenStatus(e.status))
            {
                e.status = 'abandoned';
                this.#persist(e);
            }
        }
    }

    async prune(now: number): Promise<void>
    {
        for (const e of [...this.#entries.values()])
        {
            const doneAt = e.confirmedAt ?? e.sentAt;

            if (isDoneStatus(e.status) && now - doneAt > this.#config.keepConfirmedMs)
            {
                this.#entries.delete(e.seq);

                await this.#storage.delete(key(e.seq)).catch((error: unknown) => { this.lastError = error; });
            }
        }
    }

    #trim(): void
    {
        if (this.#entries.size <= this.#config.maxEntries)
        {
            return;
        }

        const done = this.all().filter((e) => isDoneStatus(e.status));

        for (const e of done.slice(0, this.#entries.size - this.#config.maxEntries))
        {
            this.#entries.delete(e.seq);

            this.#storage.delete(key(e.seq)).catch(() => {});
        }
    }
}
