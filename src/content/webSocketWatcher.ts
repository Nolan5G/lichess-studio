//====================================================================================================
//  Lichess WebSocket Watcher
//====================================================================================================
//

export interface WatchedLichessWebSocketSend
{
    url: string;
    data: unknown;
    readyState: number
}

export interface WatchedLichessWebSocketOpen
{
    url: string;
    alreadyOpen: boolean;
}

export interface WatchedLichessWebSocketMessage
{
    url: string;
    data: unknown;
}

export interface WatchedLichessWebSocketClose
{
    url: string;
    code: number;
}

export interface ILichessWebSocketHandlers
{
    onSend(e: WatchedLichessWebSocketSend): void;
    onOpen(e: WatchedLichessWebSocketOpen): void;
    onMessage(e: WatchedLichessWebSocketMessage): void;
    onClose(e: WatchedLichessWebSocketClose): void;
}

export interface LichessWebSocketWatcherOptions
{
    webSocketClass: typeof WebSocket;
    filter: (url: string) => boolean;
    onError: (error: unknown) => void;
}

type LichessWebSocketEvent =
    | { kind: 'send'; e: WatchedLichessWebSocketSend }
    | { kind: 'open'; e: WatchedLichessWebSocketOpen }
    | { kind: 'message'; e: WatchedLichessWebSocketMessage }
    | { kind: 'close'; e: WatchedLichessWebSocketClose };

const MAX_BUFFER_SIZE = 500;

/**
 *  `WebSocket.OPEN`, spelled out so this file does not depend on the global WebSocket.
 */
const OPEN = 1;

export interface ILichessWebSocketWatcher
{
    install(): void;

    /**
     * Begins delivering socket events (buffered ones first, in order).
     */
    start(handlers: ILichessWebSocketHandlers): void;

    uninstall(): void;
}

export class LichessWebSocketWatcher implements ILichessWebSocketWatcher
{
    #webSocketClass: typeof WebSocket;
    readonly #filter: (url: string) => boolean;
    readonly #onError: (error: unknown) => void;
    #originalSendPrototype: WebSocket['send'] | null = null;
    #watchedSockets = new WeakSet<WebSocket>();
    #buffer: LichessWebSocketEvent[] = [];
    #handlers: ILichessWebSocketHandlers | null = null;

    constructor({ webSocketClass, filter, onError }: LichessWebSocketWatcherOptions)
    {
        this.#webSocketClass = webSocketClass;
        this.#filter = filter;
        this.#onError = onError;
    }

    /**
     *  Hooks into `WebSocket.prototype.send`, which is safe to call twice.
     */
    install(): void
    {
        if (this.#originalSendPrototype)
        {
            return;
        }

        const prototype = this.#webSocketClass.prototype;
        const original = prototype.send;

        this.#originalSendPrototype = original;

        const watcher = this;

        prototype.send = function patchedSend(this: WebSocket, data)
        {
            watcher.#observeSend(this, data);
            original.call(this, data);
        };
    }

    /**
     *  Delivers buffered events, then live ones.
     */
    start(handlers: ILichessWebSocketHandlers): void
    {
        this.#handlers = handlers;

        for (const event of this.#buffer.splice(0))
        {
            this.#dispatch(handlers, event);
        }
    }

    uninstall(): void
    {
        if (!this.#originalSendPrototype)
        {
            return;
        }

        this.#webSocketClass.prototype.send = this.#originalSendPrototype;
        this.#originalSendPrototype = null;
        this.#handlers = null;
        this.#buffer.length = 0;
    }

    #observeSend(socket: WebSocket, data: Parameters<WebSocket['send']>[0])
    {
        try
        {
            this.#watch(socket);

            if(this.#filter(socket.url))
            {
                this.#deliver({ kind: 'send', e: { url: socket.url, data, readyState: socket.readyState } });
            }
        }
        catch (e)
        {
            this.#onError(e);
        }
    }

    #watch(socket: WebSocket): void
    {
        if(this.#watchedSockets.has(socket))
        {
            return;
        }

        this.#watchedSockets.add(socket);

        if(!this.#filter(socket.url))
        {
            return;
        }

        socket.addEventListener('open', () => this.#deliver({ kind: 'open', e: { url: socket.url, alreadyOpen: false } }));

        socket.addEventListener('message', (event: MessageEvent) => this.#deliver({ kind: 'message', e: { url: socket.url, data: event.data } }));

        socket.addEventListener('close', (event: CloseEvent) => this.#deliver({ kind: 'close', e: { url: socket.url, code: event.code } }));

        if(socket.readyState === OPEN)
        {
            this.#deliver({ kind: 'open', e: { url: socket.url, alreadyOpen: true } });
        }
    }

    #deliver(event: LichessWebSocketEvent): void
    {
        if (!this.#originalSendPrototype)
        {
            return;
        }

        if (this.#handlers)
        {
            this.#dispatch(this.#handlers, event);
            return;
        }

        this.#buffer.push(event);

        // If the buffer size is exceeded, only keep the newest events.

        if (this.#buffer.length > MAX_BUFFER_SIZE)
        {
            this.#buffer.shift();
        }
    }

    #dispatch(handlers: ILichessWebSocketHandlers, event: LichessWebSocketEvent)
    {
        try
        {
            switch (event.kind)
            {
                case 'send':
                    handlers.onSend(event.e);
                    break;
                case 'open':
                    handlers.onOpen(event.e);
                    break;
                case 'message':
                    handlers.onMessage(event.e);
                    break;
                case 'close':
                    handlers.onClose(event.e);
                    break;
            }
        }
        catch (e)
        {
            this.#onError(e);
        }
    }
}