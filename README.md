# Lichess Studio

## 📖 About

**Lichess Studio** is an experimental browser extension to enhance the user experience with studies on Lichess (https://lichess.org/study).

This is currently developed to target Opera / Firefox. <br/>

I currently do not intend on public releases of the extension - you must build the codebase and launch it locally.

Not endorsed by the Lichess organization and the design may violate their terms of service. <br/>
<u>Use at your own risk.</u>

## Features

### Offline Edit Recovery

As motivational context, I have a terrible internet connection setup. <br/>
A decent internet plan, a distant Wi-Fi router (5 - 10 meters away), multiple walls, old 2011-era Wi-Fi dongle, and up to four people using it at any given moment.

When a study page loses its connection, Lichess lets you keep making edits locally. <br/>
When the page reconnects, Lichess reloads the chapter from the server's copy. <br/>
Everything you did while offline is overwritten - TERRIBLE.

<u>**Edit Journal**</u>

This observes the study page's WebSocket and for the current chapter it records each edit in-memory. <br/>

The types of edits included:
- chess moves
- deleted lines / promoted variations.
- comments
- annotation symbols
- arrows & circles
- PGN tags.

These are tracked until the server confirms the edit, and dropped thereafter.

Any edits which remain unconfirmed beyond a short grace period will be counted `At Risk`. <br/>
These are saved as snapshots to your browser's **IndexedDB**, which survives page refreshes.

<u>**Rescue Snapshots**</u>

This typically contains the PGN, full move tree, and a list of the edits at risk.

If there are any edits at risk, a snapshot is taken every couple of seconds.

<u>**Replay Edits**</u>

Once the connection is stable again, re-play each edit again. <br/>
These are ran through a WebSocket pacer to try respecting Lichess's messaging limits. 

<u>**Status Banner**</u>

A small bar will occasionally appear at the top of the study page and show the current state.

- Waiting for Confirmation
- Offline
- Rescued
- Sync Stopped

<u>**Lichess Limits**</u>

I've taken some precautions to try safely sending edits back to Lichess's server.

For WebSocket connections...
- Lichess seems to allow 60 messages per 15 second period.
- We count messages sent by our replays / the page's normal edits.
- Enforce minimum gaps between messages.
- Add a small random jitter.
- Wait for the connection to settle after reconnecting.

For HTTP requests...
- One request at a time across all tabs, minimum spacing, with an hourly cap.
- Any response of HTTP 429 / forced disconnect starts a cooldown period.
- A second trip stops everything until we manually resume it ourselves.

Usage statistics are available in **DevTools**: `__lichessStudio.usage()`.

## Roadmap

- [ ] Replay queued edits to Lichess once the connection is stable again (use the Websocket Pacer).
- [ ] Popup or sidebar UI for browsing and restoring rescue copies.
- [ ] Background service worker.
- [ ] Improved comment writing experience - template picker, emoji picker, data gatherers.

## Getting Started

- `npm install`
- `npm run dev:opera` or `npm run dev:firefox`
- `npm run build`
- `npm run check` for Type Check + Tests
- `npm run docs` for TypeDoc output to `docs/`.

## License

