//====================================================================================================
//  Lichess Study - Edit Guard
//====================================================================================================
//
//    This manages a rescue copy of a chapter when local edits are at risk of being lost after a disconnect.
//
//    Upon reconnection Lichess sets the local state (move tree / comments / etc.) to the server's last known state.
//    As a consequence, any local edits made during the disconnection period are lost with no way to recover them.
//
//    When does the copy get saved?
//      * tick():                Regular interval (~2 seconds) during the disconnection period.
//      * capture(...force):     After receiving a server message to `reload`, and intended to occur prior to reload.
//
//    Saving a copy has minimal risk, so we don't particularly care about false alarms.
//
//    Rescue Record = PGN + Move Tree + List of "At-Risk" Edits
//    Our policy is 1 record per chapter, overwritten as more edits arrive as "at-risk".
//    Our disposal policy is after confirming local state matches the reloaded server state, or manually forced.
//
//    Nothing here sends anything to Lichess; it only saves locally.

import type { IClock } from '../../abstractions/clock.ts'
import type { IIndexedDB } from '../../browser/indexedDB.ts'
import { JsonRecordStore } from '../../browser/jsonRecordStore.ts'
import { isDictionary } from '../../common/dictionary.ts'
import { isStudyEditStatus } from './editJournal.ts'
import type { IStudyEditJournal, StudyEditStatus } from './editJournal.ts'
import type { IStudyPage, StudyChapterRef, StudyChapterSnapshot } from './webPageModels.ts'

export type CaptureReason = 'at-risk' | 'server-reload' | 'reload';

export interface RescueEdit
{
    seq: number;
    label: string;
    status: StudyEditStatus;
    sentAt: number;
}

export interface RescueRecord
{
    key: string;
    studyId: string;
    chapterId: string;
    reason: CaptureReason;
    takenAt: number;
    /**
     *  The highest journal sequence number this copy covers.
     */
    coversSeq: number;
    edits: RescueEdit[];
    pgn: string | null;
    treeJson: string | null;
    snapshotError: string | null;
}

const CAPTURE_REASONS: ReadonlySet<string> = new Set<CaptureReason>(['at-risk', 'server-reload', 'reload']);

const isStringOrNull = (value: unknown): boolean => value === null || typeof value === 'string';

function isRescueEdit(value: unknown): value is RescueEdit
{
    return isDictionary(value)
        && typeof value.seq === 'number'
        && typeof value.label === 'string'
        && isStudyEditStatus(value.status)
        && typeof value.sentAt === 'number';
}

/**
 *  Determines whether a value read back from storage is a well-formed rescue record.
 */
export function isRescueRecord(value: unknown): value is RescueRecord
{
    return isDictionary(value)
        && typeof value.key === 'string'
        && typeof value.studyId === 'string'
        && typeof value.chapterId === 'string'
        && typeof value.reason === 'string' && CAPTURE_REASONS.has(value.reason)
        && typeof value.takenAt === 'number'
        && typeof value.coversSeq === 'number'
        && Array.isArray(value.edits) && value.edits.every(isRescueEdit)
        && isStringOrNull(value.pgn)
        && isStringOrNull(value.treeJson)
        && isStringOrNull(value.snapshotError);
}

export interface CaptureRequest extends StudyChapterRef
{
    reason: CaptureReason;
    /**
     *  Take a fresh copy even if the existing one already covers every at-risk edit.
     */
    force?: boolean;
}

/**
 *  Specifies the keeper of rescue copies (see `StudyEditGuard`).
 */
export interface IStudyEditGuard
{
    init(): Promise<void>;
    flush(): Promise<void>;

    /**
     *  Saves a rescue copy of a chapter if any of its edits are at risk.
     */
    capture(request: CaptureRequest): RescueRecord | null;

    /**
     *  Call every ~2 seconds.
     */
    tick(): void;

    /**
     *  Every rescue record, newest first.
     */
    rescues(): RescueRecord[];

    dismiss(key: string): void;
}

interface EditGuardConfig
{
    graceMs: number;
    reloadGraceMs: number;
    maxRescues: number;
}

export interface StudyEditGuardOptions
{
    journal: IStudyEditJournal;
    storage: IIndexedDB;
    page: IStudyPage;
    clock: IClock;
    config?: Partial<EditGuardConfig>;
    onChange?: () => void;
}

export class StudyEditGuard implements IStudyEditGuard
{
    private readonly _journal: IStudyEditJournal;
    private readonly _store: JsonRecordStore<RescueRecord>;
    private readonly _page: IStudyPage;
    private readonly _clock: IClock;
    private readonly _config: EditGuardConfig;
    private readonly _onChange: () => void;
    private readonly _rescues = new Map<string, RescueRecord>();

    constructor({ journal, storage, page, clock, config = {}, onChange = () => {} }: StudyEditGuardOptions)
    {
        this._journal = journal;
        this._store = new JsonRecordStore({ storage, prefix: 'rescue:', isRecord: isRescueRecord });
        this._page = page;
        this._clock = clock;
        this._onChange = onChange;
        this._config = { graceMs: 10_000, reloadGraceMs: 2_000, maxRescues: 20, ...config };
    }

    public async init(): Promise<void>
    {
        for (const record of await this._store.loadAll())
        {
            this._rescues.set(record.key, record);
        }
    }

    private persist(record: RescueRecord): void
    {
        this._store.save(record.key, record);
    }

    public async flush(): Promise<void>
    {
        await this._store.flush();
    }

    /**
     *  Saves a rescue copy of a chapter if any of its edits are at risk.
     *
     *  @Remarks  Synchronous on purpose: the page may replace its tree the instant we return.
     */
    public capture({ studyId, chapterId, reason, force = false }: CaptureRequest): RescueRecord | null
    {
        const now = this._clock.now();
        const graceMs = reason === 'at-risk' ? this._config.graceMs : this._config.reloadGraceMs;
        const risky = this._journal.atRisk({ studyId, chapterId, now, graceMs });

        if (risky.length === 0)
        {
            return null;
        }

        const key = `${studyId}:${chapterId}`;
        const top = Math.max(...risky.map((e) => e.seq));
        const previous = this._rescues.get(key);

        if (previous && previous.coversSeq >= top && !force)
        {
            return null;
        }

        let snapshot: StudyChapterSnapshot | null = null;
        let snapshotError: string | null = null;

        try
        {
            const taken = this._page.takeSnapshot();

            if (taken.studyId === studyId && taken.chapterId === chapterId)
            {
                snapshot = taken;
            }
            else
            {
                snapshotError = 'the chapter on screen changed before a copy could be taken';
            }
        }
        catch (e: unknown)
        {
            snapshotError = e instanceof Error ? e.message : String(e);
        }

        const record: RescueRecord =
        {
            key,
            studyId,
            chapterId,
            reason,
            takenAt: now,
            coversSeq: top,
            edits: risky.map((e) => ({ seq: e.seq, label: e.label, status: e.status, sentAt: e.sentAt })),
            pgn: snapshot?.pgn ?? previous?.pgn ?? null,
            treeJson: snapshot?.treeJson ?? previous?.treeJson ?? null,
            snapshotError,
        };

        this._rescues.set(key, record);
        this.evictOld();
        this.persist(record);
        this._onChange();

        return record;
    }

    /**
     *  Call every ~2 seconds.
     */
    public tick(): void
    {
        const current = this._page.currentChapter();

        if (current)
        {
            this.capture({ ...current, reason: 'at-risk' });
        }

        // If the server confirmed everything after all, the rescue is not needed.

        for (const record of [...this._rescues.values()])
        {
            const stillOpen = record.edits.some((e) =>
            {
                const status = this._journal.statusOf(e.seq);

                return status === 'pending' || status === 'unsent';
            });

            if (!stillOpen)
            {
                this.remove(record.key);
            }
        }
    }

    /**
     *  Every rescue record, newest first.
     */
    public rescues(): RescueRecord[]
    {
        return [...this._rescues.values()].sort((a, b) => b.takenAt - a.takenAt);
    }

    public dismiss(key: string): void
    {
        const record = this._rescues.get(key);

        if (!record)
        {
            return;
        }

        this._journal.abandon({ studyId: record.studyId, chapterId: record.chapterId });
        this.remove(key);
    }

    private remove(key: string): void
    {
        if (!this._rescues.delete(key))
        {
            return;
        }

        void this._store.delete(key);
        this._onChange();
    }

    private evictOld(): void
    {
        for (const record of this.rescues().slice(this._config.maxRescues))
        {
            this.remove(record.key);
        }
    }
}
