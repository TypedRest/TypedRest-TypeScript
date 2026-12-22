import { replaceEqualDeep, type DataTag, type InfiniteData, type QueryClient, type QueryFunction, type QueryKey } from "@tanstack/query-core";
import type { Endpoint, EntryEndpoint } from "typedrest/endpoints";
import { ElementEndpoint, GenericCollectionEndpoint, PartialResponse, type ETagEndpointBase } from "typedrest/endpoints/generic";
import { RpcEndpointBase } from "typedrest/endpoints/rpc";
import { BlobEndpoint } from "typedrest/endpoints/raw";
import { RangeNotSatisfiableError } from "typedrest/errors";
import type { HttpContentRange } from "typedrest/http";
import type { Link } from "typedrest/links";
import { operationKey } from "./keys.js";
import { adoptEndpoint } from "./registry.js";
import { discardUnusedResponse, readVersion, recordVersion, shareVersioned } from "./versions.js";

/**
 * Query options created by this package. Pass them to `useQuery()`, `createQuery()`, `injectQuery()` or `queryClient.fetchQuery()`.
 * Spread them to add or override options: `useQuery({ ...readQuery(endpoint), staleTime: 5000 })`.
 * @typeParam TData The type of data the query returns.
 */
export interface EndpointQueryOptions<TData> {
    /** Hierarchical key derived from the endpoint's URL. See {@link endpointKey}. */
    queryKey: DataTag<QueryKey, TData, Error>;
    /** Calls the endpoint, passing TanStack's `signal` through for cancellation. */
    queryFn: QueryFunction<TData, QueryKey>;
    /** Keeps track of the version (ETag or `Last-Modified`) the data was read from. See {@link versionOf}. */
    structuralSharing?: (oldData: unknown, newData: unknown) => unknown;
    /** Streaming queries default to `Infinity`, so they are not restarted when the window regains focus. */
    staleTime?: number;
}

/**
 * Infinite query options created by this package. Pass them to `useInfiniteQuery()`, `createInfiniteQuery()` or `queryClient.fetchInfiniteQuery()`.
 * @typeParam TEntity The type of individual elements.
 */
export interface EndpointInfiniteQueryOptions<TEntity> {
    queryKey: DataTag<QueryKey, InfiniteData<PartialResponse<TEntity>, number>, Error>;
    queryFn: QueryFunction<PartialResponse<TEntity>, QueryKey, number>;
    initialPageParam: number;
    getNextPageParam: (lastPage: PartialResponse<TEntity>) => number | undefined;
    /** Keeps unchanged pages, so refetches do not cause needless re-renders. */
    structuralSharing?: (oldData: unknown, newData: unknown) => unknown;
}

function isPartialResponse(value: unknown): value is PartialResponse<unknown> {
    return typeof value === "object" && value !== null && Array.isArray((value as PartialResponse<unknown>).elements);
}

function isSameRange(a: HttpContentRange | undefined, b: HttpContentRange | undefined) {
    return a?.unit === b?.unit && a?.from === b?.from && a?.to === b?.to && a?.length === b?.length;
}

/**
 * Structural sharing for {@link PartialResponse}, so refetches of unchanged data do not cause a re-render.
 * TanStack's default only covers plain objects and arrays.
 */
function sharePartialResponse(oldData: unknown, newData: unknown): unknown {
    if (!isPartialResponse(oldData) || !isPartialResponse(newData)) return newData;
    const elements = replaceEqualDeep(oldData.elements, newData.elements);
    // Data restored from a persisted cache lacks the getters of PartialResponse
    if (oldData instanceof PartialResponse && elements === oldData.elements && isSameRange(oldData.range, newData.range)) return oldData;
    return (elements === newData.elements) ? newData : new PartialResponse(elements, newData.range);
}

/**
 * Applies {@link sharePartialResponse} to each page of an infinite query.
 */
function shareInfinitePages(oldData: unknown, newData: unknown): unknown {
    const old = oldData as InfiniteData<unknown> | undefined;
    const current = newData as InfiniteData<unknown> | undefined;
    if (!Array.isArray(old?.pages) || !Array.isArray(current?.pages)) return newData;

    const pages = current.pages.map((page, i) => sharePartialResponse(old.pages[i], page));
    const pageParams = replaceEqualDeep(old.pageParams, current.pageParams);
    if (pages.length === old.pages.length && pages.every((page, i) => page === old.pages[i]) && pageParams === old.pageParams) return oldData;
    return { pages, pageParams };
}

/**
 * Creates query options that use the shared instance of `endpoint`, so ETags and capabilities stay in sync with mutations. See {@link adoptEndpoint}.
 */
function endpointQuery<TEndpoint extends Endpoint, TData>(endpoint: TEndpoint, operation: string, call: (shared: TEndpoint, signal: AbortSignal, client: QueryClient) => Promise<TData>, args?: Record<string, unknown>): EndpointQueryOptions<TData> {
    return {
        queryKey: operationKey<TData>(endpoint, operation, args),
        queryFn: ({ client, signal }) => call(adoptEndpoint(client, endpoint), signal, client)
    };
}

/**
 * Performs a read and remembers the version (ETag or `Last-Modified`) the data was read from. See {@link versionOf}.
 */
async function versionedRead<TData>(client: QueryClient, endpoint: ETagEndpointBase, read: () => Promise<TData>): Promise<TData> {
    discardUnusedResponse(client, endpoint);
    // Includes writes the app sends without this package
    const finishedWrites = endpoint["finishedWrites"];
    const data = await read();
    const overlapped = endpoint["writesInProgress"] !== 0 || endpoint["finishedWrites"] !== finishedWrites;
    recordVersion(data, readVersion(endpoint, data, overlapped), endpoint);
    return data;
}

/**
 * Reads an element, using {@link ElementEndpoint.read}.
 * Refetches send the cached ETag, so unchanged data costs a `304 Not Modified` and does not cause a re-render.
 * @param endpoint The element to read.
 */
export function readQuery<TEntity>(endpoint: ElementEndpoint<TEntity>): EndpointQueryOptions<TEntity> {
    return {
        ...endpointQuery(endpoint, "read", (shared, signal, client) => versionedRead(client, shared, () => shared.read(signal))),
        structuralSharing: shareVersioned
    };
}

/**
 * Checks whether an element exists, using {@link ElementEndpoint.exists}.
 * @param endpoint The element to check.
 */
export function existsQuery(endpoint: ElementEndpoint<unknown>): EndpointQueryOptions<boolean> {
    return endpointQuery(endpoint, "exists", (shared, signal) => shared.exists(signal));
}

/**
 * Reads all elements of a collection, using {@link GenericCollectionEndpoint.readAll}.
 * @param endpoint The collection to read.
 */
export function readAllQuery<TEntity>(endpoint: GenericCollectionEndpoint<TEntity, ElementEndpoint<TEntity>>): EndpointQueryOptions<TEntity[]> {
    return {
        ...endpointQuery(endpoint, "readAll", (shared, signal, client) => versionedRead(client, shared, () => shared.readAll(signal))),
        structuralSharing: shareVersioned
    };
}

/**
 * Reads a range of elements from a collection, using {@link GenericCollectionEndpoint.readRange}.
 * @param endpoint The collection to read.
 * @param from The index of the first element to return. Leave unspecified to return the last `to` elements ("tail").
 * @param to The index of the last element to return. Leave unspecified to return all elements starting at `from`.
 */
export function readRangeQuery<TEntity>(endpoint: GenericCollectionEndpoint<TEntity, ElementEndpoint<TEntity>>, from?: number, to?: number): EndpointQueryOptions<PartialResponse<TEntity>> {
    return {
        ...endpointQuery(endpoint, "readRange", (shared, signal) => shared.readRange(from, to, signal), { from, to }),
        structuralSharing: sharePartialResponse
    };
}

/**
 * Reads a collection page by page, using {@link GenericCollectionEndpoint.readRange}.
 * Stops when the server reports that the end of the collection has been reached.
 * @param endpoint The collection to read.
 * @param pageSize The number of elements per page.
 */
export function readRangeInfiniteQuery<TEntity>(endpoint: GenericCollectionEndpoint<TEntity, ElementEndpoint<TEntity>>, pageSize: number): EndpointInfiniteQueryOptions<TEntity> {
    if (!Number.isInteger(pageSize) || pageSize <= 0) throw new Error("pageSize must be a positive integer.");

    return {
        queryKey: operationKey<InfiniteData<PartialResponse<TEntity>, number>>(endpoint, "readRangeInfinite", { pageSize }),
        queryFn: async ({ client, signal, pageParam }) => {
            try {
                return await adoptEndpoint(client, endpoint).readRange(pageParam, pageParam + pageSize - 1, signal);
            } catch (err) {
                // An empty collection or a page past the end
                if (err instanceof RangeNotSatisfiableError) return new PartialResponse<TEntity>([]);
                throw err;
            }
        },
        initialPageParam: 0,
        getNextPageParam: nextPageStart,
        structuralSharing: shareInfinitePages
    };
}

/**
 * Returns the index of the first element after `page`, or `undefined` if the end of the collection has been reached.
 * Also works for pages restored from a persisted cache, which lose the getters of {@link PartialResponse}.
 */
function nextPageStart(page: PartialResponse<unknown>): number | undefined {
    const range = page.range;
    if (range?.to === undefined) return undefined;
    if (range.length !== undefined && range.to >= range.length - 1) return undefined;
    return range.to + 1;
}

/** Capabilities of an RPC endpoint reported by the server. See {@link probeQuery}. */
export interface RpcCapabilities {
    /** Whether the server allows invoking the endpoint; `undefined` if it did not say. */
    invokeAllowed: boolean | undefined;
}

/** Capabilities of a blob endpoint reported by the server. See {@link probeQuery}. */
export interface BlobCapabilities {
    downloadAllowed: boolean | undefined;
    uploadAllowed: boolean | undefined;
    deleteAllowed: boolean | undefined;
}

/**
 * Asks the server which operations an endpoint currently allows, using `probe()`.
 * Returns a snapshot of the capabilities rather than the endpoint itself, so components re-render when they change.
 * @param endpoint The RPC or blob endpoint to probe.
 */
export function probeQuery(endpoint: RpcEndpointBase): EndpointQueryOptions<RpcCapabilities>;
export function probeQuery(endpoint: BlobEndpoint): EndpointQueryOptions<BlobCapabilities>;
export function probeQuery(endpoint: RpcEndpointBase | BlobEndpoint): EndpointQueryOptions<RpcCapabilities | BlobCapabilities> {
    return endpointQuery<RpcEndpointBase | BlobEndpoint, RpcCapabilities | BlobCapabilities>(endpoint, "probe", async (shared, signal) => {
        await shared.probe(signal);
        return (shared instanceof BlobEndpoint)
            ? { downloadAllowed: shared.downloadAllowed, uploadAllowed: shared.uploadAllowed, deleteAllowed: shared.deleteAllowed }
            : { invokeAllowed: shared.invokeAllowed };
    });
}

/**
 * Fetches meta data such as links from the server, using {@link EntryEndpoint.readMeta}.
 * Useful to wait for the links of an API before navigating it.
 * If the data was restored from a persisted cache or server-side rendering, using the query also restores the links on `endpoint`.
 * This happens in `select`, so it does not apply to `queryClient.fetchQuery()` or if you override `select`.
 * @param endpoint The entry endpoint.
 * @returns Query options whose data is the links the server provided.
 */
export function readMetaQuery(endpoint: EntryEndpoint): EndpointQueryOptions<Link[]> & { select: (links: Link[]) => Link[]; } {
    return {
        ...endpointQuery(endpoint, "readMeta", async (shared, signal) => {
            await shared.readMeta(signal);
            // Plain objects, so they survive serialization and structural sharing
            return (shared["links"] as Link[]).map(({ rel, href, title, templated }): Link => ({ rel, href, title, templated }));
        }),
        select: links => {
            if (endpoint["links"].length === 0) endpoint["links"] = links;
            return links;
        }
    };
}

/**
 * Downloads the content of a blob, using {@link BlobEndpoint.download}.
 * @param endpoint The blob to download.
 */
export function downloadQuery(endpoint: BlobEndpoint): EndpointQueryOptions<Blob> {
    return endpointQuery(endpoint, "download", (shared, signal) => shared.download(signal));
}
