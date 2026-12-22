import type { QueryClient } from "@tanstack/query-core";
import type { ETagEndpointBase } from "typedrest/endpoints/generic";
import type { ResponseCache } from "typedrest/http";
import { invalidateEndpoint } from "./keys.js";

interface WriteState {
    inProgress: number;
    /** The latest known version. Kept separately, since a write in progress may have put the older version it is based on into the endpoint's `responseCache`. */
    latest?: ResponseCache;
    /** Whether one of the overlapping writes has succeeded, so the version from before them is outdated. */
    changed: boolean;
}

const writeStates = new WeakMap<ETagEndpointBase, WriteState>();

/**
 * Determines whether this package is currently sending a write to `endpoint`.
 */
export function isWriting(endpoint: ETagEndpointBase) {
    return (writeStates.get(endpoint)?.inProgress ?? 0) > 0;
}

/**
 * Sends a write to `endpoint`.
 * If it and all writes overlapping it fail, the endpoint keeps the latest known version, so later writes still send a precondition.
 * If it fails after an overlapping write succeeded, the queries for `endpoint` are invalidated: TypedRest does not cache the version of overlapping writes
 * or of reads during them, so an active query has to read it again before a retry can send it.
 * @param precondition The version the write is based on. Leave unspecified to use the latest known version.
 */
export async function trackedWrite<T>(client: QueryClient, endpoint: ETagEndpointBase, write: () => Promise<T>, precondition?: { basedOn: ResponseCache | undefined; }): Promise<T> {
    let state = writeStates.get(endpoint);
    if (!state) {
        state = { inProgress: 0, changed: false };
        writeStates.set(endpoint, state);
    }
    if (state.inProgress === 0) {
        state.latest = endpoint.responseCache;
        state.changed = false;
    }
    state.inProgress++;

    const basedOn = precondition ? precondition.basedOn : state.latest;
    if (!state.changed) state.latest ??= basedOn;
    endpoint.responseCache = basedOn;

    try {
        const result = await write();
        state.latest = undefined;
        state.changed = true;
        return result;
    } catch (err) {
        // TypedRest leaves the cache alone if a write fails. Go back to the latest version, unless the write has read a newer one (e.g. an update).
        if (!endpoint.responseCache || endpoint.responseCache === basedOn) endpoint.responseCache = state.latest;
        if (state.changed) void invalidateEndpoint(client, endpoint, "self");
        throw err;
    } finally {
        state.inProgress--;
    }
}
