import type { QueryClient } from "@tanstack/query-core";
import type { Endpoint } from "typedrest/endpoints";
import { endpointKey, parseKey } from "./keys";

// Shared endpoint instances per query client, grouped by the path of their query keys, so they can be dropped together with their queries.
type Registry = Map<string, Endpoint[]>;

const registries = new WeakMap<QueryClient, Registry>();

function pathId(path: readonly string[]) {
    return JSON.stringify(path);
}

function registryFor(client: QueryClient): Registry {
    const existing = registries.get(client);
    if (existing) return existing;

    const registry: Registry = new Map();
    registries.set(client, registry);

    // Drop shared instances once TanStack has removed every query for their path.
    // Batched, so removing many queries at once (e.g. clear()) stays fast.
    let removedPaths: Set<string> | undefined;
    const evict = (candidates: Set<string>) => {
        removedPaths = undefined;

        const livePaths = new Set<string>();
        for (const query of client.getQueryCache().getAll()) {
            const parsed = parseKey(query.queryKey);
            if (parsed) livePaths.add(pathId(parsed.path));
        }
        for (const path of candidates) {
            if (!livePaths.has(path)) registry.delete(path);
        }
    };
    client.getQueryCache().subscribe(event => {
        if (event.type !== "removed") return;
        const removed = parseKey(event.query.queryKey);
        if (!removed) return;
        if (!removedPaths) {
            const candidates = new Set<string>();
            removedPaths = candidates;
            queueMicrotask(() => evict(candidates));
        }
        removedPaths.add(pathId(removed.path));
    });
    return registry;
}

/**
 * Determines whether two endpoints are interchangeable: same URL, class, HTTP client and configuration.
 */
function isSameEndpoint(a: Endpoint, b: Endpoint) {
    return a.uri.href === b.uri.href
        && a.constructor === b.constructor
        && a.httpClient === b.httpClient
        && a.serializer === b.serializer
        && a.errorHandler === b.errorHandler
        && a.linkExtractor === b.linkExtractor;
}

/**
 * Returns the endpoint instance this package uses for queries and mutations on the same URL as `endpoint`.
 *
 * TypedRest keeps ETags and capabilities (such as `setAllowed`) on endpoint objects.
 * This package shares one instance per query client, URL, endpoint class, HTTP client, serializer, error handler and link extractor,
 * so you may create child endpoints freely (e.g. on every render), as long as the entry endpoint they descend from is created once.
 * A new entry endpoint usually has a new HTTP client, so its endpoints share no state with earlier ones.
 * Use this function to read state such as `setAllowed` or `responseCache` from that shared instance.
 * @param client The query client.
 * @param endpoint Any endpoint instance for the URL.
 * @returns The shared instance, or `endpoint` itself if no query has used this URL yet.
 */
export function endpointFor<TEndpoint extends Endpoint>(client: QueryClient, endpoint: TEndpoint): TEndpoint {
    return findShared(registryFor(client).get(pathId(endpointKey(endpoint))), endpoint) ?? endpoint;
}

function findShared<TEndpoint extends Endpoint>(entries: readonly Endpoint[] | undefined, endpoint: TEndpoint) {
    return entries?.find(entry => isSameEndpoint(entry, endpoint)) as TEndpoint | undefined;
}

/**
 * Like {@link endpointFor}, but registers `endpoint` as the shared instance if there is none yet.
 * Only call this when a query for the endpoint exists or is about to be created, so the entry can be evicted again.
 */
export function adoptEndpoint<TEndpoint extends Endpoint>(client: QueryClient, endpoint: TEndpoint): TEndpoint {
    const registry = registryFor(client);
    const path = pathId(endpointKey(endpoint));
    const entries = registry.get(path) ?? [];
    const existing = findShared(entries, endpoint);
    if (existing) return existing;

    registry.set(path, [...entries, endpoint]);
    return endpoint;
}
