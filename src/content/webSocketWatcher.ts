//====================================================================================================
//  Lichess WebSocket Watcher
//====================================================================================================
//

import type { IDisposable } from '../abstractions/disposable.ts';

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

export interface ILichessWebSocketWatcher extends IDisposable
{
    install(): void;

    /**
     * Begins delivering socket events (buffered ones first, in order).
     */
    start(handlers: ILichessWebSocketHandlers): void;
}

export class LichessWebSocketWatcher implements ILichessWebSocketWatcher
{
    private readonly _webSocketClass: typeof WebSocket;
    private readonly _filter: (url: string) => boolean;
    private readonly _onError: (error: unknown) => void;
    private _originalSendPrototype: WebSocket['send'] | null = null;
    private readonly _watchedSockets = new WeakSet<WebSocket>();
    private readonly _buffer: LichessWebSocketEvent[] = [];
    private _handlers: ILichessWebSocketHandlers | null = null;

    constructor({ webSocketClass, filter, onError }: LichessWebSocketWatcherOptions)
    {
        this._webSocketClass = webSocketClass;
        this._filter = filter;
        this._onError = onError;
    }

    /**
     *  Hooks into `WebSocket.prototype.send`, which is safe to call twice.
     */
    public install(): void
    {
        if (this._originalSendPrototype)
        {
            return;
        }

        const prototype = this._webSocketClass.prototype;
        const original = prototype.send;

        this._originalSendPrototype = original;

        const watcher = this;

        prototype.send = function patchedSend(this: WebSocket, data)
        {
            watcher.observeSend(this, data);
            original.call(this, data);
        };
    }

    /**
     *  Delivers buffered events, then live ones.
     */
    public start(handlers: ILichessWebSocketHandlers): void
    {
        this._handlers = handlers;

        for (const event of this._buffer.splice(0))
        {
            this.dispatch(handlers, event);
        }
    }

    /**
     *  Restores `WebSocket.prototype.send` and drops any handlers and buffered events.
     */
    public dispose(): void
    {
        if (!this._originalSendPrototype)
        {
            return;
        }

        this._webSocketClass.prototype.send = this._originalSendPrototype;
        this._originalSendPrototype = null;
        this._handlers = null;
        this._buffer.length = 0;
    }

    private observeSend(socket: WebSocket, data: Parameters<WebSocket['send']>[0])
    {
        try
        {
            this.watch(socket);

            if(this._filter(socket.url))
            {
                this.deliver({ kind: 'send', e: { url: socket.url, data, readyState: socket.readyState } });
            }
        }
        catch (e)
        {
            this._onError(e);
        }
    }

    private watch(socket: WebSocket): void
    {
        if(this._watchedSockets.has(socket))
        {
            return;
        }

        this._watchedSockets.add(socket);

        if(!this._filter(socket.url))
        {
            return;
        }

        socket.addEventListener('open', () => this.deliver({ kind: 'open', e: { url: socket.url, alreadyOpen: false } }));

        socket.addEventListener('message', (event: MessageEvent) => this.deliver({ kind: 'message', e: { url: socket.url, data: event.data } }));

        socket.addEventListener('close', (event: CloseEvent) => this.deliver({ kind: 'close', e: { url: socket.url, code: event.code } }));

        if(socket.readyState === OPEN)
        {
            this.deliver({ kind: 'open', e: { url: socket.url, alreadyOpen: true } });
        }
    }

    private deliver(event: LichessWebSocketEvent): void
    {
        if (!this._originalSendPrototype)
        {
            return;
        }

        if (this._handlers)
        {
            this.dispatch(this._handlers, event);
            return;
        }

        this._buffer.push(event);

        // If the buffer size is exceeded, only keep the newest events.

        if (this._buffer.length > MAX_BUFFER_SIZE)
        {
            this._buffer.shift();
        }
    }

    private dispatch(handlers: ILichessWebSocketHandlers, event: LichessWebSocketEvent)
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
            this._onError(e);
        }
    }
}