# TypedRest for TanStack Query

Use [TypedRest](https://typedrest.net/) endpoints with [TanStack Query](https://tanstack.com/query) in React, Solid, Vue, Svelte and Angular.

This package turns TypedRest endpoints into TanStack query and mutation options:

- **Typed:** entity types flow from your endpoints into `data` and the mutation variables.
- **Cancelable:** canceling a query stops its TypedRest request or stream.
- **Hierarchical keys:** invalidating a collection also invalidates its elements and their children.
- **ETags:** refetches of unchanged data get `304 Not Modified` and cause no re-render, and edit forms save against the version they started from.

The helpers return plain option objects, so the same code works with every TanStack adapter.

## Install

```bash
npm install typedrest typedrest-tanstack-query @tanstack/react-query
```

Replace `@tanstack/react-query` with the adapter for your framework:

- `@tanstack/solid-query`
- `@tanstack/vue-query`
- `@tanstack/svelte-query` v6 or later, with Svelte 5
- `@tanstack/angular-query` 5.108 or later, with Angular 20.1 or later (`@tanstack/angular-query-experimental` is deprecated)

## Define your client

```ts
import { EntryEndpoint } from "typedrest";
import { CollectionEndpoint } from "typedrest/endpoints/generic";
import { ActionEndpoint } from "typedrest/endpoints/rpc";
import { StreamingEndpoint } from "typedrest/endpoints/reactive";

export interface Contact { id: string; name: string; }

export class MyClient extends EntryEndpoint {
    constructor() { super(new URL("https://api.example.com/")); }

    readonly contacts = new CollectionEndpoint<Contact>(this, "contacts");
    readonly reindex = new ActionEndpoint(this, "reindex");
    readonly events = new StreamingEndpoint<Contact>(this, "events");
}
```

## React

Create a typed context for the client once, and render the provider inside TanStack's `QueryClientProvider`:

```tsx
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createClientContext } from "typedrest-tanstack-query/react";

export const { ClientProvider, useClient } = createClientContext<MyClient>();

// Create both once, outside of components, so they survive re-renders
const queryClient = new QueryClient();
const client = new MyClient();

export function App() {
    return (
        <QueryClientProvider client={queryClient}>
            <ClientProvider client={client}>
                <ContactList />
            </ClientProvider>
        </QueryClientProvider>
    );
}
```

Pass the helpers to TanStack's hooks:

```tsx
import { useMutation, useQuery } from "@tanstack/react-query";
import { createMutation, invokeMutation, readAllQuery } from "typedrest-tanstack-query";

function ContactList() {
    const client = useClient();
    const contacts = useQuery(readAllQuery(client.contacts)); // data: Contact[] | undefined
    const create = useMutation(createMutation(client.contacts)); // mutate(entity: Contact)
    const reindex = useMutation(invokeMutation(client.reindex)); // mutate()

    if (contacts.isPending) return <p>Loading…</p>;
    if (contacts.isError) return <p>{contacts.error.message}</p>;
    return (
        <>
            <ul>{contacts.data.map(c => <li key={c.id}>{c.name}</li>)}</ul>
            <button onClick={() => create.mutate({ id: "", name: "New contact" })}>Add</button>
            <button onClick={() => reindex.mutate()}>Reindex</button>
        </>
    );
}
```

After `create` succeeds, the collection is refetched. If the server returned the new element along with an ETag, it is put into the cache for that element's `readQuery`.

### Edit forms

Capture the version of the entity when the form opens, and save against it:

```tsx
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ConcurrencyError } from "typedrest/errors";
import { readQuery, setMutation, versionOf } from "typedrest-tanstack-query";

function ContactForm({ id, initial }: { id: string; initial: Contact; }) {
    const contact = useClient().contacts.get(id);
    const queryClient = useQueryClient();
    const [draft, setDraft] = useState(initial);
    const [basedOn, setBasedOn] = useState(() => versionOf(initial));
    const save = useMutation({
        ...setMutation(contact, { basedOn }),
        // Continue editing from the version that was just saved
        onSuccess: () => setBasedOn(versionOf(queryClient.getQueryData(readQuery(contact).queryKey)))
    });

    return (
        <form onSubmit={e => { e.preventDefault(); save.mutate(draft); }}>
            <input value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} />
            {save.error instanceof ConcurrencyError && <p>Someone else changed this contact. Reload to see their changes.</p>}
            <button disabled={save.isPending}>Save</button>
        </form>
    );
}
```

Render it with `<ContactForm key={id} id={id} initial={query.data} />` once `useQuery(readQuery(contact))` has data. Background refetches then update `query.data` without resetting the draft or its version. `setMutation` finishes only after the affected queries have refetched, so `onSuccess` sees the saved version in the cache.

`versionOf(data)` returns the version a query's data was read from. It is `undefined` for data that is not an object, for responses without an ETag, and for data restored from a persisted cache or server-side rendering. The save then sends no precondition. Without the `basedOn` option, `setMutation` sends the ETag of the most recent read, which may silently overwrite changes made after the form opened.

Pass a version only to mutations on the endpoint it was read from. For example, `versionOf()` of a `readAllQuery` describes the whole collection, so passing it to `setMutation` for one element throws an error instead of sending a precondition that can never match.

## Other frameworks

Solid, Svelte and Angular take a function, so they can track signals such as `props.id` used inside it. Vue takes the options directly, or a `computed()` of them if they depend on reactive state:

```ts
useQuery(() => readQuery(client.contacts.get(props.id)));          // Solid
createQuery(() => readQuery(client.contacts.get(id)));             // Svelte
injectQuery(() => readQuery(client.contacts.get(this.id())));      // Angular
useQuery(readQuery(client.contacts.get("5")));                     // Vue, fixed id
useQuery(computed(() => readQuery(client.contacts.get(id.value)))); // Vue, reactive id
```

Mutations work the same way. Solid components run once, so they need no context: create the client at module level, or pass it as a prop.

Vue and Solid wrap query data in proxies. Import `versionOf` from the framework subpath to unwrap it before capturing the version:

```ts
import { versionOf } from "typedrest-tanstack-query/vue";   // versionOf(query.data.value)
// or from "typedrest-tanstack-query/solid"                 // versionOf(query.data)
```

In Solid, keep the default `reconcile: false` for versioned queries. Custom reconciliation can copy or mutate data and lose its association with the version.

## Queries

| Helper                                         | Calls                                            | `data`                                   |
| ---------------------------------------------- | ------------------------------------------------ | ---------------------------------------- |
| `readQuery(element)`                           | `read()`                                         | `TEntity`                                |
| `existsQuery(element)`                         | `exists()`                                       | `boolean`                                |
| `readAllQuery(collection)`                     | `readAll()`                                      | `TEntity[]`                              |
| `readRangeQuery(collection, from?, to?)`       | `readRange()`                                    | `PartialResponse<TEntity>`               |
| `readRangeInfiniteQuery(collection, pageSize)` | `readRange()` per page, for `useInfiniteQuery()` | `InfiniteData<PartialResponse<TEntity>>` |
| `probeQuery(rpcOrBlob)`                        | `probe()`                                        | the endpoint's `*Allowed` flags          |
| `readMetaQuery(entry)`                         | `readMeta()`                                     | `null`                                   |
| `downloadQuery(blob)`                          | `download()`                                     | `Blob`                                   |

Add or override options by spreading: `useQuery({ ...readQuery(contact), staleTime: 60_000 })`.

## Mutations

| Helper                                                       | `mutate(...)`               | `data`                                     | Invalidates by default                                        |
| ------------------------------------------------------------ | --------------------------- | ------------------------------------------ | ------------------------------------------------------------- |
| `setMutation(element, { basedOn? })`                         | `TEntity`                   | `TEntity \| undefined`                     | `lineage`                                                     |
| `mergeMutation(element)`                                     | `Partial<TEntity>`          | `TEntity \| undefined`                     | `lineage`                                                     |
| `updateMutation(element, { maxRetries? })`                   | `(entity: TEntity) => void` | `TEntity \| undefined`                     | `lineage`                                                     |
| `deleteMutation(element, { basedOn? })`                      | nothing                     | `void`                                     | `ancestors`, after updating the element's queries (see below) |
| `createMutation(collection)`                                 | `TEntity`                   | the new element's endpoint, or `undefined` | `ancestors`                                                   |
| `createAllMutation(collection)`                              | `TEntity[]`                 | `void`                                     | `subtree`                                                     |
| `setAllMutation(collection, { basedOn? })`                   | `TEntity[]`                 | `void`                                     | `subtree`                                                     |
| `invokeMutation(action \| consumer \| function \| producer)` | input or nothing            | result or `void`                           | `parent`                                                      |
| `uploadMutation(blob \| upload)`                             | `Blob`                      | `void`                                     | `lineage` / `parent`                                          |

Invalidation scopes, relative to the endpoint the mutation was made on:

| Scope       | Covers                                      | For `contacts/5`                                 |
| ----------- | ------------------------------------------- | ------------------------------------------------ |
| `self`      | the endpoint itself                         | `contacts/5`                                     |
| `subtree`   | the endpoint and everything below it        | `contacts/5`, `contacts/5/note`                  |
| `ancestors` | the endpoint and everything above it        | `contacts/5`, `contacts`, the API root           |
| `lineage`   | `subtree` and `ancestors`, but not siblings | all of the above, but not `contacts/6`           |
| `parent`    | the `lineage` of the endpoint's parent      | `contacts` and everything below it, the API root |

Filtered views (URLs with a query string) count as the resource they filter, so changing `contacts/5` also refetches `contacts?tag=a`.

Pass `{ invalidate: "self" }` (or `false`) to a helper to change the scope, and `{ alsoInvalidate: [otherEndpoint] }` to add endpoints. Invalidation runs inside `mutationFn`, so you can add your own callbacks by spreading: `useMutation({ ...setMutation(contact), onSuccess: () => navigate("/") })`. TypedRest errors pass through unchanged, so you can check for `ConcurrencyError`, `NotFoundError`, `BadRequestError` and so on.

## Streaming

| Helper                                                    | Calls      | `data`                                                                 |
| --------------------------------------------------------- | ---------- | ---------------------------------------------------------------------- |
| `streamQuery(streaming \| sse)`                           | `stream()` | `TEntity[]` (or your own shape with `{ name, reducer, initialValue }`) |
| `streamCollectionQuery(streamingCollection, startIndex?)` | `stream()` | `TEntity[]`                                                            |
| `pollQuery(polling)`                                      | `stream()` | the latest `TEntity`                                                   |

```ts
const events = useQuery(streamQuery(client.events)); // Keeps the connection open while mounted
```

The `name` of a reducer becomes part of the query key, so `streamQuery(client.events)` and `streamQuery(client.events, { name: "count", reducer: (n, _) => n + 1, initialValue: 0 })` keep separate data. Use the same name only for the same reducer.

These are built on TanStack's `streamedQuery`, which TanStack still marks as experimental. Streams close when the query is canceled or its last observer unsubscribes. They default to `staleTime: Infinity`, so they are not restarted when the window regains focus, and they are never invalidated automatically.

## Endpoint instances

TypedRest keeps ETags and capabilities (such as `setAllowed`) on endpoint objects. This package shares one endpoint instance per URL, endpoint class and client configuration within a `QueryClient`, so you can create child endpoints freely, for example `client.contacts.get(id)` on every render. Create the client (your `EntryEndpoint`) only once, e.g. with `createClientContext()` or at module level: a new client usually brings a new HTTP client, so its endpoints do not share ETags or capabilities with earlier ones. Use `endpointFor(queryClient, endpoint)` to read state such as `setAllowed` from that shared instance. Shared instances are dropped once TanStack has removed every query for their URL. If endpoints for the same URL and class differ in other settings (such as a `PollingEndpoint`'s end condition), the first instance a query used wins.

## Query keys

`endpointKey(endpoint)` returns the origin followed by the URL's path segments, e.g. `["https://api.example.com", "contacts", "5"]`. Query keys append the operation: `[..., { typedrest: "read" }]`. Use `invalidateEndpoint(queryClient, endpoint, scope?)` to invalidate by endpoint yourself.

Keys depend only on URLs, so they stay the same across renders and between server and browser. They do not identify the HTTP client or its credentials: two clients for the same API share cached data within a `QueryClient`. Call `queryClient.clear()` when the user signs out or the credentials change, or use a separate `QueryClient` per set of credentials.
