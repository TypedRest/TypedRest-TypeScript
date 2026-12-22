import { createContext, createElement, useContext, useState, type ReactNode } from "react";
import type { Endpoint } from "typedrest/endpoints";
import { trackEdit, type EditTracker } from "../edits.js";

/**
 * Keeps track of the version an edit form saves against, across several saves.
 * Pass the result as `edit` to `setMutation()`, `setAllMutation()` or `deleteMutation()`.
 * The tracker starts with the version of the first `data` for `endpoint` and keeps it across refetches, so a save does not overwrite changes made after the form opened.
 * After each successful save it moves to the ETag the server returned for the `PUT`. Without one, the next save sends no precondition, so saving repeatedly requires the server to return an ETag on `PUT`.
 * It starts over when `endpoint` changes to another URL.
 * @param endpoint The endpoint being edited.
 * @param data The `data` of a `readQuery()` or `readAllQuery()` for `endpoint`.
 * @returns `undefined` until `data` for `endpoint` is available.
 * @example
 * const contact = useClient().contacts.get(id);
 * const query = useQuery(readQuery(contact));
 * const edit = useEditTracker(contact, query.data);
 * const save = useMutation(setMutation(contact, { edit }));
 */
export function useEditTracker(endpoint: Endpoint, data: unknown): EditTracker | undefined {
    const [tracker, setTracker] = useState(() => trackEdit(endpoint, data));
    const next = trackEdit(endpoint, data, tracker);
    // Adjusting state while rendering, as React recommends for state derived from props
    if (next !== tracker) setTracker(next);
    return next;
}

/**
 * Props for the provider returned by {@link createClientContext}.
 */
export interface ClientProviderProps<TClient> {
    /** Your TypedRest client, usually an instance of a class derived from `EntryEndpoint`. */
    client: TClient;
    children?: ReactNode;
}

/**
 * Creates a React context for a TypedRest client, typed without casts.
 * Create it once at module level and render the provider near the root, inside TanStack's `QueryClientProvider`.
 * Create the client once too, not on every render, so endpoints keep sharing ETags and capabilities.
 * @typeParam TClient The type of your TypedRest client.
 * @example
 * export const { ClientProvider, useClient } = createClientContext<MyClient>();
 * const client = new MyClient(new URL("https://api.example.com/"));
 *
 * <ClientProvider client={client}>
 *   <App />
 * </ClientProvider>
 *
 * const client = useClient();
 */
export function createClientContext<TClient>() {
    const Context = createContext<TClient | undefined>(undefined);

    /** Makes a TypedRest client available to {@link useClient}. */
    function ClientProvider({ client, children }: ClientProviderProps<TClient>) {
        return createElement(Context.Provider, { value: client }, children);
    }

    /**
     * Returns the TypedRest client from the nearest {@link ClientProvider}.
     * @throws {@link Error} if there is no provider above the calling component.
     */
    function useClient(): TClient {
        const client = useContext(Context);
        if (client === undefined) throw new Error("useClient() must be called inside a <ClientProvider>.");
        return client;
    }

    return { ClientProvider, useClient };
}
