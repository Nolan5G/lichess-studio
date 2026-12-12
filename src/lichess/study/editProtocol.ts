//====================================================================================================
//  Lichess Protocol
//====================================================================================================
//
//    This contains facts about the Lichess study websocket.
//    It's primarily pure functions and tables - nothing which modifies browser state.
//
//    An example model of requests and responses.
//        client -> server    {"t": "<kind>", "d": {...}}
//        server -> client    {"t": "<event>", "d": {...}, "v": <version>}
//
//    The server repeats every accepted edit back to the whole room, INCLUDING the sender.
//    "w" says who did it with {u: userId, s: connectionId}.
//
//    Vocabulary:
//        Lichess's own client calls an edit a "change" (study.makeChange).
//        This project tends to call them edits.

import { isDictionary } from '../../common/dictionary.ts'

/**
 *  Socket Request Identifier
 *
 *  @Remarks This corresponds to a WebSocket connection ID - Lichess generates one per page load.
 *
 */
export type Sri = string;

/**
 *  Describes a board position state within a study.
 */
export interface Position
{
    chapterId: string;
    /**
     *  The chain of moves which leads to the defining board state.
     */
    path: string
}

/**
 *  Specifies the author of an edit.
 */
export interface Who
{
    /**
     *  User ID
     */
    u?: string;
    /**
     *  SRI / Connection ID
     */
    s?: string
}

/**
 *  Specifies the shape of the data we send for each Edit.
 *
 *  @Remarks This only contains the fields necessary for our purposes.
 */
export interface EditData
{
    ch?: string;
    chapterId?: string;
    path?: string;
    text?: string;
    id?: unknown;
    name?: string;
    /**
     *  The originating board square of a move.
     */
    orig?: string;
    /**
     *  The destination board square of a move.
     */
    dest?: string;
    role?: string;
    pos?: string;
    [key: string]: unknown;
}

/**
 *  Specifies the shape of the data contained in a server's repeat of an Edit.
 */
export interface EchoData
{
    p?: Position;
    w?: Who;
    id?: unknown;
    chapterId?: string;
    [key: string]: unknown;
}

/**
 *  Turns an unknown payload into Edit Data.
 */
export const asEditData = (d: unknown): EditData => (isDictionary(d) ? (d as EditData) : {});

/**
 *  Turns an unknown payload into Echo Data.
 */
export const asEchoData = (d: unknown): EchoData => (isDictionary(d) ? (d as EchoData) : {});

/**
 *  Extracts the study id from a Lichess Study's WebSocket URL.
 *
 *  @Remarks  An example URL format would look like `/study/<id>/socket/...`
 */
export const studyIdFromUrl = (url: string | null | undefined): string | null =>
    /\/study\/([^/?#]+)\/socket\//.exec(url ?? '')?.[1] ?? null;

/**
 *  Determines whether a URL is for a Lichess Study WebSocket or not.
 *
 *  @Remarks  The ability to extract an id from `/study/<id>/socket/...` answers this question.
 */
export const isStudySocketUrl = (url: string): boolean => studyIdFromUrl(url) !== null;

/**
 *  Extracts `?sri=...` from a URL.
 *
 *  @Remarks  An SRI is essentially a WebSocket connection ID.
 */
export function sriFromUrl(url: string | null | undefined): Sri | null
{
    try
    {
        return new URL(url ?? '')
            .searchParams.get('sri');
    }
    catch
    {
        return null;
    }
}

/**
 *  Extracts an edit's chapter ID (either `ch` or `chapterId`).
 */
export const chapterOf = (d: EditData): string | null => d.ch ?? d.chapterId ?? null;

/**
 *  Specifies the possible shape any tracked edit might take.
 */
export interface EditKind
{
    /**
     *  The server response which proves the edit was accepted.
     */
    readonly echo: string;
    /**
     *  A function which tries to confirm a server response matches the edit sent.
     */
    match(d: EditData, e: EchoData, sri: Sri | null): boolean;
    /**
     *  The human-friendly message which describes the edit.
     */
    label(d: EditData): string;
}

/**
 *  A `match` expression - does the response have the same position as the requested edit?
 */
const samePos = (d: EditData, p: Position | undefined): boolean =>
    p !== undefined
    && p.chapterId === d.ch
    && p.path === d.path;

/**
 *  A `match` expression - does the response originate from the same author connection as the requested edit?
 */
const fromMe = (e: EchoData, sri: Sri | null): boolean =>
    !e.w
    || !sri
    || e.w.s === sri;

/**
 *  A `match` expression - a strong combination of `samePos` and `fromMe`.
 */
const atPos = (d: EditData, e: EchoData, sri: Sri | null): boolean =>
    samePos(d, e.p)
    && fromMe(e, sri)

/**
 *  A collection of the 10 possible kinds of edits.
 */
export const EDIT_KINDS =
{
    anaMove:        { echo: 'addNode',        match: atPos, label: (d) => `move ${d.orig ?? ''}${d.dest ?? ''}` },
    anaDrop:        { echo: 'addNode',        match: atPos, label: (d) => `drop ${d.role ?? ''}@${d.pos ?? ''}` },
    deleteNode:     { echo: 'deleteNode',     match: atPos, label: () => 'delete move/line' },
    promote:        { echo: 'promote',        match: atPos, label: () => 'promote variation' },
    forceVariation: { echo: 'forceVariation', match: atPos, label: () => 'variation setting' },
    shapes:         { echo: 'shapes',         match: atPos, label: () => 'arrows/circles' },
    setComment:     { echo: 'setComment',     match: atPos, label: (d) => `comment "${String(d.text ?? '').slice(0, 30)}"` },
    deleteComment:  { echo: 'deleteComment',  match: (d, e, sri) => samePos(d, e.p) && e.id === d.id && fromMe(e, sri), label: () => 'delete comment' },
    toggleGlyph:    { echo: 'glyphs',         match: atPos, label: () => 'annotation symbol' },
    setTag:         { echo: 'setTags',        match: (d, e, sri) => e.chapterId === d.chapterId && fromMe(e, sri), label: (d) => `tag ${d.name ?? ''}` },
} as const satisfies Readonly<Record<string, EditKind>>;

/**
 *  The name of an edit we track, as sent in a message's `t` field.
 */
export type EditKindName = keyof typeof EDIT_KINDS;

/**
 *  Determines whether a message type is one of the edits we track.
 */
export function isEditKindName(typeName: string): typeName is EditKindName
{
    return Object.hasOwn(EDIT_KINDS, typeName);
}
