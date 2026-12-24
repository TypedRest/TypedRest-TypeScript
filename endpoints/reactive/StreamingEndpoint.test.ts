import { StreamingEndpoint } from '.';
import { EntryEndpoint } from '..';
import { NotFoundError } from '../../errors';
import { HttpHeader, HttpStatusCode } from '../../http';

class MockEntity {
    constructor(public id: number, public name: string) { }
}

let entryEndpoint: EntryEndpoint;

beforeEach(() => {
    fetchMock.resetMocks();
    entryEndpoint = new EntryEndpoint('http://localhost/');
});

test('acceptHeader', async () => {
    mockStream(['{"id":5,"name":"test1"}\n']);

    for await (const _ of new StreamingEndpoint<MockEntity>(entryEndpoint, 'endpoint')) { }

    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get(HttpHeader.Accept)).toBe('application/json, */*;q=0.1');
});

/**
 * Mocks a response whose body is streamed in multiple chunks.
 * @param chunks The chunks to send, in order.
 * @param close Whether to close the connection after the last chunk.
 * @returns A callback reporting whether the client has canceled the connection.
 */
function mockStream(chunks: string[], close: boolean = true) {
    let canceled = false;

    fetchMock.mockImplementation(async (_input, init) => {
        let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                streamController = controller;
                const encoder = new TextEncoder();
                for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
                if (close) controller.close();
            },
            cancel() { canceled = true; }
        });

        // Emulate how aborting a real request fails the response body
        init?.signal?.addEventListener('abort', () => {
            try { streamController?.error(new Error('aborted')); } catch { }
        }, { once: true });

        return new Response(body);
    });

    return () => canceled;
}

async function collect<T>(stream: AsyncIterable<T>) {
    const result: T[] = [];
    for await (const element of stream) result.push(element);
    return result;
}

test('stream', async () => {
    mockStream(['{"id":5,"name":"test1"}\n', '{"id":6,"name":"test2"}\n']);
    const endpoint = new StreamingEndpoint<MockEntity>(entryEndpoint, 'endpoint');

    expect(await collect(endpoint.stream())).toEqual([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]);
});

test('streamSplitAcrossChunks', async () => {
    mockStream(['{"id":5,"na', 'me":"test1"}\n{"id":6,', '"name":"test2"}\n']);
    const endpoint = new StreamingEndpoint<MockEntity>(entryEndpoint, 'endpoint');

    expect(await collect(endpoint.stream())).toEqual([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]);
});

test('streamWithoutTrailingSeparator', async () => {
    mockStream(['{"id":5,"name":"test1"}\n{"id":6,"name":"test2"}']);
    const endpoint = new StreamingEndpoint<MockEntity>(entryEndpoint, 'endpoint');

    expect(await collect(endpoint.stream())).toEqual([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]);
});

test('streamCustomSeparator', async () => {
    mockStream(['{"id":5,"name":"test1"}|{"id":6,"name":"test2"}']);
    const endpoint = new StreamingEndpoint<MockEntity>(entryEndpoint, 'endpoint', '|');

    expect(await collect(endpoint.stream())).toEqual([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]);
});

test('streamAsyncIterator', async () => {
    mockStream(['{"id":5,"name":"test1"}\n']);
    const endpoint = new StreamingEndpoint<MockEntity>(entryEndpoint, 'endpoint');

    expect(await collect(endpoint)).toEqual([new MockEntity(5, 'test1')]);
});

test('streamBreak', async () => {
    const canceled = mockStream(['{"id":5,"name":"test1"}\n', '{"id":6,"name":"test2"}\n'], false);
    const endpoint = new StreamingEndpoint<MockEntity>(entryEndpoint, 'endpoint');

    const result: MockEntity[] = [];
    for await (const element of endpoint.stream()) {
        result.push(element);
        break;
    }

    expect(result).toEqual([new MockEntity(5, 'test1')]);
    expect(canceled()).toBe(true);
});

test('streamAbort', async () => {
    mockStream(['{"id":5,"name":"test1"}\n', '{"id":6,"name":"test2"}\n'], false);
    const endpoint = new StreamingEndpoint<MockEntity>(entryEndpoint, 'endpoint');
    const controller = new AbortController();

    const result: MockEntity[] = [];
    for await (const element of endpoint.stream(controller.signal)) {
        result.push(element);
        if (result.length === 2) controller.abort();
    }

    expect(result).toEqual([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]);
});

test('streamError', async () => {
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.NotFound });
    const endpoint = new StreamingEndpoint<MockEntity>(entryEndpoint, 'endpoint');

    await expect(collect(endpoint.stream())).rejects.toThrow(NotFoundError);
});
