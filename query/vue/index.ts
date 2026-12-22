import { computed, toRaw, watchEffect, type ComputedRef } from "vue";
import type { Endpoint } from "typedrest/endpoints";
import { trackEdit, type EditTracker } from "../edits.js";
import { versionOf as versionOfRaw } from "../versions.js";

/**
 * Returns the version of Vue query data, unwrapping Vue's reactive and readonly proxies.
 * See {@link versionOfRaw}.
 */
export function versionOf(data: unknown) {
    return versionOfRaw(toRaw(data));
}

/**
 * Keeps track of the version an edit form saves against, across several saves.
 * Pass its value as `edit` to `setMutation()`, `setAllMutation()` or `deleteMutation()`.
 * The tracker starts with the version of the first `data` for `endpoint` and keeps it across refetches, so a save does not overwrite changes made after the form opened.
 * After each successful save it moves to the ETag the server returned for the `PUT`. Without one, the next save sends no precondition, so saving repeatedly requires the server to return an ETag on `PUT`.
 * It starts over when `endpoint` changes to another URL.
 * @param endpoint Returns the endpoint being edited.
 * @param data Returns the `data` of a `readQuery()` or `readAllQuery()` for the endpoint.
 * @returns `undefined` until data for the endpoint is available.
 * @example
 * const contact = computed(() => client.contacts.get(props.id));
 * const query = useQuery(computed(() => readQuery(contact.value)));
 * const edit = useEditTracker(() => contact.value, () => query.data.value);
 * const save = useMutation(() => setMutation(contact.value, { edit: edit.value }));
 */
export function useEditTracker(endpoint: () => Endpoint, data: () => unknown): ComputedRef<EditTracker | undefined> {
    let tracker: EditTracker | undefined;
    const result = computed(() => tracker = trackEdit(endpoint(), toRaw(data()), tracker));
    // Captures the version even if nothing else reads it yet
    watchEffect(() => void result.value);
    return result;
}
