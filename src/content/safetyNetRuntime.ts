//====================================================================================================
//  Safety Net Runtime
//====================================================================================================
//
//    Builds the real parts and turns the safety net on.
//    This is the only file which knows about both the logic and the browser.
//
//    NOT covered by automated tests (it needs a real page); the logic it wires together is.
//

import type { Clock } from '../abstractions/clock.ts';
import { InProcessLock } from '../abstractions/lock.ts';
import type { Lock } from '../abstractions/lock.ts';
import { IndexedDB } from '../browser/indexedDB.ts';
import { LocalStorageWithJson } from '../browser/localStorage.ts';
import { WebLock } from '../browser/webLock.ts';
import { StudyEditGuard } from '../lichess/study/editGuard.ts';
import { StudyEditJournal } from '../lichess/study/editJournal.ts';
import { isStudySocketUrl } from '../lichess/study/editProtocol.ts';
import type { StatusAction } from '../lichess/study/editStatus.ts';
import { serializeTree, treeToPgn } from '../lichess/study/moveTree.ts';
import { hookStudyReload, readCurrent, readTitle, readTreeRoot } from '../lichess/study/webPageModels.ts';
import type { IStudyCurrentChapterSnapshot, LichessPageModel } from '../lichess/study/webPageModels.ts';
import { resolveConfig } from '../network/limits/config.ts';
import { HttpGate } from '../network/limits/httpRequestGate.ts';
import { Tripwire } from '../network/limits/tripwire.ts';
import { UsageLog } from '../network/limits/usageLog.ts';
import { WsPacer } from '../network/limits/webSocketsPacer.ts';
import { StatusBanner } from './statusBanner.ts';
import { StudySafetyNet } from './studySafetyNet.ts';
import { LichessWebSocketWatcher } from './webSocketWatcher.ts';

const TICK_MS = 2_000;

const DATABASE_NAME = 'lichess-studio';

/**
 *  The name of the DevTools console handle:  `__lichessStudio.usage()`
 */
const CONSOLE_HANDLE = '__lichessStudio';

const warn = (error: unknown): void => console.warn('[lichess-studio]', error);

class WindowClock implements Clock
{
    readonly #window: Window;

    constructor(window: Window)
    {
        this.#window = window;
    }

    now(): number
    {
        return Date.now();
    }

    sleep(ms: number): Promise<void>
    {
        return new Promise<void>((resolve) => { this.#window.setTimeout(resolve, ms); });
    }
}

export class SafetyNetRuntime
{
    readonly #window: Window & typeof globalThis;
    readonly #page: LichessPageModel;
    readonly #watcher: LichessWebSocketWatcher;
    readonly #cleanups: Array<() => void> = [];
    #stopped = false;

    /**
     *  Set once setup has built it;  null until then (and forever, if setup failed or was stopped).
     */
    #safetyNet: StudySafetyNet | null = null;

    /**
     *  Set once the page has a `<body>` to mount it in.
     */
    #banner: StatusBanner | null = null;

    /**
     *  Resolves when setup is complete.  Never rejects (failures are logged).
     */
    readonly ready: Promise<void>;

    constructor(window: Window & typeof globalThis = globalThis.window)
    {
        this.#window = window;

        // Every assumption about `window.lichess` lives in `lichess/study/webPageModels.ts`.
        this.#page = window;

        // 1.  Hook the socket SYNCHRONOUSLY, before anything async, so we cannot miss Lichess opening its connection.
        //     Events are buffered until step 2 is done.

        this.#watcher = new LichessWebSocketWatcher({ webSocketClass: window.WebSocket, filter: isStudySocketUrl, onError: warn });
        this.#watcher.install();

        this.ready = this.#setUp().catch(warn);
    }

    stop(): void
    {
        this.#stopped = true;
        this.#watcher.uninstall();

        for (const cleanup of this.#cleanups.splice(0))
        {
            try
            {
                cleanup();
            }
            catch (e)
            {
                warn(e);
            }
        }
    }

    //------------------------------------------------------------------------------------------
    //  Setup
    //------------------------------------------------------------------------------------------

    async #setUp(): Promise<void>
    {
        const store = new LocalStorageWithJson(this.#window.localStorage);
        const config = resolveConfig();
        const log = new UsageLog({ store });
        const tripwire = new Tripwire({ store, config, log });
        const pacer = new WsPacer({ config, tripwire, log });
        const storage = new IndexedDB(this.#window.indexedDB, DATABASE_NAME);

        const journal = new StudyEditJournal(storage);
        await journal.init();

        const guard = new StudyEditGuard({
            journal,
            storage,
            snapshotProvider: () => this.#takeSnapshot(),
            getCurrent: () => readCurrent(this.#page),
            onChange: () => this.#render(),
        });
        await guard.init();

        if (this.#stopped)
        {
            return;
        }

        const safetyNet = new StudySafetyNet({
            journal,
            guard,
            pacer,
            tripwire,
            getOnline: () => this.#window.navigator.onLine,
            getCurrent: () => readCurrent(this.#page),
        });

        this.#safetyNet = safetyNet;

        // 2.  Start delivering socket events (the buffered ones come first).

        this.#watcher.start(safetyNet);

        this.#whenBodyExists(() => this.#mountBanner(safetyNet));

        this.#cleanups.push(hookStudyReload(this.#page, () => safetyNet.onStudyReload()));

        // For future sync code:  every HTTP request to Lichess must go through this gate.

        const httpGate = new HttpGate({ config, tripwire, store, locks: this.#createLock(), log, clock: new WindowClock(this.#window) });

        // Handy in the DevTools console:  __lichessStudio.usage()

        this.#publishConsoleHandle({
            net: safetyNet,
            journal,
            guard,
            pacer,
            tripwire,
            httpGate,
            usage: () => log.summary(),
        });
    }

    /**
     *  Web Locks are shared across tabs;  the in-process fallback only covers this tab.
     */
    #createLock(): Lock
    {
        const locks = this.#window.navigator.locks;

        return locks ? new WebLock(locks) : new InProcessLock();
    }

    #whenBodyExists(callback: () => void): void
    {
        const document = this.#window.document;

        if (document.body)
        {
            callback();
            return;
        }

        document.addEventListener('DOMContentLoaded', callback, { once: true });
        this.#cleanups.push(() => document.removeEventListener('DOMContentLoaded', callback));
    }

    #mountBanner(safetyNet: StudySafetyNet): void
    {
        if (this.#stopped)
        {
            return;
        }

        const banner = new StatusBanner(this.#window.document, (action) => { this.#onBannerAction(action).catch(warn); });

        this.#banner = banner;
        this.#cleanups.push(() => banner.destroy());

        const timer = this.#window.setInterval(() => this.#onTick(safetyNet), TICK_MS);
        this.#cleanups.push(() => this.#window.clearInterval(timer));

        this.#render();
    }

    #publishConsoleHandle(handle: object): void
    {
        Reflect.set(this.#window, CONSOLE_HANDLE, handle);

        this.#cleanups.push(() => { Reflect.deleteProperty(this.#window, CONSOLE_HANDLE); });
    }

    //------------------------------------------------------------------------------------------
    //  Event handlers
    //------------------------------------------------------------------------------------------

    #onTick(safetyNet: StudySafetyNet): void
    {
        safetyNet.tick().then(() => this.#render(), warn);
    }

    async #onBannerAction(action: StatusAction): Promise<void>
    {
        const safetyNet = this.#safetyNet;

        if (!safetyNet)
        {
            return;
        }

        const rescue = safetyNet.rescues()[0];

        switch (action)
        {
            case 'copyPgn':
                if (rescue?.pgn)
                {
                    await this.#window.navigator.clipboard.writeText(rescue.pgn);
                }
                break;
            case 'downloadPgn':
                if (rescue?.pgn)
                {
                    this.#download(`rescued-${rescue.chapterId}.pgn`, rescue.pgn);
                }
                break;
            case 'dismiss':
                if (rescue)
                {
                    safetyNet.dismiss(rescue.key);
                }
                break;
            case 'resume':
                safetyNet.resume();
                break;
        }

        this.#render();
    }

    //------------------------------------------------------------------------------------------
    //  Helpers
    //------------------------------------------------------------------------------------------

    #render(): void
    {
        if (this.#safetyNet && this.#banner)
        {
            this.#banner.render(this.#safetyNet.status());
        }
    }

    #takeSnapshot(): IStudyCurrentChapterSnapshot
    {
        const current = readCurrent(this.#page);
        const root = readTreeRoot(this.#page);

        if (!current || !root)
        {
            throw new Error('analysis tree not available');
        }

        return { ...current, pgn: treeToPgn(root, { headers: { Event: readTitle(this.#page) } }), treeJson: serializeTree(root) };
    }

    #download(fileName: string, text: string): void
    {
        const url = URL.createObjectURL(new Blob([text], { type: 'application/x-chess-pgn' }));

        const anchor = this.#window.document.createElement('a');
        anchor.href = url;
        anchor.download = fileName;
        anchor.click();

        this.#window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
}
