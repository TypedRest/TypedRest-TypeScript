import { QueryObserver } from '@tanstack/query-core';
import { EntryEndpoint } from 'typedrest/endpoints';
import { PollingEndpoint, SseStreamingEndpoint, StreamingCollectionEndpoint, StreamingEndpoint } from 'typedrest/endpoints/reactive';
import { HttpHeader, HttpStatusCode } from 'typedrest/http';
import { ActionEndpoint } from 'typedrest/endpoints/rpc';
import { ConcurrencyError, NotFoundError } from 'typedrest/errors';
import {
    createMutation, deleteMutation, endpointFor, invalidateEndpoint, invokeMutation, pollQuery, readQuery, setMutation, streamCollectionQuery,
    streamQuery, type EndpointQueryOptions
} from './index';
import { createClient, MockEntity, mutate, requestHeader } from './test/helpers';

let entry: EntryEndpoint;

beforeEach(() => {
    fetchMock.resetMocks();
    entry = new EntryEndpoint('http://localhost/');
});

/**
 * Mocks a response whose body is streamed in chunks.
 * @param close Whether to close the connection after the last chunk.
 * @param headers The headers of the response.
 * @returns A callback reporting whether the client aborted the request.
 */
function mockStream(chunks: string[], close: boolean = true, headers?: HeadersInit) {
    let aborted = false;
    fetchMock.mockImplementationOnce(async (_input, init) => {
        let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                streamController = controller;
                const encoder = new TextEncoder();
                for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
                if (close) controller.close();
            }
        });
        // Emulate how aborting a real request fails the response body
        init?.signal?.addEventListener('abort', () => {
            aborted = true;
            try { streamController?.error(new DOMException('Aborted', 'AbortError')); } catch { }
        }, { once: true });
        return new Response(body, { headers });
    });
    return () => aborted;
}

/**
 * Subscribes to a query like a mounted component would.
 */
function observe<TData>(client: ReturnType<typeof createClient>, options: EndpointQueryOptions<TData>) {
    const observer = new QueryObserver(client, options);
    const unsubscribe = observer.subscribe(() => { });
    return { result: () => observer.getCurrentResult(), unsubscribe };
}

test('stream', async () => {
    mockStream(['{"id":5,"name":"test1"}\n', '{"id":6,"name":"test2"}\n']);
    const client = createClient();
    const endpoint = new StreamingEndpoint<MockEntity>(entry, 'events');

    const { result, unsubscribe } = observe(client, streamQuery(endpoint));

    await vi.waitFor(() => expect(result().fetchStatus).toBe('idle'));
    expect(endpointFor(client, new StreamingEndpoint<MockEntity>(entry, 'events'))).toBe(endpoint);
    expect(result().data).toEqual([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]);
    expect(result().status).toBe('success');
    unsubscribe();
});

test('streamStopsWhenUnused', async () => {
    const aborted = mockStream(['{"id":5,"name":"test1"}\n'], false);
    const client = createClient();

    const { result, unsubscribe } = observe(client, streamQuery(new StreamingEndpoint<MockEntity>(entry, 'events')));
    await vi.waitFor(() => expect(result().data).toEqual([new MockEntity(5, 'test1')]));
    expect(result().fetchStatus).toBe('fetching');

    unsubscribe();

    await vi.waitFor(() => expect(aborted()).toBe(true));
});

test('streamStopsWhenCanceled', async () => {
    const aborted = mockStream(['{"id":5,"name":"test1"}\n'], false);
    const client = createClient();
    const options = streamQuery(new StreamingEndpoint<MockEntity>(entry, 'events'));

    const { result, unsubscribe } = observe(client, options);
    await vi.waitFor(() => expect(result().data).toHaveLength(1));

    await client.cancelQueries({ queryKey: options.queryKey });

    await vi.waitFor(() => expect(aborted()).toBe(true));
    unsubscribe();
});

test('streamReducer', async () => {
    mockStream(['{"id":5,"name":"test1"}\n', '{"id":6,"name":"test2"}\n']);
    const client = createClient();

    const { result, unsubscribe } = observe(client, streamQuery(new StreamingEndpoint<MockEntity>(entry, 'events'), {
        name: 'count',
        reducer: (count: number, _: MockEntity) => count + 1,
        initialValue: 0
    }));

    await vi.waitFor(() => expect(result().fetchStatus).toBe('idle'));
    expect(result().data).toBe(2);
    unsubscribe();
});

test('streamReducerHasOwnKey', () => {
    const endpoint = new StreamingEndpoint<MockEntity>(entry, 'events');

    const plain = streamQuery(endpoint).queryKey;
    const counted = streamQuery(endpoint, { name: 'count', reducer: (count: number, _: MockEntity) => count + 1, initialValue: 0 }).queryKey;

    expect(counted).not.toEqual(plain);
});

test('streamSse', async () => {
    mockStream(['data: {"id":5,"name":"test1"}\n\n', 'data: {"id":6,"name":"test2"}\n\n'], true, { [HttpHeader.ContentType]: 'text/event-stream' });
    const client = createClient();
    const endpoint = new SseStreamingEndpoint<MockEntity>(entry, 'events');

    const { result, unsubscribe } = observe(client, streamQuery(endpoint));

    await vi.waitFor(() => expect(result().data).toEqual([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]));
    unsubscribe();
});

test('streamCollection', async () => {
    fetchMock.mockResponseOnce('[{"id":5,"name":"test1"}]', { status: HttpStatusCode.PartialContent, headers: { [HttpHeader.ContentRange]: 'elements 0-0/*' } });
    fetchMock.mockResponseOnce('[{"id":6,"name":"test2"}]', { status: HttpStatusCode.PartialContent, headers: { [HttpHeader.ContentRange]: 'elements 1-1/2' } });
    const client = createClient();
    const endpoint = new StreamingCollectionEndpoint<MockEntity>(entry, 'log');
    endpoint.pollingInterval = 0;

    const { result, unsubscribe } = observe(client, streamCollectionQuery(endpoint));

    await vi.waitFor(() => expect(result().fetchStatus).toBe('idle'));
    expect(endpointFor(client, new StreamingCollectionEndpoint<MockEntity>(entry, 'log'))).toBe(endpoint);
    expect(result().data).toEqual([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]);
    unsubscribe();
});

test('streamCollectionStopsWhenUnused', async () => {
    fetchMock.mockResponse('', { status: HttpStatusCode.RangeNotSatisfiable });
    const client = createClient();
    const endpoint = new StreamingCollectionEndpoint<MockEntity>(entry, 'log');
    endpoint.pollingInterval = 10;

    const { unsubscribe } = observe(client, streamCollectionQuery(endpoint));
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));
    unsubscribe();
    await new Promise(resolve => setTimeout(resolve, 30));
    const calls = fetchMock.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(fetchMock.mock.calls.length).toBe(calls);
});

test('poll', async () => {
    fetchMock.mockResponses('{"id":1,"name":"test"}', '{"id":2,"name":"test"}', '{"id":3,"name":"test"}');
    const client = createClient();
    const endpoint = new PollingEndpoint<MockEntity>(entry, 'job', x => x.id === 3);
    endpoint.pollingInterval = 0;
    const states: (MockEntity | undefined)[] = [];

    const observer = new QueryObserver(client, pollQuery(endpoint));
    const unsubscribe = observer.subscribe(result => states.push(result.data));

    await vi.waitFor(() => expect(observer.getCurrentResult().fetchStatus).toBe('idle'));
    expect(observer.getCurrentResult().data).toEqual(new MockEntity(3, 'test'));
    expect(states).toContainEqual(new MockEntity(1, 'test'));
    unsubscribe();
});

test('pollSharesETagWithMutation', async () => {
    fetchMock.mockResponseOnce('{"id":1,"name":"test"}', { headers: { [HttpHeader.ETag]: '"v1"' } });
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const endpoint = new PollingEndpoint<MockEntity>(entry, 'job', () => true);
    await client.fetchQuery(pollQuery(endpoint));
    const equivalent = new PollingEndpoint<MockEntity>(entry, 'job');

    expect(endpointFor(client, equivalent)).toBe(endpoint);
    await mutate(client, setMutation(equivalent), new MockEntity(1, 'changed'));

    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
});

test('pollWithoutState', async () => {
    class EmptyPollingEndpoint extends PollingEndpoint<MockEntity> {
        async *stream(): AsyncIterableIterator<MockEntity> { }
    }
    const client = createClient();

    const error = await client.fetchQuery(pollQuery(new EmptyPollingEndpoint(entry, 'job'))).catch(e => e);
    expect(error.message).toMatch(/without receiving a state/);
});

test('runningStreamsNotInvalidated', async () => {
    const isAborted = mockStream(['{"id":5,"name":"test1"}\n'], false);
    const client = createClient();
    const endpoint = new StreamingEndpoint<MockEntity>(entry, 'events');
    const { result, unsubscribe } = observe(client, streamQuery(endpoint));
    await vi.waitFor(() => expect(result().data).toHaveLength(1));

    await invalidateEndpoint(client, entry);

    expect(result().isStale).toBe(false);
    expect(isAborted()).toBe(false);
    expect(fetchMock.mock.calls.length).toBe(1);
    unsubscribe();
});

test('endedStreamStartsOverWhenInvalidated', async () => {
    mockStream(['{"id":5,"name":"test1"}\n']);
    mockStream(['{"id":6,"name":"test2"}\n'], false);
    const client = createClient();
    const { result, unsubscribe } = observe(client, streamQuery(new StreamingEndpoint<MockEntity>(entry, 'events')));
    await vi.waitFor(() => expect(result().fetchStatus).toBe('idle'));

    // Does not wait for the new stream, which stays open
    await invalidateEndpoint(client, entry);

    await vi.waitFor(() => expect(result().data).toEqual([new MockEntity(6, 'test2')]));
    expect(result().fetchStatus).toBe('fetching');
    unsubscribe();
});

test('endedStreamCollectionIncludesCreatedElement', async () => {
    const page = (elements: string, range: string) => fetchMock.mockResponseOnce(elements, { status: HttpStatusCode.PartialContent, headers: { [HttpHeader.ContentRange]: range } });
    page('[{"id":5,"name":"test1"}]', 'elements 0-0/1');
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.Created, headers: { [HttpHeader.Location]: '/log/6' } });
    page('[{"id":5,"name":"test1"},{"id":6,"name":"test2"}]', 'elements 0-1/2');
    const client = createClient();
    const endpoint = new StreamingCollectionEndpoint<MockEntity>(entry, 'log');
    const { result, unsubscribe } = observe(client, streamCollectionQuery(endpoint));
    await vi.waitFor(() => expect(result().fetchStatus).toBe('idle'));

    await mutate(client, createMutation(endpoint), new MockEntity(6, 'test2'));

    await vi.waitFor(() => expect(result().data).toEqual([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]));
    unsubscribe();
});

test('endedPollStartsOverAfterInvoke', async () => {
    fetchMock.mockResponseOnce('{"id":1,"name":"done"}');
    fetchMock.mockResponseOnce('');
    fetchMock.mockResponse('{"id":1,"name":"running"}');
    const client = createClient();
    const endpoint = new PollingEndpoint<MockEntity>(entry, 'job', x => x.name === 'done');
    const { result, unsubscribe } = observe(client, pollQuery(endpoint));
    await vi.waitFor(() => expect(result().fetchStatus).toBe('idle'));

    // Resolves although the poll keeps running
    await mutate(client, invokeMutation(new ActionEndpoint(endpoint, './restart')), undefined);

    await vi.waitFor(() => expect(result().data).toEqual(new MockEntity(1, 'running')));
    expect(result().fetchStatus).toBe('fetching');
    unsubscribe();
});

test('unusedEndedPollStartsOverWhenUsedAgainAfterInvalidation', async () => {
    fetchMock.mockResponseOnce('{"id":1,"name":"done"}');
    fetchMock.mockResponseOnce('{"id":2,"name":"done"}');
    const client = createClient();
    const options = pollQuery(new PollingEndpoint<MockEntity>(entry, 'job', () => true));
    const first = observe(client, options);
    await vi.waitFor(() => expect(first.result().fetchStatus).toBe('idle'));
    first.unsubscribe();

    await invalidateEndpoint(client, entry);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const second = observe(client, options);

    await vi.waitFor(() => expect(second.result().data).toEqual(new MockEntity(2, 'done')));
    second.unsubscribe();
});

test.each([
    { poll: 'pending', respond: () => new Promise<Response>(() => { }) },
    { poll: 'failed', respond: async () => new Response('', { status: 500 }) }
])('startingPollKeepsVersionOfRead ($poll)', async ({ respond }) => {
    fetchMock.mockResponseOnce('{"id":1,"name":"test"}', { headers: { [HttpHeader.ETag]: '"v1"' } });
    fetchMock.mockImplementationOnce(respond);
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.PreconditionFailed });
    const client = createClient();
    const endpoint = new PollingEndpoint<MockEntity>(entry, 'job');
    await client.fetchQuery(readQuery(endpoint));
    const { unsubscribe } = observe(client, pollQuery(endpoint));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    await expect(mutate(client, setMutation(endpoint), new MockEntity(1, 'mine'))).rejects.toBeInstanceOf(ConcurrencyError);

    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v1"');
    unsubscribe();
});

test('pollAfterClearDiscardsCachedResponse', async () => {
    fetchMock.mockResponseOnce('{"id":1,"name":"first user"}', { headers: { [HttpHeader.ETag]: '"v1"' } });
    fetchMock.mockResponseOnce('{"id":1,"name":"second user"}');
    const client = createClient();
    // The app keeps using the same endpoint object
    const endpoint = new PollingEndpoint<MockEntity>(entry, 'job', () => true);
    await client.fetchQuery(readQuery(endpoint));

    client.clear();
    await client.fetchQuery(pollQuery(endpoint));

    expect(requestHeader(1, HttpHeader.IfNoneMatch)).toBeNull();
});

test('streamKeyDistinguishesSettings', () => {
    const sse = (eventType?: string) => streamQuery(new SseStreamingEndpoint<MockEntity>(entry, 'events', eventType)).queryKey;
    const lines = (separator?: string) => streamQuery(new StreamingEndpoint<MockEntity>(entry, 'events', separator)).queryKey;

    expect(sse('created')).not.toEqual(sse('deleted'));
    expect(sse('created')).not.toEqual(sse());
    expect(lines(';')).not.toEqual(lines());
    expect(lines('\n')).toEqual(lines());
});

test('streamStartsOverWhenUsedAgain', async () => {
    mockStream(['{"id":5,"name":"test1"}\n'], false);
    mockStream(['{"id":6,"name":"test2"}\n'], false);
    const client = createClient();
    const options = streamQuery(new StreamingEndpoint<MockEntity>(entry, 'events'));
    const first = observe(client, options);
    await vi.waitFor(() => expect(first.result().data).toHaveLength(1));
    first.unsubscribe();

    const second = observe(client, options);

    await vi.waitFor(() => expect(second.result().data).toEqual([new MockEntity(6, 'test2')]));
    expect(second.result().fetchStatus).toBe('fetching');
    // Another observer joins the running stream
    const third = observe(client, options);
    expect(third.result().data).toEqual([new MockEntity(6, 'test2')]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    second.unsubscribe();
    third.unsubscribe();
});

test('streamStartsOverAfterRefetchAndReuse', async () => {
    for (let i = 0; i < 3; i++) mockStream(['{"id":5,"name":"test"}\n'], false);
    const client = createClient();
    const observer = new QueryObserver(client, streamQuery(new StreamingEndpoint<MockEntity>(entry, 'events')));
    const unsubscribe = observer.subscribe(() => { });
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toHaveLength(1));
    void observer.refetch();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toHaveLength(1));
    unsubscribe();

    const unsubscribeAgain = observer.subscribe(() => { });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    unsubscribeAgain();
});

test('completedPollIsNotRestarted', async () => {
    fetchMock.mockResponseOnce('{"id":1,"name":"done"}');
    const client = createClient();
    const options = pollQuery(new PollingEndpoint<MockEntity>(entry, 'job', () => true));
    const first = observe(client, options);
    await vi.waitFor(() => expect(first.result().fetchStatus).toBe('idle'));
    first.unsubscribe();

    const second = observe(client, options);

    expect(second.result().data).toEqual(new MockEntity(1, 'done'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    second.unsubscribe();
});

test('deleteResetsObservedPoll', async () => {
    fetchMock.mockResponseOnce('{"id":1,"name":"test"}');
    fetchMock.mockResponseOnce('');
    fetchMock.mockResponse('', { status: HttpStatusCode.NotFound });
    const client = createClient();
    const endpoint = new PollingEndpoint<MockEntity>(entry, 'job');
    const { result, unsubscribe } = observe(client, pollQuery(endpoint));
    await vi.waitFor(() => expect(result().data).toBeDefined());

    await mutate(client, deleteMutation(endpoint), undefined);

    expect(result().data).toBeUndefined();
    await vi.waitFor(() => expect(result().error).toBeInstanceOf(NotFoundError));
    unsubscribe();
});
