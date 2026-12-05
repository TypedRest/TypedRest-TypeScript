import type { ETagEndpointBase } from "typedrest/endpoints/generic";

interface WriteState {
    inProgress: number;
    started: number;
}

// So a failed write does not overwrite the cache of another write
const writeStates = new WeakMap<ETagEndpointBase, WriteState>();

/**
 * Determines whether this package is currently sending a write to `endpoint`.
 */
export function isWriting(endpoint: ETagEndpointBase) {
    return (writeStates.get(endpoint)?.inProgress ?? 0) > 0;
}

/**
 * Returns how many writes this package has started on `endpoint` so far.
 */
export function writesStarted(endpoint: ETagEndpointBase) {
    return writeStates.get(endpoint)?.started ?? 0;
}

/**
 * Sends a write to `endpoint`.
 * @param onError Called if the write fails and no other write on the endpoint overlapped it.
 */
export async function trackedWrite<T>(endpoint: ETagEndpointBase, write: () => Promise<T>, onError?: () => void): Promise<T> {
    let state = writeStates.get(endpoint);
    if (!state) {
        state = { inProgress: 0, started: 0 };
        writeStates.set(endpoint, state);
    }
    state.inProgress++;
    const started = ++state.started;

    try {
        return await write();
    } catch (err) {
        if (state.inProgress === 1 && state.started === started) onError?.();
        throw err;
    } finally {
        state.inProgress--;
    }
}
