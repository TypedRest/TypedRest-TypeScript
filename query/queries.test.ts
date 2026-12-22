import { dehydrate, hydrate, QueryObserver } from '@tanstack/query-core';
import { EntryEndpoint } from 'typedrest/endpoints';
import { CollectionEndpoint } from 'typedrest/endpoints/generic';
import { FunctionEndpoint } from 'typedrest/endpoints/rpc';
import { BlobEndpoint } from 'typedrest/endpoints/raw';
import { HttpHeader, HttpStatusCode } from 'typedrest/http';
import { NotFoundError } from 'typedrest/errors';
import { JsonSerializer } from 'typedrest/serializers';
import {
    downloadQuery, endpointFor, existsQuery, probeQuery, readAllQuery, readMetaQuery, readQuery,
    readRangeInfiniteQuery, readRangeQuery, versionOf
} from './index';
import { createClient, MockEntity, requestHeader, requestInit, requestUrl } from './test/helpers';

let entry: EntryEndpoint;

beforeEach(() => {
    fetchMock.resetMocks();
    entry = new EntryEndpoint('http://localhost/');
});

function contactsOf(root: EntryEndpoint) {
    return new CollectionEndpoint<MockEntity>(root, 'contacts');
}

function mockEntity(body: string, eTag?: string) {
    fetchMock.mockResponseOnce(body, { headers: { [HttpHeader.ContentType]: 'application/json', ...(eTag ? { [HttpHeader.ETag]: eTag } : {}) } });
}

test('read', async () => {
    mockEntity('{"id":5,"name":"test"}');
    const client = createClient();

    const data = await client.fetchQuery(readQuery(contactsOf(entry).get('5')));

    expect(data).toEqual(new MockEntity(5, 'test'));
    expect(requestUrl(0)).toBe('http://localhost/contacts/5');
});

test('readError', async () => {
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.NotFound });

    await expect(createClient().fetchQuery(readQuery(contactsOf(entry).get('5')))).rejects.toBeInstanceOf(NotFoundError);
});

test('readPassesSignal', async () => {
    let aborted = false;
    fetchMock.mockImplementationOnce((_input, init) => new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => { aborted = true; reject(new DOMException('Aborted', 'AbortError')); });
    }));
    const client = createClient();
    const options = readQuery(contactsOf(entry).get('5'));

    const promise = client.fetchQuery(options).catch(() => undefined);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await client.cancelQueries({ queryKey: options.queryKey });
    await promise;

    expect(aborted).toBe(true);
});

test('readSharesEndpointAcrossInstances', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce(() => ({ status: HttpStatusCode.NotModified }));
    const client = createClient();

    // Two separate endpoint objects for the same URL, e.g. created on two renders
    const first = contactsOf(entry).get('5');
    const second = contactsOf(entry).get('5');

    await client.fetchQuery(readQuery(first));
    const cached1 = client.getQueryData(readQuery(first).queryKey);
    await client.fetchQuery({ ...readQuery(second), staleTime: 0 });
    const cached2 = client.getQueryData(readQuery(second).queryKey);

    expect(requestHeader(1, HttpHeader.IfNoneMatch)).toBe('"v1"');
    expect(endpointFor(client, second)).toBe(first);
    expect(cached2).toBe(cached1); // 304 keeps the same object, so nothing re-renders
});

test('readOverlappingWriteRecordsNoVersion', async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { respond = resolve; }));
    mockEntity('{"id":5,"name":"changed"}', '"v2"');
    const client = createClient();
    const contact = contactsOf(entry).get('5');

    const read = client.fetchQuery(readQuery(contact));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // A write finishes while the read is in flight and caches its own version
    await endpointFor(client, contact).set(new MockEntity(5, 'changed'));
    respond(new Response('{"id":5,"name":"test"}', { headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: '"v1"' } }));

    const data = await read;
    expect(data).toEqual(new MockEntity(5, 'test'));
    // The write's version does not describe the data that was read
    expect(versionOf(data)).toBeUndefined();
});

test('readOverlappingWriteRecordsVersionOfEqualFormattedData', async () => {
    let respond!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { respond = resolve; }));
    // The server formats its JSON differently from the serializer
    fetchMock.mockResponseOnce('{ "id": 5, "name": "test" }', { headers: { [HttpHeader.ETag]: '"v2"', [HttpHeader.ContentLocation]: '/contacts/5' } });
    const client = createClient();
    const contact = contactsOf(entry).get('5');

    const read = client.fetchQuery(readQuery(contact));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await endpointFor(client, contact).set(new MockEntity(5, 'test'));
    respond(new Response('{"id":5,"name":"test"}', { headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: '"v1"' } }));

    const data = await read;
    // The write's version describes equal data, even though its text differs
    expect(versionOf(data)?.eTag).toBe('"v2"');
});

test('readSeparateHttpClients', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    const client = createClient();

    const first = contactsOf(entry).get('5');
    const other = contactsOf(new EntryEndpoint('http://localhost/')).get('5');
    await client.fetchQuery(readQuery(first));
    await client.fetchQuery({ ...readQuery(other), staleTime: 0 });

    expect(requestHeader(1, HttpHeader.IfNoneMatch)).toBeNull();
    expect(endpointFor(client, other)).toBe(other);
});

test('readSeparateSerializers', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    const client = createClient();

    const first = contactsOf(entry).get('5');
    // Same HTTP client, but a different serializer
    const other = contactsOf(new EntryEndpoint('http://localhost/', new JsonSerializer(), undefined, undefined, entry.httpClient)).get('5');
    await client.fetchQuery(readQuery(first));
    await client.fetchQuery({ ...readQuery(other), staleTime: 0 });

    expect(requestHeader(1, HttpHeader.IfNoneMatch)).toBeNull();
});

test('versionOfAfterChange', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    mockEntity('{"id":5,"name":"changed"}', '"v2"');
    const client = createClient();
    const contact = contactsOf(entry).get('5');

    const data1 = await client.fetchQuery(readQuery(contact));
    const data2 = await client.fetchQuery({ ...readQuery(contact), staleTime: 0 });

    expect(data2).toEqual(new MockEntity(5, 'changed'));
    expect(versionOf(data1)?.eTag).toBe('"v1"');
    expect(versionOf(data2)?.eTag).toBe('"v2"');
});

test('versionOfAfterEqualDataWithNewETag', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    mockEntity('{"id":5,"name":"test"}', '"v2"');
    const client = createClient();
    const contact = contactsOf(entry).get('5');

    const key = readQuery(contact).queryKey;
    await client.fetchQuery(readQuery(contact));
    const cached1 = client.getQueryData(key);
    await client.fetchQuery({ ...readQuery(contact), staleTime: 0 });
    const cached2 = client.getQueryData(key);

    // Equal data keeps the old object, so nothing re-renders, but it reports the new version
    expect(cached2).toBe(cached1);
    expect(versionOf(cached2)?.eTag).toBe('"v2"');
});

test('versionOfAfterEqualDataWithoutETag', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    mockEntity('{"id":5,"name":"test"}');
    const client = createClient();
    const contact = contactsOf(entry).get('5');

    const key = readQuery(contact).queryKey;
    await client.fetchQuery(readQuery(contact));
    await client.fetchQuery({ ...readQuery(contact), staleTime: 0 });
    const cached2 = client.getQueryData(key);

    // The old version no longer describes the server's state
    expect(versionOf(cached2)).toBeUndefined();
});

test('exists', async () => {
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.NotFound });

    expect(await createClient().fetchQuery(existsQuery(contactsOf(entry).get('5')))).toBe(false);
    expect(requestInit(0).method).toBe('HEAD');
});

test('readAll', async () => {
    mockEntity('[{"id":5,"name":"test1"},{"id":6,"name":"test2"}]', '"v1"');

    const data = await createClient().fetchQuery(readAllQuery(contactsOf(entry)));

    expect(data).toEqual([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]);
    expect(versionOf(data)?.eTag).toBe('"v1"');
});

test('readRange', async () => {
    fetchMock.mockResponseOnce('[{"id":6,"name":"test2"}]', {
        status: HttpStatusCode.PartialContent,
        headers: { [HttpHeader.ContentRange]: 'elements 1-1/2' }
    });

    const data = await createClient().fetchQuery(readRangeQuery(contactsOf(entry), 1, 1));

    expect(data.elements).toEqual([new MockEntity(6, 'test2')]);
    expect(data.endReached).toBe(true);
    expect(requestHeader(0, HttpHeader.Range)).toBe('elements=1-1');
});

test('readRangeKeepsUnchangedData', async () => {
    const respond = (body: string) => fetchMock.mockResponseOnce(body, {
        status: HttpStatusCode.PartialContent,
        headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ContentRange]: 'elements 0-1/2' }
    });
    respond('[{"id":5,"name":"test1"},{"id":6,"name":"test2"}]');
    respond('[{"id":5,"name":"test1"},{"id":6,"name":"test2"}]');
    respond('[{"id":5,"name":"test1"},{"id":6,"name":"changed"}]');
    const client = createClient();
    const options = readRangeQuery(contactsOf(entry), 0, 1);

    // Components see the cached data, not the result of fetchQuery()
    const fetch = async () => {
        await client.fetchQuery({ ...options, staleTime: 0 });
        return client.getQueryData(options.queryKey)!;
    };
    const first = await fetch();
    const unchanged = await fetch();
    const changed = await fetch();

    expect(unchanged).toBe(first);
    expect(changed.elements[1]).toEqual(new MockEntity(6, 'changed'));
    expect(changed.endReached).toBe(true);
});

test('readRangeInfiniteKeepsUnchangedPages', async () => {
    const respond = () => fetchMock.mockResponseOnce('[{"id":5,"name":"test1"}]', {
        status: HttpStatusCode.PartialContent,
        headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ContentRange]: 'elements 0-0/1' }
    });
    respond();
    respond();
    const client = createClient();
    const options = readRangeInfiniteQuery(contactsOf(entry), 1);

    await client.fetchInfiniteQuery(options);
    const first = client.getQueryData(options.queryKey);
    await client.fetchInfiniteQuery({ ...options, staleTime: 0 });

    expect(client.getQueryData(options.queryKey)).toBe(first);
});

test('readRangeInfinite', async () => {
    fetchMock.mockResponseOnce('[{"id":5,"name":"test1"},{"id":6,"name":"test2"}]', {
        status: HttpStatusCode.PartialContent,
        headers: { [HttpHeader.ContentRange]: 'elements 0-1/3' }
    });
    fetchMock.mockResponseOnce('[{"id":7,"name":"test3"}]', {
        status: HttpStatusCode.PartialContent,
        headers: { [HttpHeader.ContentRange]: 'elements 2-2/3' }
    });
    const options = readRangeInfiniteQuery(contactsOf(entry), 2);

    const data = await createClient().fetchInfiniteQuery({ ...options, pages: 3 });

    expect(data.pages.flatMap(page => page.elements)).toEqual([
        new MockEntity(5, 'test1'), new MockEntity(6, 'test2'), new MockEntity(7, 'test3')
    ]);
    expect(data.pageParams).toEqual([0, 2]);
    expect(requestHeader(0, HttpHeader.Range)).toBe('elements=0-1');
    expect(requestHeader(1, HttpHeader.Range)).toBe('elements=2-3');
    expect(options.getNextPageParam(data.pages[1])).toBeUndefined();
});

test('readRangeInfiniteAfterDehydrate', () => {
    const options = readRangeInfiniteQuery(contactsOf(entry), 2);
    // Pages restored from a persisted cache are plain objects without the endReached getter
    const restore = (page: object) => JSON.parse(JSON.stringify(page));

    expect(options.getNextPageParam(restore({ elements: [], range: { unit: 'elements', from: 0, to: 1, length: 3 } }))).toBe(2);
    expect(options.getNextPageParam(restore({ elements: [], range: { unit: 'elements', from: 2, to: 2, length: 3 } }))).toBeUndefined();
});

test('readRangeInfiniteEmpty', async () => {
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.RangeNotSatisfiable });

    const data = await createClient().fetchInfiniteQuery(readRangeInfiniteQuery(contactsOf(entry), 10));

    expect(data.pages).toHaveLength(1);
    expect(data.pages[0].elements).toEqual([]);
    expect(data.pages[0].endReached).toBe(true);
});

test('probeRpc', async () => {
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.Allow]: 'POST' } });

    const data = await createClient().fetchQuery(probeQuery(new FunctionEndpoint<MockEntity, MockEntity>(entry, 'calc')));

    expect(data).toEqual({ invokeAllowed: true });
    expect(requestInit(0).method).toBe('OPTIONS');
});

test('probeBlob', async () => {
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.Allow]: 'GET, DELETE' } });

    const data = await createClient().fetchQuery(probeQuery(new BlobEndpoint(entry, 'blob')));

    expect(data).toEqual({ downloadAllowed: true, uploadAllowed: false, deleteAllowed: true });
});

test('readMeta', async () => {
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.Link]: '<a>; rel=child' } });
    const client = createClient();

    expect(await client.fetchQuery(readMetaQuery(entry))).toEqual([{ rel: 'child', href: 'a', templated: false }]);
    expect(endpointFor(client, entry).link('child')).toEqual(new URL('http://localhost/a'));
});

test('download', async () => {
    fetchMock.mockResponseOnce('abc', { headers: { [HttpHeader.ContentType]: 'text/plain' } });

    const data = await createClient().fetchQuery(downloadQuery(new BlobEndpoint(entry, 'blob')));

    expect(await data.text()).toBe('abc');
});

test('readMetaRestoresLinksAfterHydrate', async () => {
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.Link]: '<a>; rel=child' } });
    const server = createClient();
    await server.fetchQuery(readMetaQuery(entry));
    const browser = createClient();
    hydrate(browser, JSON.parse(JSON.stringify(dehydrate(server))));

    const browserEntry = new EntryEndpoint('http://localhost/');
    const observer = new QueryObserver(browser, { ...readMetaQuery(browserEntry), staleTime: Infinity });

    expect(observer.getCurrentResult().isSuccess).toBe(true);
    expect(browserEntry.link('child')).toEqual(new URL('http://localhost/a'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('clearDiscardsCachedResponses', async () => {
    mockEntity('[{"id":5,"name":"first user"}]', '"v1"');
    mockEntity('[{"id":6,"name":"second user"}]', '"v1"');
    const client = createClient();
    // The app keeps using the same endpoint object
    const contacts = contactsOf(entry);
    await client.fetchQuery(readAllQuery(contacts));

    client.clear();
    const data = await client.fetchQuery(readAllQuery(contacts));

    expect(requestHeader(1, HttpHeader.IfNoneMatch)).toBeNull();
    expect(data).toEqual([new MockEntity(6, 'second user')]);
});

test('removingOneQueryKeepsSharedEndpoint', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contactsOf(entry).get('5');
    await client.fetchQuery(readQuery(contact));
    await client.fetchQuery(existsQuery(contact));

    client.removeQueries({ queryKey: existsQuery(contact).queryKey });

    expect(endpointFor(client, contactsOf(entry).get('5'))).toBe(contact);
    expect(contact.responseCache?.eTag).toBe('"v1"');
});
