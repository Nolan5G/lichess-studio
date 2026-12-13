//====================================================================================================
//  Content Script Entry
//====================================================================================================
//
//    Runs in the page's MAIN world at `document_start` on `https://lichess.org/study/*` (see manifest.json),
//    so it can watch the page's own study WebSocket.
//
//    Extension.js expects a default-exported SYNCHRONOUS function which does the setup and may return a
//    cleanup callback, so this stays tiny.

import { SafetyNetRuntime } from './safetyNetRuntime.ts';

export default function main(): () => void
{
    const runtime = new SafetyNetRuntime();

    return () => runtime.dispose();
}
