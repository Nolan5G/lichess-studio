/**
 *  Specifies an object which holds something that must be released:  a patched page method, a timer, a DOM node, ...
 *
 *  @Remarks  Like .NET's `IDisposable`:  `dispose()` is safe to call more than once,
 *            and the object should not be used afterwards.
 */
export interface IDisposable
{
    dispose(): void;
}
