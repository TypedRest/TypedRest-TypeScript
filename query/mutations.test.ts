import { QueryClient, QueryObserver } from '@tanstack/query-core';
import { EntryEndpoint } from 'typedrest/endpoints';
import { CollectionEndpoint, ElementEndpoint } from 'typedrest/endpoints/generic';
import { ActionEndpoint, FunctionEndpoint } from 'typedrest/endpoints/rpc';
import { BlobEndpoint, UploadEndpoint } from 'typedrest/endpoints/raw';
import { HttpHeader, HttpStatusCode } from 'typedrest/http';
import { ConcurrencyError } from 'typedrest/errors';
import {
    createAllMutation, createMutation, deleteMutation, endpointFor, existsQuery, invokeMutation, mergeMutation, operationKey,
    readAllQuery, readQuery, setAllMutation, setMutation, updateMutation, uploadMutation, versionOf
} from './index';
import { createClient, isInvalidated, MockEntity, mutate, requestHeader, requestInit } from './test/helpers';

let entry: EntryEndpoint;
let contacts: CollectionEndpoint<MockEntity>;

beforeEach(() => {
    fetchMock.resetMocks();
    entry = new EntryEndpoint('http://localhost/');
    contacts = new CollectionEndpoint<MockEntity>(entry, 'contacts');
});

function mockEntity(body: string, eTag?: string, contentLocation?: string) {
    fetchMock.mockResponseOnce(body, {
        headers: {
            [HttpHeader.ContentType]: 'application/json',
            ...(eTag ? { [HttpHeader.ETag]: eTag } : {}),
            ...(contentLocation ? { [HttpHeader.ContentLocation]: contentLocation } : {})
        }
    });
}

/**
 * Fills the cache with queries around contact 5, without observers, so invalidation only marks them.
 */
function seedCache(client: ReturnType<typeof createClient>) {
    const keys = {
        contacts: operationKey(contacts, 'readAll'),
        sibling: operationKey(contacts.get('6'), 'read'),
        note: operationKey(new ElementEndpoint(contacts.get('5'), './note'), 'read'),
    };
    for (const key of Object.values(keys)) client.setQueryData(key, 'data');
    return keys;
}

test('setSendsETagOfSharedEndpoint', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce('');
    const client = createClient();

    await client.fetchQuery(readQuery(contacts.get('5')));
    // A different endpoint object for the same URL, e.g. from another render
    await mutate(client, setMutation(contacts.get('5')), new MockEntity(5, 'changed'));

    expect(requestInit(1).method).toBe('PUT');
    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
});

test('setSeedsAndInvalidates', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    mockEntity('{"id":5,"name":"changed"}', '"v2"', '/contacts/5');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));
    const keys = seedCache(client);

    const result = await mutate(client, setMutation(contact), new MockEntity(5, 'changed'));

    expect(result).toEqual(new MockEntity(5, 'changed'));
    const cached = client.getQueryData(readQuery(contact).queryKey);
    expect(cached).toEqual(new MockEntity(5, 'changed'));
    expect(versionOf(cached)?.eTag).toBe('"v2"');
    expect(isInvalidated(client, keys.contacts)).toBe(true);
    expect(isInvalidated(client, keys.note)).toBe(true);
    expect(isInvalidated(client, keys.sibling)).toBe(false);
});

test('setDoesNotUseVersionOfOverlappingRead', async () => {
    mockEntity('{"id":5,"name":"original"}', '"v1"');
    let release!: () => void;
    let readingBody = false;
    fetchMock.mockImplementationOnce(async () => {
        const response = new Response('{"id":5,"name":"mine"}', { headers: { [HttpHeader.ETag]: '"v2"' } });
        const text = response.text.bind(response);
        response.text = async () => {
            readingBody = true;
            await new Promise<void>(resolve => { release = resolve; });
            return text();
        };
        return response;
    });
    mockEntity('{"id":5,"name":"theirs"}', '"v3"');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    const write = mutate(client, setMutation(contact), new MockEntity(5, 'mine'));
    await vi.waitFor(() => expect(readingBody).toBe(true));
    await client.fetchQuery({ ...readQuery(contact), staleTime: 0 });
    release();
    const result = await write;

    expect(result).toEqual(new MockEntity(5, 'mine'));
    expect(versionOf(result)).toBeUndefined();
    expect(versionOf(client.getQueryData(readQuery(contact).queryKey))).toBeUndefined();
});

test('setRefetchesActiveReadBeforeResolving', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.ETag]: '"v2"' } });
    fetchMock.mockResponseOnce(() => ({ status: HttpStatusCode.NotModified }));
    const client = createClient();
    const contact = contacts.get('5');
    const observer = new QueryObserver(client, readQuery(contact));
    const unsubscribe = observer.subscribe(() => { });
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBeDefined());

    await mutate(client, setMutation(contact), new MockEntity(5, 'changed'));

    // The active query has already refetched, so the saved version is in the cache
    expect(requestHeader(2, HttpHeader.IfNoneMatch)).toBe('"v2"');
    const cached = client.getQueryData(readQuery(contact).queryKey);
    expect(cached).toEqual(new MockEntity(5, 'changed'));
    expect(versionOf(cached)?.eTag).toBe('"v2"');
    unsubscribe();
});

test('setConcurrencyError', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.PreconditionFailed });
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    await expect(mutate(client, setMutation(contact), new MockEntity(5, 'changed'))).rejects.toBeInstanceOf(ConcurrencyError);
});

test('readOverlappingFailedSetDoesNotRecordOldVersion', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    let respond!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { respond = resolve; }));
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.PreconditionFailed });
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    const read = client.fetchQuery({ ...readQuery(contact), staleTime: 0 });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    // The endpoint keeps the version the read started with, but the read gets newer data
    await expect(mutate(client, setMutation(contact), new MockEntity(5, 'mine'))).rejects.toBeInstanceOf(ConcurrencyError);
    respond(new Response('{"id":5,"name":"theirs"}', { headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: '"v2"' } }));

    const data = await read;
    expect(data).toEqual(new MockEntity(5, 'theirs'));
    // The kept version does not describe the data that was read
    expect(versionOf(data)).toBeUndefined();
});

test.each(['mutation', 'endpoint'])('readDuringSetDoesNotRecordOldVersion (set through %s)', async setThrough => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    let respond!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { respond = resolve; }));
    mockEntity('{"id":5,"name":"theirs"}', '"v2"');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    const mine = new MockEntity(5, 'mine');
    const write = setThrough === 'mutation' ? mutate(client, setMutation(contact), mine) : endpointFor(client, contact).set(mine);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const data = await client.fetchQuery({ ...readQuery(contact), staleTime: 0 });

    expect(data).toEqual(new MockEntity(5, 'theirs'));
    // The endpoint still holds the version from before the write, which does not describe the data that was read
    expect(versionOf(data)).toBeUndefined();

    respond(new Response('', { status: HttpStatusCode.PreconditionFailed }));
    await expect(write).rejects.toBeInstanceOf(ConcurrencyError);
});

test('setRetryAfterConcurrencyErrorKeepsPrecondition', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.PreconditionFailed });
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.PreconditionFailed });
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    await expect(mutate(client, setMutation(contact), new MockEntity(5, 'mine'))).rejects.toBeInstanceOf(ConcurrencyError);
    // The user clicks "Save" again without reloading
    await expect(mutate(client, setMutation(contact), new MockEntity(5, 'mine'))).rejects.toBeInstanceOf(ConcurrencyError);

    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v1"');
});

test('deleteRetryAfterConcurrencyErrorKeepsBasedOn', async () => {
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.PreconditionFailed });
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    const basedOn = { content: '', eTag: '"v1"' };

    await expect(mutate(client, deleteMutation(contact, { basedOn }), undefined)).rejects.toBeInstanceOf(ConcurrencyError);
    await mutate(client, deleteMutation(contact), undefined);

    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
});

test('setAfterFailedBasedOnUsesLatestVersion', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v2"');
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.PreconditionFailed });
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    // A form saves against an older version and fails
    await expect(mutate(client, setMutation(contact, { basedOn: { content: '', eTag: '"v1"' } }), new MockEntity(5, 'mine'))).rejects.toBeInstanceOf(ConcurrencyError);
    // Another save without basedOn uses the version from the most recent read
    await mutate(client, setMutation(contact), new MockEntity(5, 'other'));

    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v2"');
});

test('setDuringBasedOnSetUsesLatestVersion', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v2"');
    let respond!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { respond = resolve; }));
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    // A form saves against an older version, and another save starts before the server responds
    const outdated = mutate(client, setMutation(contact, { basedOn: { content: '', eTag: '"v1"' } }), new MockEntity(5, 'mine'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await mutate(client, setMutation(contact), new MockEntity(5, 'other'));
    respond(new Response('', { status: HttpStatusCode.PreconditionFailed }));
    await expect(outdated).rejects.toBeInstanceOf(ConcurrencyError);

    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v2"');
    expect(endpointFor(client, contact).responseCache).toBeUndefined();
});

test('setAfterFailedUpdateUsesVersionReadByUpdate', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    mockEntity('{"id":5,"name":"theirs"}', '"v2"');
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.PreconditionFailed });
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    await expect(mutate(client, updateMutation(contact, { maxRetries: 0 }), (x: MockEntity) => { x.name = 'mine'; })).rejects.toBeInstanceOf(ConcurrencyError);
    await mutate(client, setMutation(contact), new MockEntity(5, 'other'));

    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v2"');
    expect(requestHeader(3, HttpHeader.IfMatch)).toBe('"v2"');
});

test('setBasedOn', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    mockEntity('{"id":5,"name":"someone else"}', '"v2"');
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.PreconditionFailed });
    const client = createClient();
    const contact = contacts.get('5');

    // The user opens the form
    const original = await client.fetchQuery(readQuery(contact));
    const basedOn = versionOf(original);
    // A background refetch picks up someone else's change
    await client.fetchQuery({ ...readQuery(contact), staleTime: 0 });

    // Saving the form sends the version the form started from
    await expect(mutate(client, setMutation(contact, { basedOn }), { ...original, name: 'mine' })).rejects.toBeInstanceOf(ConcurrencyError);
    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v1"');
});

test('setBasedOnUndefined', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    // E.g. data restored from server-side rendering, so no version is known
    await mutate(client, setMutation(contact, { basedOn: undefined }), new MockEntity(5, 'mine'));

    expect(requestInit(1).method).toBe('PUT');
    expect(requestHeader(1, HttpHeader.IfMatch)).toBeNull();
});

test('setBasedOnOtherEndpoint', async () => {
    mockEntity('[{"id":5,"name":"test"}]', '"v1"');
    const client = createClient();

    // A version of the collection, not of the element
    const all = await client.fetchQuery(readAllQuery(contacts));
    const error = await mutate(client, setMutation(contacts.get('5'), { basedOn: versionOf(all) }), new MockEntity(5, 'mine')).catch(e => e);
    expect(error.message).toMatch(/basedOn/);
    expect(fetchMock.requests()).toHaveLength(1);
});

test('setInvalidateFalse', async () => {
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const keys = seedCache(client);

    await mutate(client, setMutation(contacts.get('5'), { invalidate: false }), new MockEntity(5, 'changed'));

    expect(isInvalidated(client, keys.contacts)).toBe(false);
});

test('setAlsoInvalidate', async () => {
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const keys = seedCache(client);

    await mutate(client, setMutation(contacts.get('5'), { invalidate: 'self', alsoInvalidate: [contacts.get('6')] }), new MockEntity(5, 'changed'));

    expect(isInvalidated(client, keys.contacts)).toBe(false);
    expect(isInvalidated(client, keys.sibling)).toBe(true);
});

test('setInvalidatesFilteredViews', async () => {
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const filtered = operationKey(new CollectionEndpoint<MockEntity>(entry, 'contacts?tag=a'), 'readAll');
    const filteredSibling = operationKey(new ElementEndpoint<MockEntity>(entry, 'contacts/6?expand=all'), 'read');
    client.setQueryData(filtered, 'data');
    client.setQueryData(filteredSibling, 'data');

    await mutate(client, setMutation(contacts.get('5')), new MockEntity(5, 'changed'));

    expect(isInvalidated(client, filtered)).toBe(true);
    expect(isInvalidated(client, filteredSibling)).toBe(false);
});

test('mergeDropsOutdatedVersion', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    mockEntity('{"id":5,"name":"changed"}');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    await mutate(client, mergeMutation(contact), { name: 'changed' });

    // The response has no version, and the old one no longer matches the resource
    const cached = client.getQueryData(readQuery(contact).queryKey);
    expect(cached).toEqual(new MockEntity(5, 'changed'));
    expect(versionOf(cached)).toBeUndefined();
    expect(isInvalidated(client, readQuery(contact).queryKey)).toBe(true);
});

test('setWithoutETagDropsOutdatedVersionOfEqualData', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    mockEntity('{"id":5,"name":"test"}');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    await mutate(client, setMutation(contact, { invalidate: false }), new MockEntity(5, 'test'));

    expect(versionOf(client.getQueryData(readQuery(contact).queryKey))).toBeUndefined();
});

test('failedSetDoesNotRestoreVersionDuringOtherWrite', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    let failFirst: (err: Error) => void = () => { };
    let finishSecond: (response: Response) => void = () => { };
    fetchMock.mockImplementationOnce(() => new Promise<Response>((_, reject) => { failFirst = reject; }));
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { finishSecond = resolve; }));
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    const first = mutate(client, setMutation(contact), new MockEntity(5, 'first'));
    const second = mutate(client, setMutation(contact), new MockEntity(5, 'second'));
    await vi.waitFor(() => expect(fetchMock.requests()).toHaveLength(3));
    failFirst(new Error('Network error'));
    await expect(first).rejects.toThrow();
    finishSecond(new Response('', { headers: { [HttpHeader.ETag]: '"v2"' } }));
    await second;

    // The version from before both writes is outdated
    await mutate(client, setMutation(contact), new MockEntity(5, 'third'));
    expect(requestHeader(3, HttpHeader.IfMatch)).not.toBe('"v1"');
});

test('mergeSeedsUnversionedData', async () => {
    mockEntity('{"id":5,"name":"test"}');
    mockEntity('{"id":5,"name":"changed"}');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    await mutate(client, mergeMutation(contact), { name: 'changed' });

    expect(client.getQueryData(readQuery(contact).queryKey)).toEqual(new MockEntity(5, 'changed'));
});

test('update', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.PreconditionFailed });
    mockEntity('{"id":5,"name":"someone else"}', '"v2"');
    fetchMock.mockResponseOnce('');
    const client = createClient();

    await mutate(client, updateMutation(contacts.get('5')), entity => { entity.name += '!'; });

    expect(requestHeader(3, HttpHeader.IfMatch)).toBe('"v2"');
    expect(requestInit(3).body).toBe('{"id":5,"name":"someone else!"}');
});

test('deleteRemovesAndInvalidates', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));
    const keys = seedCache(client);

    await mutate(client, deleteMutation(contact), undefined);

    expect(requestInit(1).method).toBe('DELETE');
    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
    expect(client.getQueryState(readQuery(contact).queryKey)).toBeUndefined();
    expect(client.getQueryState(keys.note)).toBeUndefined();
    expect(isInvalidated(client, keys.contacts)).toBe(true);
    expect(isInvalidated(client, keys.sibling)).toBe(false);
});

test('deleteUpdatesObservedQueries', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce('');
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.NotFound });
    const client = createClient();
    const contact = contacts.get('5');
    const existsKey = operationKey(contact, 'exists');
    client.setQueryData(existsKey, true);
    const observer = new QueryObserver(client, readQuery(contact));
    const unsubscribe = observer.subscribe(() => { });
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBeDefined());

    await mutate(client, deleteMutation(contact), undefined);

    expect(client.getQueryData(existsKey)).toBe(false);
    expect(observer.getCurrentResult().data).toBeUndefined();
    await vi.waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));
    unsubscribe();
});

test('deleteDoesNotWaitForRetries', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce('');
    fetchMock.mockResponse('', { status: HttpStatusCode.NotFound });
    // Retries as in the browser, where the refetch of the deleted element would delay the mutation by seconds
    const client = new QueryClient({ defaultOptions: { queries: { retry: 3, retryDelay: 60_000 }, mutations: { retry: false } } });
    const contact = contacts.get('5');
    const observer = new QueryObserver(client, readQuery(contact));
    const unsubscribe = observer.subscribe(() => { });
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBeDefined());

    await mutate(client, deleteMutation(contact), undefined);

    expect(observer.getCurrentResult().data).toBeUndefined();
    unsubscribe();
    client.clear();
});

test('deleteBasedOn', async () => {
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const basedOn = { content: '', eTag: '"v1"' };

    await mutate(client, deleteMutation(contacts.get('5'), { basedOn }), undefined);

    expect(requestHeader(0, HttpHeader.IfMatch)).toBe('"v1"');
});

test('createSeedsNewElement', async () => {
    fetchMock.mockResponseOnce('{"id":7,"name":"new"}', {
        status: HttpStatusCode.Created,
        headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.Location]: 'contacts/7', [HttpHeader.ContentLocation]: 'contacts/7', [HttpHeader.ETag]: '"v1"' }
    });
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const keys = seedCache(client);

    const created = await mutate(client, createMutation(contacts), new MockEntity(0, 'new'));

    expect(created?.uri).toEqual(new URL('http://localhost/contacts/7'));
    const cached = client.getQueryData(readQuery(created!).queryKey);
    expect(cached).toEqual(new MockEntity(7, 'new'));
    expect(versionOf(cached)?.eTag).toBe('"v1"');
    expect(isInvalidated(client, keys.contacts)).toBe(true);
    expect(isInvalidated(client, keys.sibling)).toBe(false);

    // Later changes through a new endpoint object use the ETag from the creation
    await mutate(client, setMutation(contacts.get('7')), new MockEntity(7, 'changed'));
    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
});

test('createWithLocationWithoutBody', async () => {
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.Created, headers: { [HttpHeader.Location]: 'contacts/7' } });
    const client = createClient();
    const keys = seedCache(client);

    const created = await mutate(client, createMutation(contacts), new MockEntity(0, 'new'));

    expect(created?.uri).toEqual(new URL('http://localhost/contacts/7'));
    expect(client.getQueryState(readQuery(created!).queryKey)).toBeUndefined();
    expect(isInvalidated(client, keys.contacts)).toBe(true);
});

test('createWithBodyWithoutETag', async () => {
    // The body may be only part of the element, so it must not be cached as the element
    fetchMock.mockResponseOnce('{"id":7}', {
        status: HttpStatusCode.Created,
        headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.Location]: 'contacts/7' }
    });
    const client = createClient();
    const keys = seedCache(client);

    const created = await mutate(client, createMutation(contacts), new MockEntity(0, 'new'));

    expect(created?.uri).toEqual(new URL('http://localhost/contacts/7'));
    expect(client.getQueryState(readQuery(created!).queryKey)).toBeUndefined();
    expect(isInvalidated(client, keys.contacts)).toBe(true);
});

test('createWithNonEntityBody', async () => {
    fetchMock.mockResponseOnce('Created', {
        status: HttpStatusCode.Created,
        headers: { [HttpHeader.ContentType]: 'text/plain', [HttpHeader.Location]: 'contacts/7', [HttpHeader.ETag]: '"v1"' }
    });
    const client = createClient();
    const keys = seedCache(client);

    const created = await mutate(client, createMutation(contacts), new MockEntity(0, 'new'));

    expect(created?.uri).toEqual(new URL('http://localhost/contacts/7'));
    expect(client.getQueryState(readQuery(created!).queryKey)).toBeUndefined();
    expect(isInvalidated(client, keys.contacts)).toBe(true);
});

test('createWithoutLocation', async () => {
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.Accepted });
    const client = createClient();

    expect(await mutate(client, createMutation(contacts), new MockEntity(0, 'new'))).toBeUndefined();
});

test('createAll', async () => {
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const keys = seedCache(client);

    await mutate(client, createAllMutation(contacts), [new MockEntity(5, 'a'), new MockEntity(6, 'b')]);

    expect(isInvalidated(client, keys.contacts)).toBe(true);
    expect(isInvalidated(client, keys.sibling)).toBe(true);
});

test('setAllBasedOn', async () => {
    mockEntity('[{"id":5,"name":"test"}]', '"v1"');
    fetchMock.mockResponseOnce('');
    const client = createClient();

    const all = await client.fetchQuery(readAllQuery(contacts));
    await mutate(client, setAllMutation(contacts, { basedOn: versionOf(all) }), []);

    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
});

test('invokeFunction', async () => {
    mockEntity('{"id":5,"name":"result"}');
    const client = createClient();
    const keys = seedCache(client);
    const endpoint = new FunctionEndpoint<MockEntity, MockEntity>(contacts, './merge');

    const result = await mutate(client, invokeMutation(endpoint), new MockEntity(1, 'input'));

    expect(result).toEqual(new MockEntity(5, 'result'));
    expect(requestInit(0).body).toBe('{"id":1,"name":"input"}');
    expect(isInvalidated(client, keys.contacts)).toBe(true);
    expect(isInvalidated(client, keys.sibling)).toBe(true);
});

test('invokeOnElementInvalidatesCollection', async () => {
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const keys = seedCache(client);

    await mutate(client, invokeMutation(new ActionEndpoint(contacts.get('5'), './archive')), undefined);

    expect(isInvalidated(client, keys.contacts)).toBe(true);
    expect(isInvalidated(client, keys.note)).toBe(true);
    expect(isInvalidated(client, keys.sibling)).toBe(false);
});

test('uploadBlob', async () => {
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const blob = new BlobEndpoint(contacts.get('5'), './photo');
    client.setQueryData(operationKey(blob, 'download'), 'old');

    await mutate(client, uploadMutation(blob), new Blob(['abc'], { type: 'image/png' }));

    expect(isInvalidated(client, operationKey(blob, 'download'))).toBe(true);
});

test('uploadForm', async () => {
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const keys = seedCache(client);

    await mutate(client, uploadMutation(new UploadEndpoint(contacts, './import', 'file')), new Blob(['abc']));

    expect(isInvalidated(client, keys.contacts)).toBe(true);
});

/**
 * Mocks a response that is held back until the returned callback is called.
 */
function mockHeldEntity(body: string, eTag: string) {
    let release!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; });
    fetchMock.mockImplementationOnce(async () => {
        await released;
        return new Response(body, { headers: { [HttpHeader.ETag]: eTag } });
    });
    return release;
}

test('overlappingSetsBothSendPrecondition', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponse('', { status: HttpStatusCode.PreconditionFailed });
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    // The user double-clicks "Save"
    await Promise.allSettled([
        mutate(client, setMutation(contact), new MockEntity(5, 'mine')),
        mutate(client, setMutation(contact), new MockEntity(5, 'mine'))
    ]);
    // Both failed, so the version from before them is still the latest known one
    await mutate(client, setMutation(contact), new MockEntity(5, 'mine')).catch(() => { });

    for (const index of [1, 2, 3]) expect(requestHeader(index, HttpHeader.IfMatch)).toBe('"v1"');
});

test('setAfterFailedMergeKeepsPrecondition', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.BadRequest });
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    await expect(mutate(client, mergeMutation(contact), { name: '' })).rejects.toThrow();
    await mutate(client, setMutation(contact), new MockEntity(5, 'mine'));

    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v1"');
});

test('setAfterFailedUpdateKeepsPrecondition', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.BadRequest });
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    await expect(mutate(client, updateMutation(contact), entity => { entity.name = ''; })).rejects.toThrow();
    await mutate(client, setMutation(contact), new MockEntity(5, 'mine'));

    expect(requestHeader(3, HttpHeader.IfMatch)).toBe('"v1"');
});

test.each([true, false])('createRestartsRunningFirstRead (observed: %s)', async observed => {
    const release = mockHeldEntity('[]', '"v1"');
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.Created, headers: { [HttpHeader.Location]: 'contacts/7' } });
    mockEntity('[{"id":7,"name":"new"}]', '"v2"');
    const client = createClient();
    const unsubscribe = observed ? new QueryObserver(client, readAllQuery(contacts)).subscribe(() => { }) : () => { };
    const read = client.fetchQuery(readAllQuery(contacts));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    await mutate(client, createMutation(contacts), new MockEntity(0, 'new'));
    release();

    // Callers waiting for the first read get the new data too
    expect(await read).toEqual([new MockEntity(7, 'new')]);
    expect(client.getQueryData(readAllQuery(contacts).queryKey)).toEqual([new MockEntity(7, 'new')]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    unsubscribe();
});

test('setSeedIsNotOverwrittenByOlderRead', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    const release = mockHeldEntity('{"id":5,"name":"older"}', '"v1b"');
    mockEntity('{"id":5,"name":"mine"}', '"v2"');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));
    const read = client.fetchQuery({ ...readQuery(contact), staleTime: 0 });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    await mutate(client, setMutation(contact, { invalidate: false }), new MockEntity(5, 'mine'));
    release();

    expect(await read).toEqual(new MockEntity(5, 'mine'));
    expect(client.getQueryData(readQuery(contact).queryKey)).toEqual(new MockEntity(5, 'mine'));
    expect(client.getQueryState(readQuery(contact).queryKey)?.fetchStatus).toBe('idle');
});

test('createUpdatesQueriesOfNewElement', async () => {
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.NotFound });
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.NotFound });
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.Created, headers: { [HttpHeader.Location]: 'contacts/7' } });
    mockEntity('{"id":7,"name":"new"}', '"v1"');
    const client = createClient();
    const contact = contacts.get('7');
    expect(await client.fetchQuery(existsQuery(contact))).toBe(false);
    const observer = new QueryObserver(client, readQuery(contact));
    const unsubscribe = observer.subscribe(() => { });
    await vi.waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));

    await mutate(client, createMutation(contacts), new MockEntity(7, 'new'));

    expect(client.getQueryData(existsQuery(contact).queryKey)).toBe(true);
    expect(observer.getCurrentResult().data).toEqual(new MockEntity(7, 'new'));
    unsubscribe();
});

test('createDoesNotInvalidateSeededElement', async () => {
    fetchMock.mockResponseOnce('{"id":7,"name":"new"}', { status: HttpStatusCode.Created, headers: { [HttpHeader.Location]: 'contacts/7', [HttpHeader.ETag]: '"v1"' } });
    const client = createClient();

    await mutate(client, createMutation(contacts), new MockEntity(0, 'new'));

    expect(isInvalidated(client, readQuery(contacts.get('7')).queryKey)).toBe(false);
});

test.each(['success', 'failure'])('retryAfterOverlappingWritesSendsLatestVersion, %s first', async firstToFinish => {
    let version = 1;
    const puts: ((response: Response) => void)[] = [];
    fetchMock.mockImplementation((_, init) => init?.method === 'PUT'
        ? new Promise<Response>(resolve => puts.push(resolve))
        : Promise.resolve(new Response(`{"id":5,"name":"v${version}"}`, { headers: { [HttpHeader.ETag]: `"v${version}"` } })));
    const client = createClient();
    const contact = contacts.get('5');
    const observer = new QueryObserver(client, readQuery(contact));
    const unsubscribe = observer.subscribe(() => { });
    await vi.waitFor(() => expect(observer.getCurrentResult().data?.name).toBe('v1'));

    const first = mutate(client, setMutation(contact), new MockEntity(5, 'first'));
    const second = mutate(client, setMutation(contact), new MockEntity(5, 'second'));
    const secondFails = expect(second).rejects.toBeInstanceOf(ConcurrencyError);
    await vi.waitFor(() => expect(puts).toHaveLength(2));
    const succeed = async () => { version = 2; puts[0](new Response('', { headers: { [HttpHeader.ETag]: '"v2"' } })); await first; };
    const fail = async () => { puts[1](new Response('', { status: HttpStatusCode.PreconditionFailed })); await secondFails; };
    if (firstToFinish === 'success') { await succeed(); await fail(); }
    else { await fail(); await succeed(); }
    await vi.waitFor(() => expect(versionOf(observer.getCurrentResult().data)?.eTag).toBe('"v2"'));

    const retry = mutate(client, setMutation(contact), new MockEntity(5, 'second'));
    await vi.waitFor(() => expect(puts).toHaveLength(3));
    const lastPut = fetchMock.mock.calls.map(([, init]) => init?.method).lastIndexOf('PUT');
    expect(requestHeader(lastPut, HttpHeader.IfMatch)).toBe('"v2"');
    puts[2](new Response(''));
    await retry;
    unsubscribe();
});

test('saveAfterQueryWasRemovedSendsPrecondition', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    // E.g. garbage collection, while the app still holds the endpoint
    client.removeQueries({ queryKey: readQuery(contact).queryKey });
    await mutate(client, setMutation(contact), new MockEntity(5, 'mine'));

    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
});
