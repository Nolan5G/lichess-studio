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

import { serializeTree, treeToPgn } from './moveTree.ts';
import type { TreeNode } from './moveTree.ts';

type AnyFunction = (...args: unknown[]) => unknown;

/**
 *   Specifies a way to provide information on which study chapter is currently open.
 */
export interface IStudyChapterCurrent
{
    studyId: string;
    chapterId: string;
}

/**
 *   Specifies the snapshot structure of the study's current chapter screen state.
 */
export interface IStudyCurrentChapterSnapshot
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
    currentChapter(): IStudyChapterCurrent | null;

    /**
     *  A copy of the chapter currently on screen (PGN + move tree).
     *
     *  @Throws  Error  when the move tree is not available.
     */
    takeSnapshot(): IStudyCurrentChapterSnapshot;
}

/**
 *  Reads the live Lichess study page (`window.lichess.analysis`).
 */
export class LichessStudyPage implements IStudyPage
{
    readonly #page: LichessPageModel;

    constructor(page: LichessPageModel)
    {
        this.#page = page;
    }

    currentChapter(): IStudyChapterCurrent | null
    {
        const study = this.#study();

        const studyId = study?.data?.id;
        const chapterId = study?.currentChapter?.()?.id ?? study?.vm?.chapterId;

        return studyId && chapterId ? { studyId, chapterId } : null;
    }

    treeRoot(): TreeNode | null
    {
        return this.#page.lichess?.analysis?.tree?.root ?? null;
    }

    title(): string
    {
        const study = this.#study();
        const chapter = study?.currentChapter?.();

        const studyName = study?.data?.name ?? 'Study';
        const chapterName = chapter?.name ?? chapter?.id ?? 'chapter';

        return `${studyName} / ${chapterName} (rescued)`;
    }

    takeSnapshot(): IStudyCurrentChapterSnapshot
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
    hookReload(onReload: () => void, pollMs = 500): StudyReloadHook
    {
        const hook = new StudyReloadHook(this.#page, onReload, pollMs);

        hook.install();

        return hook;
    }

    #study(): LichessStudyModel | undefined
    {
        return this.#page.lichess?.analysis?.study;
    }
}

/**
 *  Wraps `analysis.study.onReload` so a callback runs first.
 *
 *  @Remarks  The study object may not exist yet, so `install()` polls until it does.
 *            `dispose()` stops polling and restores the original method if it is still ours.
 */
export class StudyReloadHook
{
    readonly #page: LichessPageModel;
    readonly #onReload: () => void;
    readonly #pollMs: number;
    readonly #ours = new WeakSet<AnyFunction>();
    #timer: number | null = null;
    #hooked: { target: LichessStudyModel; original: AnyFunction; wrapper: AnyFunction } | null = null;

    constructor(page: LichessPageModel, onReload: () => void, pollMs: number)
    {
        this.#page = page;
        this.#onReload = onReload;
        this.#pollMs = pollMs;
    }

    install(): void
    {
        if (this.#timer !== null || this.#hooked)
        {
            return;
        }

        this.#timer = this.#page.setInterval(() => this.#tryHook(), this.#pollMs);

        this.#tryHook();
    }

    dispose(): void
    {
        this.#stopPolling();

        const hooked = this.#hooked;

        if (hooked && hooked.target.onReload === hooked.wrapper)
        {
            hooked.target.onReload = hooked.original;
        }

        this.#hooked = null;
    }

    #tryHook(): void
    {
        const target = this.#page.lichess?.analysis?.study;
        const original = target?.onReload;

        if (!target || !original || this.#ours.has(original))
        {
            return;
        }

        const onReload = this.#onReload;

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

        this.#ours.add(wrapper);
        target.onReload = wrapper;
        this.#hooked = { target, original, wrapper };
        this.#stopPolling();
    }

    #stopPolling(): void
    {
        if (this.#timer !== null)
        {
            this.#page.clearInterval(this.#timer);
            this.#timer = null;
        }
    }
}
