//====================================================================================================
//  Lichess Study - Web Page Models
//====================================================================================================
//
//    Every assumption made about Lichess's page objects.
//
//    #1.  `window.lichess.analysis` exists.
//    #2.  `analysis.study.data.id` is the study id.
//    #3.  `analysis.study.vm.chapterId` or `currentChapter().id` is the chapter.
//    #4.  `analysis.tree.root` is the live move tree.
//    #5.  `analysis.study.onReload` is an instance property we may wrap.
//
//    While these have been observed in Lichess source code and pages, these are always subject-to-change.
//
//    The `Lichess*Model` interfaces describe the raw page objects.
//    `LichessStudyPage` is the only class which reads them;  everything else goes through `IStudyPage`.
//

import type { IDisposable } from '../../abstractions/disposable.ts';
import { serializeTree, treeToPgn } from './moveTree.ts';
import type { TreeNode } from './moveTree.ts';

type AnyFunction = (...args: unknown[]) => unknown;

/**
 *   Specifies a way to provide information on which study chapter is currently open.
 */
export interface StudyChapterRef
{
    studyId: string;
    chapterId: string;
}

/**
 *   Specifies the snapshot structure of the study's current chapter screen state.
 */
export interface StudyChapterSnapshot
{
    studyId: string;
    chapterId: string;
    pgn: string;
    treeJson: string;
}

export interface LichessStudyModel
{
    data?: { id?: string, name?: string };
    vm?: { chapterId?: string };
    currentChapter?: () => { id?: string; name?: string } | undefined;
    onReload?: AnyFunction;
}

export interface  LichessAnalysisModel
{
    study?: LichessStudyModel;
    tree?: { root?: TreeNode };
}

export interface LichessPageModel
{
    lichess?: { analysis?: LichessAnalysisModel };
    setInterval(handler: () => void, ms: number): number;
    clearInterval(id: number): void;
}

/**
 *  Specifies what the rest of the extension needs to know about the study page.
 *
 *  @Remarks  Tests substitute a fake;  the real one is `LichessStudyPage`.
 */
export interface IStudyPage
{
    /**
     *  The study and chapter currently on screen, or null if the page is not ready.
     */
    currentChapter(): StudyChapterRef | null;

    /**
     *  A copy of the chapter currently on screen (PGN + move tree).
     *
     *  @Throws  Error  when the move tree is not available.
     */
    takeSnapshot(): StudyChapterSnapshot;
}

/**
 *  Reads the live Lichess study page (`window.lichess.analysis`).
 */
export class LichessStudyPage implements IStudyPage
{
    private readonly _page: LichessPageModel;

    constructor(page: LichessPageModel)
    {
        this._page = page;
    }

    public currentChapter(): StudyChapterRef | null
    {
        const study = this.study();

        const studyId = study?.data?.id;
        const chapterId = study?.currentChapter?.()?.id ?? study?.vm?.chapterId;

        return studyId && chapterId ? { studyId, chapterId } : null;
    }

    public treeRoot(): TreeNode | null
    {
        return this._page.lichess?.analysis?.tree?.root ?? null;
    }

    public title(): string
    {
        const study = this.study();
        const chapter = study?.currentChapter?.();

        const studyName = study?.data?.name ?? 'Study';
        const chapterName = chapter?.name ?? chapter?.id ?? 'chapter';

        return `${studyName} / ${chapterName} (rescued)`;
    }

    public takeSnapshot(): StudyChapterSnapshot
    {
        const current = this.currentChapter();
        const root = this.treeRoot();

        if (!current || !root)
        {
            throw new Error('analysis tree not available');
        }

        return { ...current, pgn: treeToPgn(root, { headers: { Event: this.title() } }), treeJson: serializeTree(root) };
    }

    /**
     *  Calls `onReload` just before the page applies a reload to its tree (second line of defense).
     *
     *  @Returns  The installed hook;  dispose it to unhook.
     */
    public hookReload(onReload: () => void, pollMs = 500): StudyReloadHook
    {
        const hook = new StudyReloadHook(this._page, onReload, pollMs);

        hook.install();

        return hook;
    }

    private study(): LichessStudyModel | undefined
    {
        return this._page.lichess?.analysis?.study;
    }
}

/**
 *  Wraps `analysis.study.onReload` so a callback runs first.
 *
 *  @Remarks  The study object may not exist yet, so `install()` polls until it does.
 *            `dispose()` stops polling and restores the original method if it is still ours.
 */
export class StudyReloadHook implements IDisposable
{
    private readonly _page: LichessPageModel;
    private readonly _onReload: () => void;
    private readonly _pollMs: number;
    private readonly _ours = new WeakSet<AnyFunction>();
    private _timer: number | null = null;
    private _hooked: { target: LichessStudyModel; original: AnyFunction; wrapper: AnyFunction } | null = null;

    constructor(page: LichessPageModel, onReload: () => void, pollMs: number)
    {
        this._page = page;
        this._onReload = onReload;
        this._pollMs = pollMs;
    }

    public install(): void
    {
        if (this._timer !== null || this._hooked)
        {
            return;
        }

        this._timer = this._page.setInterval(() => this.tryHook(), this._pollMs);

        this.tryHook();
    }

    public dispose(): void
    {
        this.stopPolling();

        const hooked = this._hooked;

        if (hooked && hooked.target.onReload === hooked.wrapper)
        {
            hooked.target.onReload = hooked.original;
        }

        this._hooked = null;
    }

    private tryHook(): void
    {
        const target = this._page.lichess?.analysis?.study;
        const original = target?.onReload;

        if (!target || !original || this._ours.has(original))
        {
            return;
        }

        const onReload = this._onReload;

        // A `function`, not an arrow:  its `this` must be whatever Lichess calls it on, not this hook.

        const wrapper: AnyFunction = function wrapped(this: unknown, ...args: unknown[]): unknown
        {
            try
            {
                onReload();
            }
            catch (e)
            {
                console.warn('[safety-net]', e);
            }

            return original.apply(this, args);
        };

        this._ours.add(wrapper);
        target.onReload = wrapper;
        this._hooked = { target, original, wrapper };
        this.stopPolling();
    }

    private stopPolling(): void
    {
        if (this._timer !== null)
        {
            this._page.clearInterval(this._timer);
            this._timer = null;
        }
    }
}
