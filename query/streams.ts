// NOTE: TanStack still marks streamedQuery as experimental, so its options may change in a minor release.
import { experimental_streamedQuery as streamedQuery, type QueryClient, type QueryFunction, type QueryKey } from "@tanstack/query-core";
import type { Endpoint } from "typedrest/endpoints";
import type { ElementEndpoint } from "typedrest/endpoints/generic";
import type { GenericStreamingCollectionEndpoint, PollingEndpoint, SseStreamingEndpoint, StreamingEndpoint } from "typedrest/endpoints/reactive";
import { operationKey, type StreamingOperation } from "./keys.js";
import type { EndpointQueryOptions } from "./queries.js";
import { adoptEndpoint } from "./registry.js";
import { discardUnusedResponse } from "./versions.js";

// Settings of TypedRest's streaming endpoints that change what `stream()` delivers, but that the registry does not compare.
type StreamSettings = Partial<
    Pick<PollingEndpoint<unknown>, "endCondition">
    & Pick<StreamingEndpoint<unknown>, "separator">
    & Pick<SseStreamingEndpoint<unknown>, "eventType">>;
const streamSettings: readonly (keyof StreamSettings)[] = ["endCondition", "separator", "eventType"];

/**
 * Returns the instance to stream from: the shared instance of `endpoint` if it streams the same way, so state such as ETags stays in sync with other queries and mutations.
 * Otherwise `endpoint` itself, so its own settings (e.g. the end condition of a {@link PollingEndpoint}) apply.
 */
function streamingInstance<TEndpoint extends Endpoint>(client: QueryClient, endpoint: TEndpoint): TEndpoint {
    const shared = adoptEndpoint(client, endpoint);
    if (shared === endpoint) return shared;
    return streamSettings.every(name => (shared as StreamSettings)[name] === (endpoint as StreamSettings)[name]) ? shared : endpoint;
}

/**
 * Marks a stream as invalidated if it is cut off because nothing uses it anymore.
 * The elements received so far stay in the cache, so without this `staleTime: Infinity` would keep the next observer from reconnecting.
 */
function resumable<TData>(queryFn: QueryFunction<TData, QueryKey>): QueryFunction<TData, QueryKey> {
    return context => {
        const query = context.client.getQueryCache().find({ queryKey: context.queryKey, exact: true });
        context.signal.addEventListener("abort", () => {
            if (query?.getObserversCount() === 0) query.invalidate();
        }, { once: true });
        return queryFn(context);
    };
}

/**
 * Defines how a stream query handles refetches, e.g. after `refetch()`.
 * - `reset` (default): clears the data and starts over.
 * - `append`: keeps the data and appends what the new stream delivers.
 * - `replace`: keeps the old data until the new stream has ended, then replaces it.
 */
export type RefetchMode = "reset" | "append" | "replace";

/**
 * Options for {@link streamQuery} that fold the stream into a custom data shape.
 */
export interface StreamReducerOptions<TEntity, TData> {
    /**
     * Names this way of folding the stream. Becomes part of the query key, so queries with different reducers on the same endpoint get separate data.
     * Use the same name only for the same `reducer` and `initialValue`.
     */
    name: string;
    /** Combines the data so far with the next element of the stream. */
    reducer: (data: TData, entity: TEntity) => TData;
    /** The data before the first element arrives. */
    initialValue: TData;
    /** How to handle refetches. */
    refetchMode?: RefetchMode;
}

/**
 * Streams elements from a persistent HTTP connection or Server-Sent Events, using `stream()`.
 * By default, `data` is an array of all elements received so far.
 * The connection is closed when the query is canceled or no longer used.
 * Defaults to `staleTime: Infinity`, so the stream is not restarted when the window regains focus.
 * If the stream was cut off because it was no longer used, it starts over when it is used again.
 * @param endpoint The streaming endpoint.
 * @param options How to handle refetches.
 */
export function streamQuery<TEntity>(endpoint: StreamingEndpoint<TEntity> | SseStreamingEndpoint<TEntity>, options?: { refetchMode?: RefetchMode; }): EndpointQueryOptions<TEntity[]>;
/**
 * Streams elements from a persistent HTTP connection or Server-Sent Events, using `stream()`, folding them into a custom data shape.
 * @param endpoint The streaming endpoint.
 * @param options How to combine elements into `data`, a name that distinguishes it from other reducers, and how to handle refetches.
 * @example
 * useQuery(streamQuery(client.events, { name: "count", reducer: (n, _) => n + 1, initialValue: 0 }))
 */
export function streamQuery<TEntity, TData>(endpoint: StreamingEndpoint<TEntity> | SseStreamingEndpoint<TEntity>, options: StreamReducerOptions<TEntity, TData>): EndpointQueryOptions<TData>;
export function streamQuery<TEntity, TData>(endpoint: StreamingEndpoint<TEntity> | SseStreamingEndpoint<TEntity>, options?: Partial<StreamReducerOptions<TEntity, TData>>): EndpointQueryOptions<TData> {
    // Queries with different event types, separators, reducers or refetch modes behave differently, so they must not share data
    const args: Record<string, unknown> = {};
    const { eventType, separator } = endpoint as StreamSettings;
    if (eventType !== undefined) args.eventType = eventType;
    if (separator !== undefined && separator !== "\n") args.separator = separator;
    if (options?.reducer) args.reducer = options.name;
    if (options?.refetchMode && options.refetchMode !== "reset") args.refetchMode = options.refetchMode;
    return {
        queryKey: operationKey<TData>(endpoint, "stream" satisfies StreamingOperation, args),
        queryFn: resumable(streamedQuery<TEntity, TData>({
            streamFn: ({ client, signal }) => streamingInstance(client, endpoint).stream(signal),
            refetchMode: options?.refetchMode,
            reducer: options?.reducer ?? ((items, entity) => [...items as TEntity[], entity] as TData),
            initialValue: options?.reducer ? options.initialValue as TData : [] as TData
        })),
        staleTime: Infinity
    };
}

/**
 * Streams the elements of an append-only collection, polling for new ones, using {@link GenericStreamingCollectionEndpoint.stream}.
 * `data` is an array of all elements received so far.
 * Polling stops when the query is canceled or no longer used.
 * @param endpoint The streaming collection.
 * @param startIndex The index of the first element to return. Use a negative value to start with the last `-startIndex` elements ("tail").
 */
export function streamCollectionQuery<TEntity>(endpoint: GenericStreamingCollectionEndpoint<TEntity, ElementEndpoint<TEntity>>, startIndex: number = 0): EndpointQueryOptions<TEntity[]> {
    return {
        queryKey: operationKey<TEntity[]>(endpoint, "streamCollection" satisfies StreamingOperation, { startIndex }),
        queryFn: resumable(streamedQuery<TEntity, TEntity[]>({ streamFn: ({ client, signal }) => streamingInstance(client, endpoint).stream(startIndex, signal) })),
        staleTime: Infinity
    };
}

/**
 * Polls an element for state changes, using {@link PollingEndpoint.stream}.
 * `data` is the most recent state. Respects the server's `Retry-After` header and the endpoint's end condition.
 * Polling stops when the query is canceled or no longer used.
 * @param endpoint The polling endpoint.
 */
export function pollQuery<TEntity>(endpoint: PollingEndpoint<TEntity>): EndpointQueryOptions<TEntity> {
    // Marks a stream that ended without any state
    const noState = {} as TEntity;
    const poll = streamedQuery<TEntity, TEntity>({
        streamFn: ({ client, signal }) => {
            const shared = streamingInstance(client, endpoint);
            discardUnusedResponse(client, shared);
            return shared.stream(signal);
        },
        reducer: (_, entity) => entity,
        initialValue: noState
    });
    return {
        queryKey: operationKey<TEntity>(endpoint, "poll" satisfies StreamingOperation),
        queryFn: resumable(async context => {
            const state = await poll(context);
            if (state === noState) throw new Error(`Polling ${endpoint.uri.href} ended without receiving a state.`);
            return state;
        }),
        staleTime: Infinity
    };
}
