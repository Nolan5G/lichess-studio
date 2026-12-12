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

import type { TreeNode } from "./moveTree.ts";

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

/**
 *   Specifies a function which returns a snapshot.
 */
export type SnapshotProvider = () => IStudyCurrentChapterSnapshot;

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

const study = (page: LichessPageModel): LichessStudyModel | undefined =>
    page.lichess?.analysis?.study;

export function readCurrent(page: LichessPageModel): { studyId: string; chapterId: string } | null
{
    const s = study(page);

    const studyId = s?.data?.id;
    const chapterId = s?.currentChapter?.()?.id ?? s?.vm?.chapterId;

    return studyId && chapterId ? { studyId, chapterId } : null;
}

export function readTreeRoot(page: LichessPageModel): TreeNode | null
{
    return page.lichess?.analysis?.tree?.root ?? null;
}

export function readTitle(page: LichessPageModel): string
{
    const s = study(page);
    const chapter = s?.currentChapter?.();

    const studyName = s?.data?.name ?? 'Study';
    const chapterName = chapter?.name ?? chapter?.id ?? 'chapter';

    return `${studyName} / ${chapterName} (rescued)`;
}

/**
 *  Calls `onReload` just before the page applies a reload to its tree (second line of defense).
 *
 *  Polls until the study object exists.
 *
 *  Returns a function that stops polling and restores the original method if it is still ours.
 */
export function hookStudyReload(page: LichessPageModel, onReload: () => void, pollMs = 500): () => void
{
    const ours = new WeakSet<AnyFunction>();

    let hooked: { target: LichessStudyModel; original: AnyFunction; wrapper: AnyFunction } | null = null;

    const tryHook = (): void =>
    {
        const target = study(page);
        const original = target?.onReload;

        if(!target || !original || ours.has(original))
        {
            return;
        }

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
        }

        ours.add(wrapper);
        target.onReload = wrapper;
        hooked = { target, original, wrapper };
        page.clearInterval(timer);
    }

    const timer = page.setInterval(tryHook, pollMs);

    tryHook();

    return () =>
    {
        page.clearInterval(timer);

        if(hooked && hooked.target.onReload === hooked.wrapper)
        {
            hooked.target.onReload = hooked.original;
        }

        hooked = null;
    }
}