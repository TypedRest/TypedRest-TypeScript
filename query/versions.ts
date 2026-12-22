import { replaceEqualDeep, type QueryClient } from "@tanstack/query-core";
import type { Endpoint } from "typedrest/endpoints";
import type { ETagEndpointBase } from "typedrest/endpoints/generic";
import type { ResponseCache } from "typedrest/http";
import { operationKey } from "./keys.js";

const versions = new WeakMap<object, ResponseCache>();
const versionUris = new WeakMap<ResponseCache, string>();
// Also kept for data without a version, so it is not mistaken for data of another endpoint
const dataUris = new WeakMap<object, string>();

function isObject(value: unknown): value is object {
    return typeof value === "object" && value !== null;
}

/**
 * Returns the version of the resource that `data` was read from.
 * Capture this when the user starts editing and pass it as `basedOn` to {@link setMutation}, {@link setAllMutation} or {@link deleteMutation} for the same endpoint.
 * The server then rejects the change with a `ConcurrencyError` if someone else changed the resource since, even if the query has refetched in the meantime.
 * @param data The `data` of a query created by {@link readQuery} or {@link readAllQuery}.
 * @returns `undefined` if the data did not come from such a query, the server sent neither an ETag nor a `Last-Modified` header, or the data is not an object.
 */
export function versionOf(data: unknown): ResponseCache | undefined {
    return isObject(data) ? versions.get(data) : undefined;
}

/**
 * Remembers the version of the resource that `data` was read from, and the endpoint it belongs to.
 */
export function recordVersion(data: unknown, version: ResponseCache | undefined, endpoint: Endpoint) {
    if (!isObject(data)) return;
    dataUris.set(data, endpoint.uri.href);
    // A response without an ETag or Last-Modified header cannot serve as a precondition, so it is not a version
    if (!version?.eTag && !version?.lastModified) {
        versions.delete(data);
        return;
    }
    versions.set(data, version);
    versionUris.set(version, endpoint.uri.href);
}

/** The operations that share the response cached by their endpoint. */
const cachingOperations = ["read", "readAll", "poll"] as const;

/**
 * Discards the response cached by `endpoint` before a read if no query holds data from it, so the read does not reuse it.
 * The app may hold on to the endpoint, e.g. as a property of its client, and use it again after `queryClient.clear()` for another user.
 * Keeps the response if another query for the endpoint has data, since saves still need its version as their precondition.
 */
export function discardUnusedResponse(client: QueryClient, endpoint: ETagEndpointBase) {
    if (cachingOperations.every(operation => client.getQueryData(operationKey(endpoint, operation)) === undefined)) endpoint.responseCache = undefined;
}

/**
 * Returns the version `endpoint` cached for the content it just read as `data`.
 * Returns `undefined` if the cached version does not match `data`, because a write overlapped the read:
 * TypedRest does not cache reads during a write, so the endpoint may still hold the version from before the write, or already the one from after it.
 * @param endpoint The endpoint that performed the read.
 * @param data The result of the read.
 * @param overlapped Whether a write may have overlapped the read. If not, the cached version is trusted even without content to compare `data` with.
 */
export function readVersion(endpoint: ETagEndpointBase, data: unknown, overlapped = true): ResponseCache | undefined {
    const cache = endpoint.responseCache;
    // Without content if the server sent Cache-Control: no-store, or if left by a write whose response did not hold the entity
    if (cache?.content === undefined) return overlapped ? undefined : cache;

    // NOTE: Compare the serialized form, since custom serializers may create objects that cannot be compared structurally (e.g. dates).
    const { serializer } = endpoint;
    try {
        const serialized = serializer.serialize(data);
        // Fast path for servers that send the same form the serializer produces (e.g. compact JSON)
        if (cache.content === serialized) return cache;
        return serializer.serialize(serializer.deserialize(cache.content)) === serialized ? cache : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Remembers that `version` belongs to `endpoint`, for a version that did not come with data (e.g. the response to a write).
 */
export function recordVersionOwner(version: ResponseCache, endpoint: Endpoint) {
    versionUris.set(version, endpoint.uri.href);
}

/**
 * Determines whether `version` may belong to `endpoint`.
 * @returns `false` only if `version` was recorded for a different endpoint. Versions from other sources, e.g. a `responseCache` read directly from an endpoint, are not checked.
 */
export function versionMayBelongTo(version: ResponseCache | undefined, endpoint: Endpoint) {
    const uri = version && versionUris.get(version);
    return uri === undefined || uri === endpoint.uri.href;
}

/**
 * Determines whether `data` may have been read from `endpoint`.
 * @returns `false` only if `data` was recorded for a different endpoint. Data from other sources is not checked.
 */
export function dataMayBelongTo(data: unknown, endpoint: Endpoint) {
    const uri = isObject(data) ? dataUris.get(data) : undefined;
    return uri === undefined || uri === endpoint.uri.href;
}

/**
 * Throws if `version` was recorded for a different endpoint than `endpoint`.
 * Versions from other sources, e.g. a `responseCache` read directly from an endpoint, are not checked.
 */
export function checkVersionBelongsTo(version: ResponseCache | undefined, endpoint: Endpoint) {
    if (!versionMayBelongTo(version, endpoint))
        throw new Error(`basedOn is a version of ${versionUris.get(version!)}, but the change is for ${endpoint.uri.href}.`);
}

/**
 * TanStack's structural sharing, extended to carry the version over to the object TanStack keeps.
 * Data read without a version has none, even if it equals older, versioned data.
 */
export function shareVersioned(oldData: unknown, newData: unknown): unknown {
    const result = replaceEqualDeep(oldData, newData);
    if (result !== newData && isObject(result)) {
        const version = versionOf(newData);
        if (version) versions.set(result, version);
        else versions.delete(result);
        const uri = isObject(newData) ? dataUris.get(newData) : undefined;
        if (uri) dataUris.set(result, uri);
    }
    return result;
}
