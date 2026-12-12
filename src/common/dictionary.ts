/**
 *  Determines if an unknown object is a plain object / not null / not a list.
 */
export type Dictionary = Record<string, unknown>;

/**
 *  Determines if an unknown object is a plain object / not null / not a list.
 */
export function isDictionary(obj: unknown): obj is Dictionary
{
    return typeof obj === 'object' && obj !== null && !Array.isArray(obj);
}