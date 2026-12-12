//====================================================================================================
//  Lichess Move Tree
//====================================================================================================
//
//    This contains interfaces and operations related to the move tree (which exists in memory by the Lichess client).
//
//    A usual operation is to turn this into PGN text so a rescued copy can be pasted back (Study > Add Chapter > PGN)
//
//    The code shape in this file is partially adapted from Lichess - `ui/lib/src/tree/types.ts` (TreeNodeBase).
//    Glyph IDs ARE the PGN "numeric annotation glyph" numbers.
//    Nodes flagged with `comp` come from computer analysis and are skipped.
//
//    Known Limitations:
//        Comment Authors ([%anno]), clocks, and interactive-lesson (gamebook) data are not written.

/**
 *  A comment attached to a specific tree node.
 */
export interface TreeComment
{
    id: string;
    /**
     *  The author of the comment.
     */
    by: string | { id: string; name: string };
    /**
     *  The actual text displayed in the comment.
     */
    text: string;
    /**
     *  A computer analysis flag (usually skipped)
     */
    comp?: boolean;
}

/**
 *  A chess symbol like `!` or `?!`.
 */
export interface Glyph
{
    /**
     *  The PGN annotation number, which can be represented as `$1`.
     */
    id: number;
    name?: string;
    symbol?: string;
    comp?: boolean;
}

/**
 *  Defines either an arrow (which has a `dest`) or a circle (which has no `dest) on the board, with a defined color.
 */
export interface Shape
{
    orig: string;
    dest?: string;
    brush?: string;
}

/**
 *  Specifies a single move (node) in the move tree.
 */
export interface TreeNode
{
    id?: string;
    /**
     *  The half-move count.  e.g. 1 = White's first move, 2 = Black's first move, etc.
     */
    ply: number;
    uci?: string;
    fen: string;
    /**
     *  The move as text.  e.g. Nf3, Bc4, Qg5, O-O, etc.
     */
    san?: string;
    children?: TreeNode[];
    comments?: TreeComment[];
    glyphs?: Glyph[];
    shapes?: Shape[];
    clock?: number;
    /**
     *  The computer analysis flag.
     */
    comp?: boolean;
    forceVariation?: boolean;
}

/**
 *  The standard starting chess position in FEN format.
 */
const STANDARD_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/**
 *  Represents the possible colors a shape (arrow / circle) can accept.
 */
const BRUSH: Readonly<Record<string, string>> =
{
    green: 'G',
    red: 'R',
    blue: 'B',
    yellow: 'Y'
};

/**
 *  A node's children, minus moves included via computer analysis.
 */
const visibleKids = (n: TreeNode): TreeNode[] =>
    (n.children ?? []).filter((c) => !c.comp);

/**
 *  Determines whose turn it is - even `ply` means it is Black's move, odd `ply` means it is White's move.
 */
const isBlack = (n: TreeNode): boolean =>
    n.ply % 2 === 0;

/**
 *  A comment cleanup function which swaps braces for parentheses and trims the text.
 *
 *  @Remarks  Braces `{}` delimit comments in a PGN format, so a comment containing one would break the file.
 */
const clean = (t: string): string =>
    t.replace(/[{}]/g, (c) => (c === '{' ? '(' : ')')).trim();

/**
 *  Turns arrows and circles into PGN's comment commands.
 *
 *  @Remarks  `[%csl Re5]` for squares and `[%cal Gg1f3]` for arrows.
 */
function shapeText(shapes: Shape[] | undefined): string
{
    const squares: string[] = [];
    const arrows: string[] = [];

    for (const s of shapes ?? [])
    {
        const b = BRUSH[s.brush ?? ''] ?? 'G';

        if (s.dest && s.dest !== s.orig)
        {
            arrows.push(b + s.orig + s.dest);
        }
        else
        {
            squares.push(b + s.orig);
        }
    }

    const squareText = (squares.length ? `[%csl ${squares.join(',')}]` : '');
    const arrowText = (arrows.length ? `[%cal ${arrows.join(',')}]` : '')

    return squareText + arrowText;
}

/**
 *  Collects a node's glyphs, comments, and shapes.
 *
 *  @Remarks  This also reports whether any comment text exists, which affects numbering.
 */
function annotations(node: TreeNode): { tokens: string[]; interrupted: boolean }
{
    const tokens: string[] = [];

    for (const g of node.glyphs ?? [])
    {
        if(!g.comp)
            tokens.push(`$${g.id}`)
    }

    const texts = (node.comments ?? [])
        .filter((c) => !c.comp)
        .map((c) => clean(c.text))
        .filter(Boolean);

    const sh = shapeText(node.shapes);

    if (sh)
        texts.push(sh);

    for (const t of texts)
    {
        tokens.push(`{${t}}`);
    }

    return { tokens, interrupted: texts.length > 0}
}

/**
 *  This returns the appropriate move number.
 *
 *  @Remarks
 *
 *  With White to move, this always returns '#.'
 *  With Black to move, this either returns a '' or '#...' if forced.
 */
function moveNumber(node: TreeNode, force: boolean): string
{
    if(!isBlack(node))
        return `${Math.ceil(node.ply / 2)}.`

    return force ? `${node.ply / 2}...` : '';
}

/**
 *  Writes a complete tree "line" of moves, plus variations encountered along the way, in PGN format to a string array.
 */
function emitLine(first: TreeNode, forceNum: boolean, variations: TreeNode[], out: string[]): void
{
    let currentMove = first;
    let alternativeMoves = variations;
    let isNumberForcedToDisplay = forceNum;

    for(;;)
    {
        out.push( moveNumber( currentMove, isNumberForcedToDisplay ) + (currentMove.san ?? '--'));

        const annotated = annotations(currentMove);

        out.push(...annotated.tokens);

        for (const m of alternativeMoves)
        {
            out.push('(');
            emitLine(m, true, [], out);
            out.push(')');
        }

        const [next, ...rest] = visibleKids(currentMove);

        if(!next)
        {
            return;
        }

        isNumberForcedToDisplay = annotated.interrupted || alternativeMoves.length > 0;
        alternativeMoves = rest;
        currentMove = next;
    }
}

/**
 *  This builds an entire PGN files with header tags, setups / FEN, comments, and result.
 */
export function treeToPgn(root: TreeNode, { headers = {} }: { headers?: Record<string, string> } = {}): string
{
    const tags: Record<string, string> =
    {
        Event: 'Rescued study chapter',
        Site: 'lichess.org',
        Result: '*',
        ...headers
    };

    if (root.fen && root.fen !== STANDARD_FEN)
    {
        tags['SetUp'] = '1';
        tags['FEN'] = root.fen;
    }

    const head = Object.entries(tags)
        .map(([key, value]) => `[${key} "${value.replace(/"/g, "'")}"]`)
        .join('\n');

    const out: string[] = [...annotations(root).tokens];

    const [first, ...rest] = visibleKids(root);

    if(first)
        emitLine(first, true, rest, out);

    out.push('*');

    const body = out.join(' ')
        .replace(/\( /g, '(')
        .replace(/ \)/g, ')');

    return `${head}\n\n${body}\n`;
}

/**
 *  A JSON copy of the move tree, with engine evaluation data (`ceval`, `threat`, `eval`) dropped.
 */
export function serializeTree(root: TreeNode): string
{
    return JSON.stringify(
        root,
        (key, value: unknown) => (key === 'ceval' || key === 'threat' || key === 'eval' || typeof value === 'function') ? undefined : value
    );
}