import { ElementEndpoint } from '.';
import { EntryEndpoint } from '..';
import { HttpStatusCode, HttpMethod, HttpHeader } from '../../http';
import { ConcurrencyError, HttpError } from '../../errors';

class MockEntity {
    constructor(public id: number, public name: string) { }
}

let endpoint: ElementEndpoint<MockEntity>;

beforeEach(() => {
    fetchMock.resetMocks();
    endpoint = new ElementEndpoint(new EntryEndpoint('http://localhost/'), 'endpoint');
});

test('read', async () => {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '{"id":5,"name":"test"}',
        {
            headers: { [HttpHeader.ContentType]: 'application/json' }
        });

    const result = await endpoint.read();
    expect(result).toEqual(new MockEntity(5, 'test'));
});

test('readCache', async () => {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '{"id":5,"name":"test"}',
        {
            headers: {
                [HttpHeader.ContentType]: 'application/json',
                [HttpHeader.ETag]: '"123abc"'
            }
        }
    );
    const result1 = await endpoint.read();
    expect(result1).toEqual(new MockEntity(5, 'test'));

    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        async req => {
            expect(req.headers.get('If-None-Match')).toBe('"123abc"');
            return { status: HttpStatusCode.NotModified };
        }
    );
    const result2 = await endpoint.read();
    expect(result2).toEqual(new MockEntity(5, 'test'));

    expect(result2).not.toBe(result1); // Should cache response, not deserialized object
});

test('readNotModifiedKeepsLinks', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Get && req.url === 'http://localhost/endpoint',
        '{"id":5,"name":"test"}',
        {
            headers: {
                [HttpHeader.ContentType]: 'application/json',
                [HttpHeader.ETag]: '"123abc"',
                [HttpHeader.Link]: '<a>; rel=target1'
            }
        }
    );
    await endpoint.read();

    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async () => ({ status: HttpStatusCode.NoContent, headers: { [HttpHeader.ETag]: '"456def"' } })
    );
    await endpoint.set(new MockEntity(5, 'test'));

    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Get && req.url === 'http://localhost/endpoint',
        async () => ({ status: HttpStatusCode.NotModified })
    );
    await endpoint.read();

    expect(endpoint.link('target1')).toEqual(new URL('http://localhost/a'));
});

test('setCacheETag', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async req => {
            expect(await req.text()).toBe('{"id":5,"name":"test"}');
            return { status: HttpStatusCode.NoContent, headers: { [HttpHeader.ETag]: '"456def"' } };
        }
    );
    await endpoint.set(new MockEntity(5, 'test'));

    expect(endpoint.response).toEqual(new MockEntity(5, 'test'));

    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Get && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.IfNoneMatch)).toBe('"456def"');
            return { status: HttpStatusCode.NotModified };
        }
    );
    const result = await endpoint.read();
    expect(result).toEqual(new MockEntity(5, 'test'));

    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.IfMatch)).toBe('"456def"');
            return { status: HttpStatusCode.NoContent };
        }
    );
    await endpoint.set(result);
});

test('setCacheETagWithResult', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        '{"id":5,"name":"testXXX"}',
        {
            headers: {
                [HttpHeader.ContentType]: 'application/json',
                [HttpHeader.ContentLocation]: '/endpoint',
                [HttpHeader.ETag]: '"456def"'
            }
        }
    );
    const result = await endpoint.set(new MockEntity(5, 'test'));
    expect(result).toEqual(new MockEntity(5, 'testXXX'));

    expect(endpoint.response).toEqual(new MockEntity(5, 'testXXX'));

    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Delete && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.IfMatch)).toBe('"456def"');
            return { status: HttpStatusCode.NoContent };
        }
    );
    await endpoint.delete();
});

test('setDoesNotCacheOtherContent', async () => {
    fetchMock.mockResponseOnce('{"status":"ok"}', { headers: { [HttpHeader.ETag]: '"1"' } });
    fetchMock.mockResponseOnce('{"status":"ok"}', { headers: { [HttpHeader.ETag]: '"2"', [HttpHeader.ContentLocation]: '/status' } });
    fetchMock.mockResponseOnce('{"id":5,"name":"test"}');

    await endpoint.set(new MockEntity(5, 'test'));
    await endpoint.set(new MockEntity(5, 'test'));
    expect(endpoint.response).toBeUndefined();
    expect(await endpoint.read()).toEqual(new MockEntity(5, 'test'));

    const requestHeader = (index: number, header: HttpHeader) => new Headers(fetchMock.mock.calls[index][1]?.headers).get(header);
    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"1"');
    expect(requestHeader(2, HttpHeader.IfNoneMatch)).toBeNull();
});

test('setNoETag', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async () => ({ status: HttpStatusCode.NoContent })
    );
    await endpoint.set(new MockEntity(5, 'test'));

    expect(endpoint.response).toBeUndefined();
});

test('existsTrue', async () => {
    fetchMock.mockOnceIf(req => req.method === HttpMethod.Head && req.url === 'http://localhost/endpoint');

    const result = await endpoint.exists();
    expect(result).toBe(true);
});

test('existsFalse', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Head && req.url === 'http://localhost/endpoint',
        async () => {
            return { status: HttpStatusCode.NotFound };
        }
    );

    const result = await endpoint.exists();
    expect(result).toBe(false);
});

test('setResult', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.ContentType)).toBe('application/json');
            expect(await req.text()).toBe('{"id":5,"name":"test"}');
            return {
                headers: { [HttpHeader.ContentType]: 'application/json' },
                body: '{"id":5,"name":"testXXX"}'
            };
        }
    );

    const result = await endpoint.set(new MockEntity(5, 'test'));
    expect(result).toEqual(new MockEntity(5, 'testXXX'));
});

test('setNoResult', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.ContentType)).toBe('application/json');
            expect(await req.text()).toBe('{"id":5,"name":"test"}');
            return {};
        }
    );

    const result = await endpoint.set(new MockEntity(5, 'test'));
    expect(result).toBeUndefined();
});

/**
 * Reads the entity with ETag `"v1"`, then starts another read whose response is held back until the returned function is called.
 */
async function startDelayedRead(response: { body?: string; status?: number; headers?: Record<string, string>; }) {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '{"id":5,"name":"test"}',
        { headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: '"v1"' } }
    );
    await endpoint.read();

    let release: (() => void) | undefined;
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Get && req.url === 'http://localhost/endpoint',
        () => new Promise(resolve => { release = () => resolve(response); })
    );
    const read = endpoint.read();
    await vi.waitFor(() => expect(release).toBeDefined());
    return { read, release: release! };
}

/**
 * Checks which ETag the next write sends to detect lost updates.
 */
async function expectNextSetIfMatch(eTag: string | null) {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.IfMatch)).toBe(eTag);
            return { status: HttpStatusCode.NoContent };
        }
    );
    await endpoint.set(new MockEntity(5, 'next'));
}

test('readNotModifiedDuringSet', async () => {
    const { read, release } = await startDelayedRead({ status: HttpStatusCode.NotModified });

    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        { body: '', headers: { [HttpHeader.ETag]: '"v2"' } }
    );
    await endpoint.set(new MockEntity(5, 'changed'));
    release();

    // The server confirmed the version the read was based on, even though the cache has moved on since
    expect(await read).toEqual(new MockEntity(5, 'test'));
    await expectNextSetIfMatch('"v2"');
});

test('readOutdatedDuringSet', async () => {
    const { read, release } = await startDelayedRead({
        body: '{"id":5,"name":"outdated"}',
        headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: '"v1b"' }
    });

    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        { body: '', headers: { [HttpHeader.ETag]: '"v2"' } }
    );
    await endpoint.set(new MockEntity(5, 'changed'));
    release();

    // The response is returned, but does not replace the version from the newer write
    expect(await read).toEqual(new MockEntity(5, 'outdated'));
    await expectNextSetIfMatch('"v2"');
});

/**
 * Reads the entity with ETag `"v1"`.
 */
async function readV1() {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '{"id":5,"name":"test"}',
        { headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: '"v1"' } }
    );
    await endpoint.read();
}

/**
 * Sends a request that the server rejects and returns the `If-Match` header that was sent.
 */
async function failedRequestIfMatch(request: () => Promise<unknown>, status: number) {
    let ifMatch: string | null | undefined;
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        async req => {
            ifMatch = req.headers.get(HttpHeader.IfMatch);
            return { status };
        }
    );
    await expect(request()).rejects.toThrow(HttpError);
    return ifMatch;
}

const changed = new MockEntity(5, 'changed');

test.each([503, HttpStatusCode.Conflict, HttpStatusCode.PreconditionFailed])('setAfterFailedSet %i', async status => {
    await readV1();

    expect(await failedRequestIfMatch(() => endpoint.set(changed), status)).toBe('"v1"');
    expect(await failedRequestIfMatch(() => endpoint.set(changed), status)).toBe('"v1"');

    await expectNextSetIfMatch('"v1"');
    await expectNextSetIfMatch(null); // A successful write without a new ETag discards the old one
});

test('setAfterNetworkError', async () => {
    await readV1();

    fetchMock.mockRejectOnce(new Error('Connection dropped'));
    await expect(endpoint.set(changed)).rejects.toThrow('Connection dropped');

    await expectNextSetIfMatch('"v1"');
});

test('setAfterAbort', async () => {
    await readV1();

    fetchMock.mockOnceIf(req => req.method === HttpMethod.Put, '');
    const controller = new AbortController();
    controller.abort();
    await expect(endpoint.set(changed, controller.signal)).rejects.toThrow(/abort/i);

    expect(endpoint.responseCache?.eTag).toBe('"v1"');
});

test('serializationErrorKeepsCache', async () => {
    await readV1();

    const circular: any = { id: 5 };
    circular.name = circular;
    await expect(endpoint.set(circular)).rejects.toThrow(TypeError);

    expect(endpoint.response).toEqual(new MockEntity(5, 'test'));
    await expectNextSetIfMatch('"v1"');
});

test('readAfterFailedSet', async () => {
    await readV1();
    await failedRequestIfMatch(() => endpoint.set(changed), HttpStatusCode.PreconditionFailed);
    expect(endpoint.response).toEqual(new MockEntity(5, 'test'));

    const isConditionalRead = (req: Request) => req.method === HttpMethod.Get && req.headers.get(HttpHeader.IfNoneMatch) === '"v1"';
    fetchMock.mockOnceIf(isConditionalRead, async () => ({ status: HttpStatusCode.NotModified }));
    expect(await endpoint.read()).toEqual(new MockEntity(5, 'test'));

    fetchMock.mockOnceIf(
        isConditionalRead,
        '{"id":5,"name":"other"}',
        { headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: '"v2"' } }
    );
    expect(await endpoint.read()).toEqual(new MockEntity(5, 'other'));
    await expectNextSetIfMatch('"v2"');
});

test.each([
    { otherStatus: 503, expectedIfMatch: '"v1"' },
    { otherStatus: HttpStatusCode.NoContent, expectedIfMatch: null }
])('setAfterOverlappingSets $otherStatus', async ({ otherStatus, expectedIfMatch }) => {
    await readV1();

    const ifMatches: (string | null)[] = [];
    let release: (() => void) | undefined;
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put,
        req => new Promise(resolve => {
            ifMatches.push(req.headers.get(HttpHeader.IfMatch));
            release = () => resolve({ status: HttpStatusCode.PreconditionFailed });
        })
    );
    const failedSet = endpoint.set(changed);
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(endpoint.response).toEqual(new MockEntity(5, 'test')); // The cache is only replaced once a write has succeeded

    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put,
        async req => {
            ifMatches.push(req.headers.get(HttpHeader.IfMatch));
            return { status: otherStatus, headers: { [HttpHeader.ETag]: '"v2"' } };
        }
    );
    const otherSet = endpoint.set(changed);
    if (otherStatus === HttpStatusCode.NoContent) await otherSet;
    else await expect(otherSet).rejects.toThrow(HttpError);

    release!();
    await expect(failedSet).rejects.toThrow(ConcurrencyError);

    expect(ifMatches).toEqual(['"v1"', '"v1"']);
    await expectNextSetIfMatch(expectedIfMatch);
});

test('setAfterFailedMerge', async () => {
    await readV1();
    await failedRequestIfMatch(() => endpoint.merge(changed), 503);
    await expectNextSetIfMatch('"v1"');
});

test('setAfterMerge', async () => {
    await readV1();
    fetchMock.mockOnceIf(req => req.method === HttpMethod.Patch, async () => ({ status: HttpStatusCode.NoContent }));
    await endpoint.merge(changed);
    await expectNextSetIfMatch(null);
});

test('deleteAfterFailedDelete', async () => {
    await readV1();
    expect(await failedRequestIfMatch(() => endpoint.delete(), HttpStatusCode.PreconditionFailed)).toBe('"v1"');
    expect(await failedRequestIfMatch(() => endpoint.delete(), HttpStatusCode.PreconditionFailed)).toBe('"v1"');
});

const lastModified = 'Wed, 21 Oct 2015 00:00:00 GMT';

/**
 * Reads the entity with a `Last-Modified` header and optionally an ETag.
 */
async function readLastModified(eTag?: string) {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '{"id":5,"name":"test"}',
        {
            headers: {
                [HttpHeader.ContentType]: 'application/json',
                [HttpHeader.LastModified]: lastModified,
                ...(eTag ? { [HttpHeader.ETag]: eTag } : {})
            }
        }
    );
    await endpoint.read();
}

const conditionalHeaders = [HttpHeader.IfMatch, HttpHeader.IfNoneMatch, HttpHeader.IfModifiedSince, HttpHeader.IfUnmodifiedSince];

/**
 * Sends a request and returns its conditional headers.
 */
async function getConditions(request: () => Promise<unknown>, status: number) {
    const conditions: Record<string, string> = {};
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        async req => {
            for (const header of conditionalHeaders) {
                const value = req.headers.get(header);
                if (value) conditions[header] = value;
            }
            return { status };
        }
    );
    await request();
    return conditions;
}

test('readCacheLastModified', async () => {
    await readLastModified();

    let result: MockEntity | undefined;
    expect(await getConditions(async () => { result = await endpoint.read(); }, HttpStatusCode.NotModified))
        .toEqual({ [HttpHeader.IfModifiedSince]: lastModified });
    expect(result).toEqual(new MockEntity(5, 'test'));
});

test('setLastModified', async () => {
    await readLastModified();
    expect(await getConditions(() => endpoint.set(changed), HttpStatusCode.NoContent))
        .toEqual({ [HttpHeader.IfUnmodifiedSince]: lastModified });
});

test('deleteLastModified', async () => {
    await readLastModified();
    expect(await getConditions(() => endpoint.delete(), HttpStatusCode.NoContent))
        .toEqual({ [HttpHeader.IfUnmodifiedSince]: lastModified });
});

test('setLastModifiedAfterFailedSet', async () => {
    await readLastModified();
    for (let i = 0; i < 2; i++) {
        expect(await getConditions(() => expect(endpoint.set(changed)).rejects.toThrow(ConcurrencyError), HttpStatusCode.PreconditionFailed))
            .toEqual({ [HttpHeader.IfUnmodifiedSince]: lastModified });
    }
});

test('strongETagTakesPrecedenceOverLastModified', async () => {
    await readLastModified('"v1"');
    expect(await getConditions(() => endpoint.read(), HttpStatusCode.NotModified)).toEqual({ [HttpHeader.IfNoneMatch]: '"v1"' });
    expect(await getConditions(() => endpoint.set(changed), HttpStatusCode.NoContent)).toEqual({ [HttpHeader.IfMatch]: '"v1"' });
});

test('weakETagWithLastModified', async () => {
    await readLastModified('W/"v1"');
    expect(await getConditions(() => endpoint.read(), HttpStatusCode.NotModified)).toEqual({ [HttpHeader.IfNoneMatch]: 'W/"v1"' });

    // If-Match uses strong comparison, so a weak ETag would never match
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && !req.headers.has(HttpHeader.IfMatch) && req.headers.get(HttpHeader.IfUnmodifiedSince) === lastModified,
        async () => ({ status: HttpStatusCode.NoContent, headers: { [HttpHeader.ETag]: 'W/"v2"', [HttpHeader.LastModified]: lastModified } })
    );
    await endpoint.set(changed);

    // Also applies to the version returned by a write
    expect(await getConditions(() => endpoint.delete(), HttpStatusCode.NoContent)).toEqual({ [HttpHeader.IfUnmodifiedSince]: lastModified });
});

test('noStore', async () => {
    const noStore = (eTag: string) => ({ [HttpHeader.ETag]: eTag, [HttpHeader.LastModified]: lastModified, [HttpHeader.CacheControl]: 'private, No-Store' });

    for (const eTag of ['"1"', '"2"']) {
        fetchMock.mockOnceIf(
            req => req.method === HttpMethod.Get && conditionalHeaders.every(header => !req.headers.has(header)),
            '{"id":5,"name":"test"}',
            { headers: noStore(eTag) }
        );
        expect(await endpoint.read()).toEqual(new MockEntity(5, 'test'));
        expect(endpoint.response).toBeUndefined();
    }

    // Lost updates are still prevented
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.headers.get(HttpHeader.IfMatch) === '"2"',
        async () => ({ status: HttpStatusCode.NoContent, headers: noStore('"3"') })
    );
    await endpoint.set(changed);
    expect(endpoint.response).toBeUndefined();
    expect(await getConditions(() => endpoint.delete(), HttpStatusCode.NoContent)).toEqual({ [HttpHeader.IfMatch]: '"3"' });
});

test('noStoreLastModified', async () => {
    fetchMock.mockResponseOnce('{"id":5,"name":"test"}', { headers: { [HttpHeader.LastModified]: lastModified, [HttpHeader.CacheControl]: 'no-store' } });
    await endpoint.read();
    expect(await getConditions(() => endpoint.set(changed), HttpStatusCode.NoContent)).toEqual({ [HttpHeader.IfUnmodifiedSince]: lastModified });
});

test('noStoreSetResult', async () => {
    fetchMock.mockResponseOnce('{"id":5,"name":"testXXX"}', {
        headers: { [HttpHeader.ETag]: '"1"', [HttpHeader.ContentLocation]: '/endpoint', [HttpHeader.CacheControl]: 'no-store' }
    });
    expect(await endpoint.set(changed)).toEqual(new MockEntity(5, 'testXXX'));
    expect(endpoint.response).toBeUndefined();
});

test('noCacheKeepsContent', async () => {
    fetchMock.mockResponseOnce('{"id":5,"name":"test"}', { headers: { [HttpHeader.ETag]: '"1"', [HttpHeader.CacheControl]: 'no-cache' } });
    await endpoint.read();
    expect(await getConditions(() => endpoint.read(), HttpStatusCode.NotModified)).toEqual({ [HttpHeader.IfNoneMatch]: '"1"' });
});

test('lastModifiedIgnoredForCrossOriginResponses', async () => {
    fetchMock.mockImplementationOnce(async () => {
        const response = new Response('{"id":5,"name":"test"}', { headers: { [HttpHeader.LastModified]: lastModified } });
        // As reported by browsers. They always expose Last-Modified, but reject conditional requests unless the server allows their headers.
        return Object.defineProperty(response, 'type', { value: 'cors' });
    });
    await endpoint.read();

    expect(await getConditions(() => endpoint.set(changed), HttpStatusCode.NoContent)).toEqual({});
});

test('setWeakETag', async () => {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '{"id":5,"name":"test"}',
        { headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: 'W/"v1"' } }
    );
    await endpoint.read();

    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async req => {
            // If-Match uses strong comparison, so a weak ETag would never match
            expect(req.headers.has(HttpHeader.IfMatch)).toBe(false);
            return {};
        }
    );
    await endpoint.set(new MockEntity(5, 'changed'));
});

test('setETag', async () => {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '{"id":5,"name":"test"}',
        {
            headers: {
                [HttpHeader.ContentType]: 'application/json',
                [HttpHeader.ETag]: '"123abc"'
            }
        }
    );
    const result = await endpoint.read();

    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.IfMatch)).toBe('"123abc"');
            expect(await req.text()).toBe('{"id":5,"name":"test"}');
            return {};

        }
    );
    await endpoint.set(result);
});

test('updateRetry', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Get && req.url === 'http://localhost/endpoint',
        async req => {
            return {
                headers: {
                    [HttpHeader.ContentType]: 'application/json',
                    [HttpHeader.ETag]: '"1"'
                },
                body: '{"id":5,"name":"test1"}'
            };
        }
    ).mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.IfMatch)).toBe('"1"');
            expect(await req.text()).toBe('{"id":5,"name":"testX"}');
            return { status: HttpStatusCode.PreconditionFailed };
        }
    ).mockOnceIf(
        req => req.method === HttpMethod.Get && req.url === 'http://localhost/endpoint',
        async req => {
            return {
                headers: {
                    [HttpHeader.ContentType]: 'application/json',
                    [HttpHeader.ETag]: '"2"'
                },
                body: '{"id":5,"name":"test2"}'
            };
        }
    ).mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.IfMatch)).toBe('"2"');
            expect(await req.text()).toBe('{"id":5,"name":"testX"}');
            return {
                headers: { [HttpHeader.ContentType]: 'application/json' },
                body: '{"id":5,"name":"testX"}'
            };
        }
    );

    await endpoint.update(x => x.name = 'testX');
});

test('updateRetryAfter', async () => {
    vi.useFakeTimers();
    try {
        const entityResponse = (etag: string) => ({
            headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: etag },
            body: '{"id":5,"name":"test"}'
        });
        fetchMock.mockOnceIf(
            req => req.method === HttpMethod.Get,
            async () => entityResponse('"1"')
        ).mockOnceIf(
            req => req.method === HttpMethod.Put,
            async () => ({ status: HttpStatusCode.PreconditionFailed, headers: { [HttpHeader.RetryAfter]: '42' } })
        ).mockOnceIf(
            req => req.method === HttpMethod.Get,
            async () => entityResponse('"2"')
        ).mockOnceIf(
            req => req.method === HttpMethod.Put,
            async () => ({})
        );

        const update = endpoint.update(x => x.name = 'testX');
        await vi.advanceTimersByTimeAsync(41_000);
        expect(fetchMock.mock.calls.length).toBe(2);
        await vi.advanceTimersByTimeAsync(1_000);
        await update;
        expect(fetchMock.mock.calls.length).toBe(4);
    } finally {
        vi.useRealTimers();
    }
});

test('updateFail', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Get && req.url === 'http://localhost/endpoint',
        '{"id":5,"name":"test1"}',
        {
            headers: {
                [HttpHeader.ContentType]: 'application/json',
                [HttpHeader.ETag]: '"1"'
            }
        }
    );
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.IfMatch)).toBe('"1"');
            expect(await req.text()).toBe('{"id":5,"name":"testX"}');
            return { status: HttpStatusCode.PreconditionFailed };
        }
    );

    let errorThrown = false;
    try {
        await endpoint.update(x => x.name = 'testX', 0);
    } catch (err) {
        errorThrown = err instanceof ConcurrencyError;
    }
    expect(errorThrown).toBe(true);
});

test('mergeResult', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Patch && req.url === 'http://localhost/endpoint',
        async req => {
            expect(await req.text()).toBe('{"id":5,"name":"test"}');
            return {
                headers: { [HttpHeader.ContentType]: 'application/json' },
                body: '{"id":5,"name":"testXXX"}'
            };
        }
    );

    const result = await endpoint.merge(new MockEntity(5, 'test'));
    expect(result).toEqual(new MockEntity(5, 'testXXX'));
});

test('mergeNoResult', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Patch && req.url === 'http://localhost/endpoint',
        async req => {
            expect(await req.text()).toBe('{"id":5,"name":"test"}');
            return {};
        }
    );

    const result = await endpoint.merge(new MockEntity(5, 'test'));
    expect(result).toBeUndefined();
});

test('mergePartial', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Patch && req.url === 'http://localhost/endpoint',
        async req => {
            expect(await req.text()).toBe('{"name":"test"}');
            return {};
        }
    );

    await endpoint.merge({ name: 'test' });
});

test('delete', async () => {
    fetchMock.mockOnceIf(req => req.method === HttpMethod.Delete && req.url === 'http://localhost/endpoint');
    await endpoint.delete();
});

test('deleteETag', async () => {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '{"id":5,"name":"test"}',
        {
            headers: {
                [HttpHeader.ContentType]: 'application/json',
                [HttpHeader.ETag]: '"123abc"'
            }
        }
    );
    await endpoint.read();

    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Delete && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.IfMatch)).toBe('"123abc"');
            return {};
        }
    );
    await endpoint.delete();
});
