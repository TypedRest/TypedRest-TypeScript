import type { MutationFunctionContext, MutationKey, QueryClient } from "@tanstack/query-core";
import type { Endpoint } from "typedrest/endpoints";
import type { ElementEndpoint, ETagEndpointBase, GenericCollectionEndpoint } from "typedrest/endpoints/generic";
import { ActionEndpoint, ProducerEndpoint, type ConsumerEndpoint, type FunctionEndpoint } from "typedrest/endpoints/rpc";
import { BlobEndpoint, type UploadEndpoint } from "typedrest/endpoints/raw";
import type { ResponseCache } from "typedrest/http";
import { dropDeletedEndpoint, invalidateExcept, keyFor, operationKey, type InvalidateScope } from "./keys";
import { adoptEndpoint, endpointFor } from "./registry";
import type { EditTracker } from "./edits";
import { checkVersionBelongsTo, readVersion, recordVersion, recordVersionOwner, versionOf } from "./versions";
import { isWriting, trackedWrite } from "./writes";

/**
 * Mutation options created by this package. Pass them to `useMutation()`, `createMutation()` or `injectMutation()`.
 * Spread them to add callbacks: `useMutation({ ...setMutation(endpoint), onSuccess: () => navigate("/") })`.
 * Invalidation happens inside `mutationFn`, so your own `onSuccess` does not replace it.
 * Errors from TypedRest, such as `ConcurrencyError`, are passed through unchanged as the mutation's `error`.
 * @typeParam TData The type of data the mutation returns.
 * @typeParam TVariables The type of the variables passed to `mutate()`.
 */
export interface EndpointMutationOptions<TData, TVariables> {
    /** The endpoint's key followed by the operation, e.g. for `useMutationState()`. */
    mutationKey: MutationKey;
    /** Calls the endpoint, then updates and invalidates affected queries. */
    mutationFn: (variables: TVariables, context: MutationFunctionContext) => Promise<TData>;
}

/**
 * Controls which queries a mutation invalidates after it succeeds.
 */
export interface InvalidateOptions {
    /** Which queries to invalidate relative to the endpoint, or `false` for none. Each mutation helper documents its default. */
    invalidate?: InvalidateScope | false;
    /** Additional endpoints whose subtrees to invalidate, e.g. a list that shows the changed element elsewhere in the API. */
    alsoInvalidate?: readonly Endpoint[];
}

/**
 * Options for mutations that support optimistic concurrency.
 */
export interface ConcurrencyOptions {
    /**
     * The version the change is based on, usually captured with {@link versionOf} when the user started editing.
     * The server rejects the change with a `ConcurrencyError` if the resource has changed since, even if the query has refetched in the meantime.
     * Must be a version of the same endpoint the mutation is for; a version {@link versionOf} recorded for another endpoint (e.g. the collection instead of the element) throws an error.
     * If set to `undefined` (e.g. because {@link versionOf} found no version), no precondition is sent.
     * Leave out entirely to use the version from the most recent request.
     */
    basedOn?: ResponseCache;

    /**
     * Tracks the version for an edit form that may save more than once. Use instead of `basedOn`.
     * The mutation sends `edit.basedOn` as its precondition, read when the mutation runs.
     * After a successful save, `edit.basedOn` moves to the saved version, so the next save from the same form is based on it.
     * That is the ETag the server returned for the save; without one, the version of the `read` (or `readAll`) query if it has refetched since.
     * If neither is available, the next save sends no precondition.
     * If `undefined` (e.g. because the data has not loaded yet), the mutation behaves as if neither option was given.
     */
    edit?: EditTracker;
}

/**
 * Sends a write that the server rejects if the resource has changed since `options.edit.basedOn` or `options.basedOn`, or else since the endpoint's cached version.
 * If the write fails, a retry still sends a precondition, so it does not overwrite someone else's change.
 * @returns The result of `write`, and the version the endpoint cached for the written content, if any.
 */
async function conditionalWrite<T>(endpoint: ETagEndpointBase, options: ConcurrencyOptions | undefined, write: () => Promise<T>): Promise<{ result: T; saved: ResponseCache | undefined; }> {
    const latest = endpoint.responseCache;
    const edit = options?.edit;
    if (edit) {
        if (options && "basedOn" in options) throw new Error("Pass either basedOn or edit, not both.");
        if (edit.uri !== endpoint.uri.href) throw new Error(`edit is tracking ${edit.uri}, but the change is for ${endpoint.uri.href}.`);
    }
    if (edit || (options && "basedOn" in options)) {
        const basedOn = edit ? edit.basedOn : options!.basedOn;
        checkVersionBelongsTo(basedOn, endpoint);
        endpoint.responseCache = basedOn;
    }
    const precondition = endpoint.responseCache;

    let saved: ResponseCache | undefined;
    const result = await trackedWrite(endpoint, async () => {
        const result = await write();
        // Before reads or other writes replace it
        saved = endpoint.responseCache;
        return result;
    }, () => {
        // Unless a newer version has been cached since
        if (endpoint.responseCache === undefined) endpoint.responseCache = latest ?? precondition;
    });
    return { result, saved };
}

/**
 * Moves `options.edit` to the version that was just saved, after queries have been updated and invalidated.
 * @param saved The version the endpoint cached for the save, if any.
 * @param readOperation The operation whose query holds the endpoint's content.
 * @param savedAt When the save finished, so data read before it is not taken as the saved version.
 */
function advanceEdit(client: QueryClient, endpoint: Endpoint, options: ConcurrencyOptions | undefined, saved: ResponseCache | undefined, readOperation: string, savedAt: number) {
    const edit = options?.edit;
    if (!edit) return;

    if (saved?.eTag) {
        recordVersionOwner(saved, endpoint);
        edit.basedOn = saved;
        return;
    }

    const state = client.getQueryState(operationKey(endpoint, readOperation));
    edit.basedOn = (state && !state.isInvalidated && state.dataUpdatedAt >= savedAt)
        ? versionOf(state.data)
        : undefined;
}

/**
 * Invalidates queries after a mutation.
 * @param except An endpoint whose subtree to leave out, because its queries have already been updated.
 */
async function invalidate(client: QueryClient, endpoint: Endpoint, defaultScope: InvalidateScope, options?: InvalidateOptions, except?: Endpoint) {
    const scope = options?.invalidate ?? defaultScope;
    const tasks: Promise<void>[] = [];
    if (scope !== false) tasks.push(invalidateExcept(client, endpoint, scope, except));
    for (const other of options?.alsoInvalidate ?? []) tasks.push(invalidateExcept(client, other, "subtree", except));
    await Promise.all(tasks);
}

/**
 * Creates mutation options that use the shared instance of `endpoint`, so ETags and capabilities stay in sync with queries. See {@link endpointFor}.
 */
function endpointMutation<TEndpoint extends Endpoint, TData, TVariables>(endpoint: TEndpoint, operation: string, mutate: (shared: TEndpoint, variables: TVariables, client: QueryClient) => Promise<TData>): EndpointMutationOptions<TData, TVariables> {
    return {
        mutationKey: keyFor(endpoint, operation),
        mutationFn: (variables, { client }) => mutate(endpointFor(client, endpoint), variables, client)
    };
}

/**
 * Puts an entity into the element's `read` query and records its version.
 * The cache may keep an older, equal object instead of `entity`, so that one gets the version too.
 */
function storeRead<TEntity>(client: QueryClient, endpoint: ElementEndpoint<TEntity>, entity: TEntity, version: ResponseCache | undefined) {
    const key = operationKey<TEntity>(endpoint, "read");
    recordVersion(entity, version, endpoint);
    client.setQueryData(key, entity);
    recordVersion(client.getQueryData(key), version, endpoint);
}

/**
 * Puts an entity the server returned into the element's `read` query, if there is one.
 * Without an ETag, the data has no version, since the previous one is outdated.
 */
function seed<TEntity>(client: QueryClient, endpoint: ElementEndpoint<TEntity>, entity: TEntity | undefined, version: ResponseCache | undefined) {
    if (entity === undefined) return;
    const key = operationKey<TEntity>(endpoint, "read");
    if (!client.getQueryState(key)) return;

    storeRead(client, endpoint, entity, version);
}

/**
 * Creates mutation options that write an element, put the result into its `read` query and invalidate `lineage` by default.
 * @param versioned Whether the result is the version the endpoint cached during the write. If not, it is stored without a version.
 */
function elementMutation<TEntity, TVariables>(endpoint: ElementEndpoint<TEntity>, operation: string, options: InvalidateOptions | undefined, versioned: boolean, write: (shared: ElementEndpoint<TEntity>, variables: TVariables) => Promise<TEntity | undefined>): EndpointMutationOptions<TEntity | undefined, TVariables> {
    return endpointMutation(endpoint, operation, async (shared, variables: TVariables, client) => {
        const result = await write(shared, variables);
        seed(client, shared, result, versioned ? readVersion(shared, result, undefined, true) : undefined);
        await invalidate(client, shared, "lineage", options);
        return result;
    });
}

/**
 * Replaces an element, using {@link ElementEndpoint.set}.
 * Sends the ETag of the version the change is based on, so the server can reject lost updates with a `ConcurrencyError`.
 * Invalidates `lineage` by default.
 * @param endpoint The element to replace.
 * @param options Optimistic concurrency and invalidation options.
 */
export function setMutation<TEntity>(endpoint: ElementEndpoint<TEntity>, options?: ConcurrencyOptions & InvalidateOptions): EndpointMutationOptions<TEntity | undefined, TEntity> {
    return endpointMutation(endpoint, "set", async (shared, entity: TEntity, client) => {
        const { result, saved } = await conditionalWrite(shared, options, () => shared.set(entity));
        const savedAt = Date.now();
        seed(client, shared, result, readVersion(shared, result, undefined, true));
        await invalidate(client, shared, "lineage", options);
        advanceEdit(client, shared, options, saved, "read", savedAt);
        return result;
    });
}

/**
 * Changes some fields of an element, using {@link ElementEndpoint.merge}.
 * Does not detect lost updates; use {@link setMutation} or {@link updateMutation} for that.
 * Invalidates `lineage` by default.
 * @param endpoint The element to modify.
 * @param options Invalidation options.
 */
export function mergeMutation<TEntity>(endpoint: ElementEndpoint<TEntity>, options?: InvalidateOptions): EndpointMutationOptions<TEntity | undefined, Partial<TEntity>> {
    return elementMutation(endpoint, "merge", options, false, (shared, entity: Partial<TEntity>) => trackedWrite(shared, () => shared.merge(entity)));
}

/**
 * Reads the current state of an element, applies a change and stores the result, retrying on conflicts, using {@link ElementEndpoint.update}.
 * Invalidates `lineage` by default.
 * @param endpoint The element to update.
 * @param options The maximum number of retries and invalidation options.
 * @returns Mutation options whose variables are the function that applies the change.
 */
export function updateMutation<TEntity>(endpoint: ElementEndpoint<TEntity>, options?: { maxRetries?: number; } & InvalidateOptions): EndpointMutationOptions<TEntity | undefined, (entity: TEntity) => void> {
    return elementMutation(endpoint, "update", options, true, (shared, updateAction: (entity: TEntity) => void) => trackedWrite(shared, () => shared.update(updateAction, options?.maxRetries)));
}

/**
 * Deletes an element, using {@link ElementEndpoint.delete}.
 * Sends the ETag of the version the deletion is based on, so the server can reject it with a `ConcurrencyError` if someone else changed the element.
 * Updates the queries of the element and everything below it, so components stop showing the deleted data, then invalidates `ancestors` by default.
 * @param endpoint The element to delete.
 * @param options Optimistic concurrency and invalidation options.
 */
export function deleteMutation(endpoint: ElementEndpoint<unknown>, options?: ConcurrencyOptions & InvalidateOptions): EndpointMutationOptions<void, void> {
    return endpointMutation(endpoint, "delete", async (shared, _: void, client) => {
        await conditionalWrite(shared, options, () => shared.delete());
        await Promise.all([
            dropDeletedEndpoint(client, shared),
            invalidate(client, shared, "ancestors", options, shared)
        ]);
    });
}

/**
 * Returns the new element from a create response, if the response is known to hold all of it.
 * Responses without an ETag may hold only a summary (e.g. the ID).
 */
function createdEntity<TEntity>(created: ElementEndpoint<TEntity>): TEntity | undefined {
    const cache = created.responseCache;
    if (!cache?.eTag || !cache.content) return undefined;
    try {
        return created.response;
    } catch {
        return undefined;
    }
}

/**
 * Adds an element to a collection, using {@link GenericCollectionEndpoint.create}.
 * If the server returns the new element along with an ETag, it is put into the cache for the element's {@link readQuery}, including the ETag.
 * Invalidates `ancestors` of the collection by default (the collection, its filtered views and everything above it, but not its other elements).
 * @param endpoint The collection to add to.
 * @param options Invalidation options.
 * @returns Mutation options whose data is the endpoint for the new element, or `undefined` if the server did not say where it is.
 */
export function createMutation<TEntity, TElementEndpoint extends ElementEndpoint<TEntity>>(endpoint: GenericCollectionEndpoint<TEntity, TElementEndpoint>, options?: InvalidateOptions): EndpointMutationOptions<TElementEndpoint | undefined, TEntity> {
    return endpointMutation(endpoint, "create", async (shared, entity: TEntity, client) => {
        let created = await shared.create(entity);

        const response = created && createdEntity(created);
        if (created && response !== undefined) {
            // Share the new endpoint, so its cached ETag is used for later changes
            const adopted = adoptEndpoint(client, created);
            // A running write will update the cache itself
            if (adopted !== created && !isWriting(adopted)) adopted.responseCache = created.responseCache;
            created = adopted;

            if (!isWriting(created)) storeRead(client, created, response, created.responseCache);
        }

        await invalidate(client, shared, "ancestors", options);
        return created;
    });
}

/**
 * Adds or updates multiple elements in a collection, using {@link GenericCollectionEndpoint.createAll}.
 * Invalidates the collection's `subtree` by default.
 * @param endpoint The collection to add to.
 * @param options Invalidation options.
 */
export function createAllMutation<TEntity>(endpoint: GenericCollectionEndpoint<TEntity, ElementEndpoint<TEntity>>, options?: InvalidateOptions): EndpointMutationOptions<void, TEntity[]> {
    return endpointMutation(endpoint, "createAll", async (shared, entities: TEntity[], client) => {
        await shared.createAll(entities);
        await invalidate(client, shared, "subtree", options);
    });
}

/**
 * Replaces the entire content of a collection, using {@link GenericCollectionEndpoint.setAll}.
 * Invalidates the collection's `subtree` by default.
 * @param endpoint The collection to replace.
 * @param options Optimistic concurrency and invalidation options.
 */
export function setAllMutation<TEntity>(endpoint: GenericCollectionEndpoint<TEntity, ElementEndpoint<TEntity>>, options?: ConcurrencyOptions & InvalidateOptions): EndpointMutationOptions<void, TEntity[]> {
    return endpointMutation(endpoint, "setAll", async (shared, entities: TEntity[], client) => {
        const { saved } = await conditionalWrite(shared, options, () => shared.setAll(entities));
        const savedAt = Date.now();
        await invalidate(client, shared, "subtree", options);
        advanceEdit(client, shared, options, saved, "readAll", savedAt);
    });
}

/**
 * Invokes an RPC endpoint.
 * The server may have changed anything around the endpoint, so this invalidates the `lineage` of its `parent` by default
 * (e.g. for `contacts/5/archive`: `contacts/5` and everything below it, plus `contacts` and everything above it).
 * @param endpoint The RPC endpoint to invoke.
 * @param options Invalidation options.
 */
export function invokeMutation<TEntity, TResult>(endpoint: FunctionEndpoint<TEntity, TResult>, options?: InvalidateOptions): EndpointMutationOptions<TResult, TEntity>;
export function invokeMutation<TEntity>(endpoint: ConsumerEndpoint<TEntity>, options?: InvalidateOptions): EndpointMutationOptions<void, TEntity>;
export function invokeMutation<TResult>(endpoint: ProducerEndpoint<TResult>, options?: InvalidateOptions): EndpointMutationOptions<TResult, void>;
export function invokeMutation(endpoint: ActionEndpoint, options?: InvalidateOptions): EndpointMutationOptions<void, void>;
export function invokeMutation(endpoint: ActionEndpoint | ConsumerEndpoint<unknown> | FunctionEndpoint<unknown, unknown> | ProducerEndpoint<unknown>, options?: InvalidateOptions): EndpointMutationOptions<any, any> {
    return endpointMutation(endpoint, "invoke", async (shared, variables: unknown, client) => {
        const result = (shared instanceof ActionEndpoint || shared instanceof ProducerEndpoint)
            ? await shared.invoke()
            : await (shared as ConsumerEndpoint<unknown> | FunctionEndpoint<unknown, unknown>).invoke(variables);
        await invalidate(client, shared, "parent", options);
        return result;
    });
}

/**
 * Uploads data to a blob or upload endpoint, using `uploadFrom()`.
 * Invalidates `lineage` for blob endpoints and the `lineage` of the `parent` for upload endpoints by default.
 * @param endpoint The endpoint to upload to.
 * @param options Invalidation options.
 */
export function uploadMutation(endpoint: BlobEndpoint | UploadEndpoint, options?: InvalidateOptions): EndpointMutationOptions<void, Blob> {
    return endpointMutation(endpoint, "upload", async (shared, blob: Blob, client) => {
        await shared.uploadFrom(blob);
        await invalidate(client, shared, shared instanceof BlobEndpoint ? "lineage" : "parent", options);
    });
}
