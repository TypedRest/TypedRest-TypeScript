/**
 * Per-call settings applied by {@link RequestContextHttpClient}.
 */
export interface RequestContext {
    /**
     * HTTP headers to set on every request. Replaces pre-existing headers with the same name.
     */
    headers?: RequestInit["headers"];
}

/**
 * Provides the {@link RequestContext} that applies to the request currently being sent.
 * Use `asyncLocalRequestContext` from `typedrest/node` on servers or {@link FixedRequestContextStorage} in browsers.
 */
export interface RequestContextStorage {
    /**
     * The context that applies to the request currently being sent. `undefined` if there is none.
     */
    readonly current: RequestContext | undefined;
}

/**
 * Applies the same {@link RequestContext} to every request.
 * Use this where per-call storage is not available, such as in browsers: create a {@link RequestContextHttpClient} and entry endpoint per scope (e.g., per user action).
 */
export class FixedRequestContextStorage implements RequestContextStorage {
    /**
     * Creates a new fixed request context storage.
     * @param current The context to apply to every request.
     */
    constructor(readonly current: RequestContext | undefined) {
    }
}
