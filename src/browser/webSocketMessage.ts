import { isDictionary } from '../common/dictionary.ts'

/**
 *  Specifies a WebSocket message sent in either direction (client or server).
 *
 *  @Remarks  The actual fields on the protocol are {`t`, `d`, `v`}; see `RawWebSocketMessage`.
 */
export interface WebSocketMessage
{
    typeName: string;
    data?: unknown;
    versionNumber?: number
}

/**
 *  Specifies a WebSocket message exactly as it appears on the wire.
 */
export interface RawWebSocketMessage
{
    t: string;
    d?: unknown;
    v?: number;
}

/**
 *  Determines if an object is a Web Socket Message, as it appears on the wire.
 */
export function isRawWebSocketMessage(message: unknown): message is RawWebSocketMessage
{
    return isDictionary(message) && typeof message['t'] === 'string';
}

/**
 *  Renames the wire fields {`t`, `d`, `v`} to their descriptive names.
 */
export function fromRawWebSocketMessage(raw: RawWebSocketMessage): WebSocketMessage
{
    const message: WebSocketMessage = { typeName: raw.t };

    if (raw.d !== undefined)
    {
        message.data = raw.d;
    }

    if (typeof raw.v === 'number')
    {
        message.versionNumber = raw.v;
    }

    return message;
}

/**
 *  Transforms raw text into a Web Socket Message if valid, otherwise null.
 *
 *  @Remarks  Pings (`p`) and anything which is not a JSON message give null.
 */
export function parseWebSocketMessage(data: unknown): WebSocketMessage | null
{
    if (typeof data !== 'string' || data.length < 2 || data[0] !== '{')
    {
        return null;
    }

    try
    {
        const message: unknown = JSON.parse(data);

        return isRawWebSocketMessage(message) ? fromRawWebSocketMessage(message) : null;
    }
    catch
    {
        return null;
    }
}

/**
 *  Unpacks a bundle of several WebSocket messages into a flat list.
 *
 *  @Remarks  The server sometimes wraps several events as {t: 'batch', d: [...]}.
 */
export function flattenWebSocketMessages(message: WebSocketMessage | null): WebSocketMessage[]
{
    if (!message)
    {
        return [];
    }

    if (message.typeName === 'batch' && Array.isArray(message.data))
    {
        return message.data
            .filter(isRawWebSocketMessage)
            .flatMap((raw) => flattenWebSocketMessages(fromRawWebSocketMessage(raw)));
    }

    return [message];
}
