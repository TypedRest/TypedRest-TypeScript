import type { Endpoint } from "typedrest/endpoints";
import type { ResponseCache } from "typedrest/http";
import { versionMayBelongTo, versionOf } from "./versions";

/**
 * Keeps track of the version an edit form saves against, across several saves.
 * Create it with {@link trackEdit} (or a framework hook such as `useEditTracker()`), and pass it as `edit` to {@link setMutation}, {@link setAllMutation} or {@link deleteMutation}.
 */
export interface EditTracker {
    /** The URL of the endpoint being edited. */
    readonly uri: string;

    /**
     * The version the next save is based on. The server rejects the save with a `ConcurrencyError` if the resource has changed since.
     * Starts as the version of the data the form opened with, and moves to the saved version after each successful save.
     * `undefined` if there is no version (e.g. the server sent no ETag), in which case saves send no precondition.
     * To continue editing from newer data after a `ConcurrencyError`, set it to that data's version: `edit.basedOn = versionOf(newData)`.
     */
    basedOn: ResponseCache | undefined;
}

/**
 * Starts tracking an edit of `endpoint`, based on the version of `data`.
 * Call it when `data` or `endpoint` may have changed, and pass the result of the previous call as `previous`.
 * This keeps the version the form opened with across refetches, and starts over when the form switches to another endpoint.
 * @param endpoint The endpoint being edited.
 * @param data The `data` of a {@link readQuery} or {@link readAllQuery} for `endpoint`, when the form opens. Unwrap framework proxies first.
 * @param previous The tracker from the previous call, if any.
 * @returns `previous` if it is for the same endpoint;
 * otherwise a new tracker, or `undefined` if `data` is `undefined` or was read from another endpoint (e.g. placeholder data from the previously shown element).
 */
export function trackEdit(endpoint: Endpoint, data: unknown, previous?: EditTracker): EditTracker | undefined {
    const uri = endpoint.uri.href;
    if (previous?.uri === uri) return previous;
    if (data === undefined) return undefined;

    const basedOn = versionOf(data);
    if (!versionMayBelongTo(basedOn, endpoint)) return undefined;
    return { uri, basedOn };
}
