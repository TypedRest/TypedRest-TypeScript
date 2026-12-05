import { replaceEqualDeep } from "@tanstack/query-core";
import type { Endpoint } from "typedrest/endpoints";
import type { ETagEndpointBase } from "typedrest/endpoints/generic";
import type { ResponseCache } from "typedrest/http";

const versions = new WeakMap<object, ResponseCache>();
const versionUris = new WeakMap<ResponseCache, string>();

function isObject(value: unknown): value is object {
    return typeof value === "object" && value !== null;
}

/**
 * Returns the version of the resource that `data` was read from.
 * Capture this when the user starts editing and pass it as `basedOn` to {@link setMutation}, {@link setAllMutation} or {@link deleteMutation} for the same endpoint.
 * The server then rejects the change with a `ConcurrencyError` if someone else changed the resource since, even if the query has refetched in the meantime.
 * @param data The `data` of a query created by {@link readQuery} or {@link readAllQuery}.
 * @returns `undefined` if the data did not come from such a query, the server sent no ETag, or the data is not an object.
 */
export function versionOf(data: unknown): ResponseCache | undefined {
    return isObject(data) ? versions.get(data) : undefined;
}

/**
 * Remembers the version of the resource that `data` was read from, and the endpoint it belongs to.
 */
export function recordVersion(data: unknown, version: ResponseCache | undefined, endpoint: Endpoint) {
    if (!isObject(data)) return;
    // A response without an ETag cannot serve as a precondition, so it is not a version
    if (!version?.eTag) {
        versions.delete(data);
        return;
    }
    versions.set(data, version);
    versionUris.set(version, endpoint.uri.href);
}

/**
 * Returns the version `endpoint` cached for the content it just read as `data`.
 * Returns `undefined` if a write that overlapped the read left a version that does not match `data`.
 * @param endpoint The endpoint that performed the read.
 * @param data The result of the read.
 * @param previous The endpoint's `responseCache` before the read.
 * @param written Whether this package started a write on the endpoint during the read. A failed write may restore `previous` although the read received newer data.
 */
export function readVersion(endpoint: ETagEndpointBase, data: unknown, previous: ResponseCache | undefined, written: boolean): ResponseCache | undefined {
    const cache = endpoint.responseCache;
    if (!cache) return undefined;
    // Unchanged after a 304 Not Modified
    if (cache === previous && !written) return cache;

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
    }
    return result;
}
