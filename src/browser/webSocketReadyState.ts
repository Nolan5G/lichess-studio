/**
 *  The values of `WebSocket.readyState`, spelled out so callers do not depend on the global `WebSocket`
 *  (it is not available in tests, and the page may have patched it).
 *
 *  @Remarks  An enum in all but name:  `erasableSyntaxOnly` forbids `enum`, so this is a frozen object
 *            plus a type of the same name.  Use it the same way:  `WebSocketReadyState.Open`.
 */
export const WebSocketReadyState =
{
    Connecting: 0,
    Open: 1,
    Closing: 2,
    Closed: 3,
} as const;

export type WebSocketReadyState = typeof WebSocketReadyState[keyof typeof WebSocketReadyState];
