import type { DataTag, Query, QueryClient, QueryKey } from "@tanstack/query-core";
import type { Endpoint } from "typedrest/endpoints";

/**
 * The last element of every query and mutation key created by this package.
 * Identifies the TypedRest operation and its arguments.
 */
export interface OperationKey {
    /** The name of the operation, e.g. `read` or `readRange`. */
    readonly typedrest: string;
    readonly [argument: string]: unknown;
}

/**
 * Returns the hierarchical part of the query keys for an endpoint: the origin followed by the URL's path segments.
 * A query string becomes one more segment, so filtered views are children of the unfiltered resource.
 *
 * Keys for an endpoint start with the keys of the endpoints above it in the URL tree,
 * so invalidating `endpointKey(collection)` also invalidates the queries of its elements and their children.
 *
 * Keys do not identify the HTTP client or its credentials.
 * Use a separate `QueryClient` per set of credentials, or call `queryClient.clear()` when they change (e.g. on sign-out).
 * @param endpoint The endpoint or URL to get the key for.
 * @example
 * endpointKey(client.contacts.get("1")) // ["https://api.example.com", "contacts", "1"]
 */
export function endpointKey(endpoint: Endpoint | URL): string[] {
    const uri = endpoint instanceof URL ? endpoint : endpoint.uri;
    const key = [uri.origin, ...uri.pathname.split("/").filter(segment => segment !== "")];
    if (uri.search) key.push(uri.search);
    return key;
}

/**
 * Returns the query key for a specific operation on an endpoint, tagged with the type of data it returns.
 * @param endpoint The endpoint the operation is performed on.
 * @param operation The name of the operation, e.g. `read`.
 * @param args Arguments that distinguish different calls of the same operation, e.g. a range.
 */
export function operationKey<TData>(endpoint: Endpoint, operation: string, args?: Record<string, unknown>): DataTag<QueryKey, TData, Error> {
    return keyFor(endpoint, operation, args) as DataTag<QueryKey, TData, Error>;
}

/**
 * Returns the key for an operation on an endpoint, without a data type. Used directly as the key of mutations.
 */
export function keyFor(endpoint: Endpoint, operation: string, args?: Record<string, unknown>): QueryKey {
    return [...endpointKey(endpoint), { ...args, ...exactPath(endpoint), typedrest: operation }];
}

/**
 * Keeps URLs that differ only in slashes, e.g. `contacts/` and `contacts`, from sharing cached data.
 */
function exactPath(endpoint: Endpoint): { pathname?: string; } {
    const { pathname } = endpoint.uri;
    const normalized = "/" + pathname.split("/").filter(segment => segment !== "").join("/");
    return pathname === normalized ? {} : { pathname };
}

/**
 * Splits a key created by this package into the endpoint path and the operation.
 * @returns `undefined` if the key was not created by this package.
 */
export function parseKey(key: QueryKey): { path: string[]; operation: string; } | undefined {
    const last = key[key.length - 1] as Partial<OperationKey> | undefined;
    if (!last || typeof last !== "object" || typeof last.typedrest !== "string") return undefined;

    const path = key.slice(0, -1);
    if (path.length === 0 || !path.every(segment => typeof segment === "string")) return undefined;

    return { path: path as string[], operation: last.typedrest };
}

/**
 * Selects which queries to invalidate relative to an endpoint.
 * - `self`: queries on the endpoint itself.
 * - `subtree`: the endpoint and everything below it (e.g. a collection and its elements).
 * - `ancestors`: the endpoint and everything above it (e.g. an element, its collection and the entry endpoint).
 * - `lineage`: `ancestors` and `subtree` combined, leaving out siblings.
 * - `parent`: the `lineage` of the endpoint's parent (e.g. everything an RPC call on an element may have changed, including the element's collection).
 *
 * Filtered views (URLs with a query string) count as the resource they filter.
 */
export type InvalidateScope = "self" | "subtree" | "ancestors" | "lineage" | "parent";

function isPrefix(prefix: readonly string[], path: readonly string[]) {
    return prefix.length <= path.length && prefix.every((segment, i) => segment === path[i]);
}

/**
 * Determines whether a path ends with the query string segment added by {@link endpointKey}.
 * Path segments are percent-encoded and so never start with `?`.
 */
function hasQuery(path: readonly string[]) {
    return path.length > 0 && path[path.length - 1].startsWith("?");
}

/**
 * Removes the query string segment added by {@link endpointKey}, if any.
 */
function withoutQuery(path: readonly string[]): readonly string[] {
    return hasQuery(path) ? path.slice(0, -1) : path;
}

/**
 * Determines whether a query path lies within a scope relative to a target path.
 */
export function inScope(scope: InvalidateScope, target: readonly string[], path: readonly string[]): boolean {
    const filtered = hasQuery(target);
    target = withoutQuery(target);
    path = withoutQuery(path);
    const isSelf = () => target.length === path.length && isPrefix(target, path);
    const isBelow = () => filtered ? isSelf() : isPrefix(target, path);
    switch (scope) {
        case "self": return isSelf();
        case "subtree": return isBelow();
        case "ancestors": return isPrefix(path, target);
        case "lineage": return isBelow() || isPrefix(path, target);
        case "parent": return inScope("lineage", target.length > 1 ? target.slice(0, -1) : target, path);
    }
}

const streamingOperationNames = ["stream", "streamCollection", "poll"] as const;

/** The name of an operation in {@link streamingOperations}. */
export type StreamingOperation = typeof streamingOperationNames[number];

/**
 * Operations that keep a connection or polling loop open.
 * Invalidating them would restart the stream, and they pick up changes on their own, so they are left out of automatic invalidation.
 */
export const streamingOperations: ReadonlySet<string> = new Set(streamingOperationNames);

/**
 * Invalidates the queries created by this package for an endpoint and the endpoints around it.
 * Streaming queries are not invalidated, since they pick up changes on their own.
 * @param client The query client holding the queries.
 * @param endpoint The endpoint to invalidate relative to.
 * @param scope Which queries to invalidate relative to `endpoint`.
 */
export function invalidateEndpoint(client: QueryClient, endpoint: Endpoint, scope: InvalidateScope = "subtree"): Promise<void> {
    return invalidateExcept(client, endpoint, scope);
}

/**
 * Like {@link invalidateEndpoint}, but leaves out the subtree of `except`.
 */
export function invalidateExcept(client: QueryClient, endpoint: Endpoint, scope: InvalidateScope, except?: Endpoint): Promise<void> {
    const target = endpointKey(endpoint);
    const excluded = except && endpointKey(except);
    return client.invalidateQueries({
        predicate: query => {
            const parsed = parseKey(query.queryKey);
            return !!parsed && !streamingOperations.has(parsed.operation) && inScope(scope, target, parsed.path)
                && !(excluded && inScope("subtree", excluded, parsed.path));
        }
    });
}

/**
 * Updates the queries for a deleted endpoint and the endpoints below it, so components stop showing deleted data.
 * `exists` queries become `false`, observed streams are closed, other observed queries are reset and refetched and the rest are removed.
 * Does not wait for the refetches, since they usually fail with `NotFoundError`.
 */
export async function dropDeletedEndpoint(client: QueryClient, endpoint: Endpoint): Promise<void> {
    const target = endpointKey(endpoint);
    const reset = new Set<Query>();
    for (const query of client.getQueryCache().getAll()) {
        const parsed = parseKey(query.queryKey);
        if (!parsed || !inScope("subtree", target, parsed.path)) continue;

        const { operation } = parsed;
        const filters = { queryKey: query.queryKey, exact: true };
        if (operation === "exists") {
            await client.cancelQueries(filters);
            client.setQueryData(query.queryKey, false);
        }
        else if (query.getObserversCount() === 0) client.removeQueries(filters);
        else if (streamingOperations.has(operation)) await client.cancelQueries(filters);
        else reset.add(query);
    }
    // Clears the data right away; resetQueries() catches errors from the refetches, so leaving it unawaited is safe
    if (reset.size > 0) void client.resetQueries({ predicate: query => reset.has(query) });
}
