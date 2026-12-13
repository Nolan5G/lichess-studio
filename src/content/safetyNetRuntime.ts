//====================================================================================================
//  Safety Net Runtime
//====================================================================================================
//
//    Builds the real parts and turns the safety net on.
//    This is the only file which knows about both the logic and the browser.
//
//    NOT covered by automated tests (it needs a real page); the logic it wires together is.
//

import { SystemClock } from '../abstractions/clock.ts';
import { InProcessLock } from '../abstractions/lock.ts';
import type { IDisposable } from '../abstractions/disposable.ts';
import type { ILock } from '../abstractions/lock.ts';
import { IndexedDB } from '../browser/indexedDB.ts';
import { LocalStorageWithJson } from '../browser/localStorage.ts';
import { WebLock } from '../browser/webLock.ts';
import { StudyEditGuard } from '../lichess/study/editGuard.ts';
import { StudyEditJournal } from '../lichess/study/editJournal.ts';
import { isStudySocketUrl } from '../lichess/study/editProtocol.ts';
import type { StatusAction } from '../lichess/study/editStatus.ts';
import { LichessStudyPage } from '../lichess/study/webPageModels.ts';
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

export class SafetyNetRuntime implements IDisposable
{
    private readonly _window: Window & typeof globalThis;
    private readonly _page: LichessStudyPage;
    private readonly _watcher: LichessWebSocketWatcher;
    private readonly _cleanups: Array<() => void> = [];
    private _disposed = false;

    /**
     *  Set once setup has built it;  null until then (and forever, if setup failed or it was disposed).
     */
    private _safetyNet: StudySafetyNet | null = null;

    /**
     *  Set once the page has a `<body>` to mount it in.
     */
    private _banner: StatusBanner | null = null;

    /**
     *  Resolves when setup is complete.  Never rejects (failures are logged).
     */
    public readonly ready: Promise<void>;

    constructor(window: Window & typeof globalThis = globalThis.window)
    {
        this._window = window;

        // Every assumption about `window.lichess` lives in `lichess/study/webPageModels.ts`.
        this._page = new LichessStudyPage(window);

        // 1.  Hook the socket SYNCHRONOUSLY, before anything async, so we cannot miss Lichess opening its connection.
        //     Events are buffered until step 2 is done.

        this._watcher = new LichessWebSocketWatcher({ webSocketClass: window.WebSocket, filter: isStudySocketUrl, onError: warn });
        this._watcher.install();

        this.ready = this.setUp().catch(warn);
    }

    public dispose(): void
    {
        this._disposed = true;
        this._watcher.dispose();

        for (const cleanup of this._cleanups.splice(0))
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

    private async setUp(): Promise<void>
    {
        const clock = new SystemClock();
        const store = new LocalStorageWithJson(this._window.localStorage);
        const config = resolveConfig();
        const log = new UsageLog({ store });
        const tripwire = new Tripwire({ store, config, log });
        const pacer = new WsPacer({ config, tripwire, log });
        const storage = new IndexedDB(this._window.indexedDB, DATABASE_NAME);

        const journal = new StudyEditJournal(storage);
        await journal.init();

        const guard = new StudyEditGuard({
            journal,
            storage,
            page: this._page,
            clock,
            onChange: () => this.render(),
        });
        await guard.init();

        if (this._disposed)
        {
            return;
        }

        const safetyNet = new StudySafetyNet({
            journal,
            guard,
            pacer,
            tripwire,
            page: this._page,
            clock,
            getOnline: () => this._window.navigator.onLine,
        });

        this._safetyNet = safetyNet;

        // 2.  Start delivering socket events (the buffered ones come first).

        this._watcher.start(safetyNet);

        this.whenBodyExists(() => this.mountBanner(safetyNet));

        const reloadHook = this._page.hookReload(() => safetyNet.onStudyReload());
        this._cleanups.push(() => reloadHook.dispose());

        // For future sync code:  every HTTP request to Lichess must go through this gate.

        const httpGate = new HttpGate({ config, tripwire, store, locks: this.createLock(), log, clock });

        // Handy in the DevTools console:  __lichessStudio.usage()

        this.publishConsoleHandle({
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
    private createLock(): ILock
    {
        const locks = this._window.navigator.locks;

        return locks ? new WebLock(locks) : new InProcessLock();
    }

    private whenBodyExists(callback: () => void): void
    {
        const document = this._window.document;

        if (document.body)
        {
            callback();
            return;
        }

        document.addEventListener('DOMContentLoaded', callback, { once: true });
        this._cleanups.push(() => document.removeEventListener('DOMContentLoaded', callback));
    }

    private mountBanner(safetyNet: StudySafetyNet): void
    {
        if (this._disposed)
        {
            return;
        }

        const banner = new StatusBanner(this._window.document, (action) => { this.onBannerAction(action).catch(warn); });

        this._banner = banner;
        this._cleanups.push(() => banner.dispose());

        const timer = this._window.setInterval(() => this.onTick(safetyNet), TICK_MS);
        this._cleanups.push(() => this._window.clearInterval(timer));

        this.render();
    }

    private publishConsoleHandle(handle: object): void
    {
        Reflect.set(this._window, CONSOLE_HANDLE, handle);

        this._cleanups.push(() => { Reflect.deleteProperty(this._window, CONSOLE_HANDLE); });
    }

    //------------------------------------------------------------------------------------------
    //  Event handlers
    //------------------------------------------------------------------------------------------

    private onTick(safetyNet: StudySafetyNet): void
    {
        safetyNet.tick().then(() => this.render(), warn);
    }

    private async onBannerAction(action: StatusAction): Promise<void>
    {
        const safetyNet = this._safetyNet;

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
                    await this._window.navigator.clipboard.writeText(rescue.pgn);
                }
                break;
            case 'downloadPgn':
                if (rescue?.pgn)
                {
                    this.download(`rescued-${rescue.chapterId}.pgn`, rescue.pgn);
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

        this.render();
    }

    //------------------------------------------------------------------------------------------
    //  Helpers
    //------------------------------------------------------------------------------------------

    private render(): void
    {
        if (this._safetyNet && this._banner)
        {
            this._banner.render(this._safetyNet.status());
        }
    }

    private download(fileName: string, text: string): void
    {
        const url = URL.createObjectURL(new Blob([text], { type: 'application/x-chess-pgn' }));

        const anchor = this._window.document.createElement('a');
        anchor.href = url;
        anchor.download = fileName;
        anchor.click();

        this._window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
}
