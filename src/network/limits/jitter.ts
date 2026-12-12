//====================================================================================================
//  Jitter
//====================================================================================================
//
//    A technique which adds deliberate random delays to the timing of communication / retry attempts.
//
//    For our purposes, we're using it as an admittedly weak attempt to avoid our processes being classified
//    as bot activity or automations.
//
//    In practice, it's usually meant for multi-client scenarios to avoid a unified "Retry Storm" on servers.
//

export function jitterMs(cfg: { jitterMinMs: number; jitterMaxMs: number }, random: () => number): number
{
    return cfg.jitterMinMs + Math.floor(random() * (cfg.jitterMaxMs - cfg.jitterMinMs + 1));
}
