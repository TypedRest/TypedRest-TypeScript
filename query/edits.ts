import type { Endpoint } from "typedrest/endpoints";
import type { ResponseCache } from "typedrest/http";
import { replaceEqualDeep } from "@tanstack/query-core";
import { dataMayBelongTo, versionOf } from "./versions.js";

/** The data that trackers without a version started from, until they get one or the first save. */
const unversioned = new WeakMap<EditTracker, unknown>();

/**
 * Keeps track of the version an edit form saves against, across several saves.
 * Create it with {@link trackEdit} (or a framework hook such as `useEditTracker()`), and pass it as `edit` to {@link setMutation}, {@link setAllMutation} or {@link deleteMutation}.
 */
export interface EditTracker {
    /** The URL of the endpoint being edited. */
    readonly uri: string;

    /**
     * The version the next save is based on. The server rejects the save with a `ConcurrencyError` if the resource has changed since.
     * Starts as the version of the data the form opened with, and moves to the ETag the server returned for the `PUT` after each successful save.
     * Becomes `undefined` if the server returned none, so saving repeatedly from one form requires the server to return an ETag on `PUT`.
     * `undefined` if there is no version (e.g. the server sent neither an ETag nor a `Last-Modified` header), in which case saves send no precondition.
     * If there was no version when the form opened, and a refetch before the first save delivers one, the tracker uses it if the data is still the same.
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
    const usable = data !== undefined && dataMayBelongTo(data, endpoint);
    if (previous?.uri === uri) {
        if (usable) adoptVersion(previous, data);
        return previous;
    }
    if (!usable) return undefined;

    const tracker: EditTracker = { uri, basedOn: versionOf(data) };
    if (!tracker.basedOn) unversioned.set(tracker, data);
    return tracker;
}

/**
 * Gives a tracker that started without a version the version of `data`, if that still equals the data the form opened with.
 */
function adoptVersion(tracker: EditTracker, data: unknown) {
    const opened = unversioned.get(tracker);
    const version = versionOf(data);
    if (opened === undefined || !version || tracker.basedOn) return;

    if (replaceEqualDeep(opened, data) === opened) advanceTracker(tracker, version);
}

/**
 * Returns the version to base a save on.
 */
export function versionToSave(tracker: EditTracker): ResponseCache | undefined {
    // The data may have received a version without changing, so without another call to trackEdit()
    adoptVersion(tracker, unversioned.get(tracker));
    return tracker.basedOn;
}

/**
 * Moves a tracker to a new version, e.g. the one that was just saved, or clears it if that is unknown.
 */
export function advanceTracker(tracker: EditTracker, version: ResponseCache | undefined) {
    tracker.basedOn = version;
    unversioned.delete(tracker);
}
