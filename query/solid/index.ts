import { createMemo } from "solid-js";
import { $RAW } from "solid-js/store";
import type { Endpoint } from "typedrest/endpoints";
import { trackEdit, type EditTracker } from "../edits.js";
import { versionOf as versionOfRaw } from "../versions.js";

/**
 * Returns the object behind Solid's store proxy, or `data` itself if it is not one.
 */
function unwrap(data: unknown) {
    const raw = typeof data === "object" && data !== null ? (data as { [$RAW]?: unknown; })[$RAW] : undefined;
    return raw ?? data;
}

/**
 * Returns the version of Solid query data, unwrapping Solid's store proxy.
 * Use the default `reconcile: false` so query data retains its identity.
 * See {@link versionOfRaw}.
 */
export function versionOf(data: unknown) {
    return versionOfRaw(unwrap(data));
}

/**
 * Keeps track of the version an edit form saves against, across several saves.
 * Pass its value as `edit` to `setMutation()`, `setAllMutation()` or `deleteMutation()`.
 * The tracker starts with the version of the first `data` for `endpoint` and keeps it across refetches, so a save does not overwrite changes made after the form opened.
 * After each successful save it moves to the ETag the server returned for the `PUT`. Without one, the next save sends no precondition, so saving repeatedly requires the server to return an ETag on `PUT`.
 * It starts over when `endpoint` changes to another URL.
 * @param endpoint Returns the endpoint being edited.
 * @param data Returns the `data` of a `readQuery()` or `readAllQuery()` for the endpoint.
 * @returns An accessor that returns `undefined` until data for the endpoint is available.
 * @example
 * const contact = () => client.contacts.get(props.id);
 * const query = useQuery(() => readQuery(contact()));
 * const edit = createEditTracker(contact, () => query.data);
 * const save = useMutation(() => setMutation(contact(), { edit: edit() }));
 */
export function createEditTracker(endpoint: () => Endpoint, data: () => unknown): () => EditTracker | undefined {
    let tracker: EditTracker | undefined;
    return createMemo(() => tracker = trackEdit(endpoint(), unwrap(data()), tracker));
}
