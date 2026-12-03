/**
 * Node.js-specific helpers. Import from `typedrest/node`, so browser bundles do not pull in `node:async_hooks`.
 * Works in Node.js, Bun, Deno and Cloudflare Workers with Node.js compatibility enabled.
 * @module
 */

/// <reference types="node" />
import { AsyncLocalStorage } from "node:async_hooks";
import { RequestContext, RequestContextStorage } from "../http";

const storage = new AsyncLocalStorage<RequestContext>();

/**
 * Provides the context set by {@link withRequestContext} for the current asynchronous control flow.
 * Pass this to {@link http!RequestContextHttpClient}.
 */
export const asyncLocalRequestContext: RequestContextStorage = {
    get current() { return storage.getStore(); }
};

/**
 * Makes `context` the current context of {@link asyncLocalRequestContext} while `fn` runs, including any asynchronous work it starts.
 * Calls may be nested. The innermost context replaces outer ones completely; they are not merged.
 * @param context The context to apply to requests.
 * @param fn The code to run with the context.
 * @returns The result of `fn`.
 */
export function withRequestContext<T>(context: RequestContext, fn: () => T): T {
    return storage.run(context, fn);
}
