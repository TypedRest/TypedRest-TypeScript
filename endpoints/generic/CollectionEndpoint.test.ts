import { CollectionEndpoint } from '.';
import { EntryEndpoint } from '..';
import { HttpHeader, HttpStatusCode, HttpMethod } from '../../http';
import { ConcurrencyError } from '../../errors';

class MockEntity {
    constructor(public id: number, public name: string) { }
}

let endpoint: CollectionEndpoint<MockEntity>;

beforeEach(() => {
    fetchMock.resetMocks();
    endpoint = new CollectionEndpoint(new EntryEndpoint('http://localhost/'), 'endpoint');
});

test('getById', () => {
    expect(endpoint.get('x/y').uri).toEqual(new URL('http://localhost/endpoint/x%2Fy'));
});

test('getByIdWithLinkHeaderRelative', async () => {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '[]',
        {
            headers: {
                [HttpHeader.Link]: '<children{?id}>; rel=child; templated=true'
            }
        }
    );
    await endpoint.readAll();

    expect(endpoint.get('1').uri).toEqual(new URL('http://localhost/children?id=1'));
});

test('getByIdWithLinkHeaderAbsolute', async () => {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '[]',
        {
            headers: {
                [HttpHeader.Link]: '<http://localhost/children{?id}>; rel=child; templated=true'
            }
        }
    );
    await endpoint.readAll();

    expect(endpoint.get('1').uri).toEqual(new URL('http://localhost/children?id=1'));
});

test('getByEntity', () => {
    expect(endpoint.get(new MockEntity(1, 'test')).uri).toEqual(new URL('http://localhost/endpoint/1'));
});

test('getByEntityWithLinkHeaderRelative', async () => {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '[]',
        {
            headers: {
                [HttpHeader.Link]: '<children/{id}>; rel=child; templated=true'
            }
        }
    );
    await endpoint.readAll();

    expect(endpoint.get('1').uri).toEqual(new URL('http://localhost/children/1'));
});

test('getByEntityWithLinkHeaderAbsolute', async () => {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '[]',
        {
            headers: {
                [HttpHeader.Link]: '<http://localhost/children/{id}>; rel=child; templated=true'
            }
        }
    );
    await endpoint.readAll();

    expect(endpoint.get('1').uri).toEqual(new URL('http://localhost/children/1'));
});

test('readAll', async () => {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '[{"id":5,"name":"test1"}, {"id":6,"name":"test2"}]'
    );

    const result = await endpoint.readAll();
    expect(result).toEqual([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]);
});

test('readAllCache', async () => {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '[{"id":5,"name":"test1"}, {"id":6,"name":"test2"}]',
        {
            headers: {
                [HttpHeader.ETag]: '"123abc"'
            }
        }
    );
    const result1 = await endpoint.readAll();
    expect(result1).toEqual([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]);

    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.IfNoneMatch)).toBe('"123abc"');
            return { status: HttpStatusCode.NotModified };
        }
    );
    const result2 = await endpoint.readAll();
    expect(result2).toEqual([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]);

    expect(result2).not.toBe(result1); // Should cache response, not deserialized object
});

test('create', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Post && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.ContentType)).toBe('application/json');
            expect(await req.text()).toBe('{"id":0,"name":"test"}');
            return { body: '{"id":5,"name":"test"}', headers: { [HttpHeader.ContentLocation]: '/endpoint/5' } };
        }
    );

    const element = (await endpoint.create(new MockEntity(0, 'test')))!;
    expect(element!.response).toEqual(new MockEntity(5, 'test'));
    expect(element.uri).toEqual(new URL('http://localhost/endpoint/5'));
});

test('createOtherContent', async () => {
    fetchMock.mockResponseOnce('{"id":5}', {
        status: HttpStatusCode.Created,
        headers: { [HttpHeader.Location]: '/endpoint/5', [HttpHeader.ETag]: '"1"' }
    });
    fetchMock.mockResponseOnce('');

    const element = (await endpoint.create(new MockEntity(0, 'test')))!;
    expect(element.response).toBeUndefined();
    await element.delete();

    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get(HttpHeader.IfMatch)).toBe('"1"');
});

test('createNoStore', async () => {
    fetchMock.mockResponseOnce('{"id":5,"name":"test"}', {
        status: HttpStatusCode.Created,
        headers: { [HttpHeader.Location]: '/endpoint/5', [HttpHeader.ContentLocation]: '/endpoint/5', [HttpHeader.ETag]: '"1"', [HttpHeader.CacheControl]: 'no-store' }
    });
    fetchMock.mockResponseOnce('');

    const element = (await endpoint.create(new MockEntity(0, 'test')))!;
    expect(element.response).toBeUndefined();
    await element.delete();

    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get(HttpHeader.IfMatch)).toBe('"1"');
});

test('createLastModified', async () => {
    const lastModified = 'Wed, 21 Oct 2015 00:00:00 GMT';
    fetchMock.mockResponseOnce('{"id":5}', {
        status: HttpStatusCode.Created,
        headers: { [HttpHeader.Location]: '/endpoint/5', [HttpHeader.LastModified]: lastModified }
    });
    fetchMock.mockResponseOnce('');

    const element = (await endpoint.create(new MockEntity(0, 'test')))!;
    expect(element.response).toBeUndefined();
    await element.delete();

    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get(HttpHeader.IfUnmodifiedSince)).toBe(lastModified);
});

test('createKeepsLinks', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Get && req.url === 'http://localhost/endpoint',
        '[]',
        {
            headers: {
                [HttpHeader.ContentType]: 'application/json',
                [HttpHeader.Link]: '<next-page>; rel=next'
            }
        }
    );
    await endpoint.readAll();

    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Post && req.url === 'http://localhost/endpoint',
        '{"id":5,"name":"test"}',
        {
            headers: {
                [HttpHeader.ContentType]: 'application/json',
                [HttpHeader.Location]: '/endpoint/5',
                [HttpHeader.Link]: '</endpoint/5/details>; rel=details'
            }
        }
    );
    await endpoint.create(new MockEntity(0, 'test'));

    expect(endpoint.link('next')).toEqual(new URL('http://localhost/next-page'));
    expect(() => endpoint.link('details')).toThrow();
});

test('createLocation', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Post && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.ContentType)).toBe('application/json');
            expect(await req.text()).toBe('{"id":0,"name":"test"}');
            return {
                body: '{"id":5,"name":"test"}',
                headers: {
                    [HttpHeader.Location]: '/endpoint/new',
                    [HttpHeader.ContentLocation]: '/endpoint/new'
                }
            };
        }
    );

    const element = (await endpoint.create(new MockEntity(0, 'test')))!;
    expect(element.response).toEqual(new MockEntity(5, 'test'));
    expect(element.uri).toEqual(new URL('http://localhost/endpoint/new'));
});

test('createUndefined', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Post && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.ContentType)).toBe('application/json');
            expect(await req.text()).toBe('{"id":0,"name":"test"}');
            return { status: HttpStatusCode.Accepted };
        }
    );

    const element = (await endpoint.create(new MockEntity(0, 'test')));
    expect(element).toBeUndefined();
});

test('createAll', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Patch && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.ContentType)).toBe('application/json');
            expect(await req.text()).toBe('[{"id":5,"name":"test1"},{"id":6,"name":"test2"}]');
            return {};
        }
    );

    await endpoint.createAll([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]);
});

test('setAll', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.ContentType)).toBe('application/json');
            expect(await req.text()).toBe('[{"id":5,"name":"test1"},{"id":6,"name":"test2"}]');
            return {};
        }
    );

    await endpoint.setAll([new MockEntity(5, 'test1'), new MockEntity(6, 'test2')]);
});

test('setAllETag', async () => {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '[{"id":5,"name":"test1"}, {"id":6,"name":"test2"}]',
        {
            headers: { [HttpHeader.ETag]: '"123abc"' }
        });
    const result = await endpoint.readAll();

    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint',
        async req => {
            expect(req.headers.get(HttpHeader.IfMatch)).toBe('"123abc"');
            expect(await req.text()).toBe('[{"id":5,"name":"test1"},{"id":6,"name":"test2"}]');
            return {};
        }
    );
    await endpoint.setAll(result);
});

test('setAllAfterFailedSetAll', async () => {
    fetchMock.mockOnceIf(
        'http://localhost/endpoint',
        '[{"id":5,"name":"test1"}]',
        { headers: { [HttpHeader.ETag]: '"v1"' } }
    );
    const result = await endpoint.readAll();

    for (let i = 0; i < 2; i++) {
        fetchMock.mockOnceIf(
            req => req.method === HttpMethod.Put && req.headers.get(HttpHeader.IfMatch) === '"v1"',
            async () => ({ status: HttpStatusCode.PreconditionFailed })
        );
        await expect(endpoint.setAll(result)).rejects.toThrow(ConcurrencyError);
    }
});

test('setAllAbort', async () => {
    fetchMock.mockOnceIf(req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint', '');
    const controller = new AbortController();
    controller.abort();

    await expect(endpoint.setAll([new MockEntity(5, 'test1')], controller.signal)).rejects.toThrow(/abort/i);
});

test('containsElement', async () => {
    fetchMock.mockOnceIf(req => req.method === HttpMethod.Head && req.url === 'http://localhost/endpoint/5', '');

    expect(await endpoint.contains(new MockEntity(5, 'test'))).toBe(true);
});

test('containsElementAbort', async () => {
    fetchMock.mockOnceIf(req => req.method === HttpMethod.Head && req.url === 'http://localhost/endpoint/5', '');
    const controller = new AbortController();
    controller.abort();

    await expect(endpoint.contains('5', controller.signal)).rejects.toThrow(/abort/i);
});

test('setElement', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint/5',
        async req => {
            expect(await req.text()).toBe('{"id":5,"name":"test"}');
            return {};
        }
    );

    await endpoint.set(new MockEntity(5, 'test'));
});

test('setElementAbort', async () => {
    fetchMock.mockOnceIf(req => req.method === HttpMethod.Put && req.url === 'http://localhost/endpoint/5', '');
    const controller = new AbortController();
    controller.abort();

    await expect(endpoint.set(new MockEntity(5, 'test'), controller.signal)).rejects.toThrow(/abort/i);
});

test('mergeElementPartial', async () => {
    fetchMock.mockOnceIf(
        req => req.method === HttpMethod.Patch && req.url === 'http://localhost/endpoint/5',
        async req => {
            expect(await req.text()).toBe('{"id":5,"name":"test"}');
            return {};
        }
    );

    await endpoint.merge({ id: 5, name: 'test' });
});

test('mergeElementAbort', async () => {
    fetchMock.mockOnceIf(req => req.method === HttpMethod.Patch && req.url === 'http://localhost/endpoint/5', '');
    const controller = new AbortController();
    controller.abort();

    await expect(endpoint.merge({ id: 5 }, controller.signal)).rejects.toThrow(/abort/i);
});

test('deleteElement', async () => {
    fetchMock.mockOnceIf(req => req.method === HttpMethod.Delete && req.url === 'http://localhost/endpoint/5', '');

    await endpoint.delete('5');
});

test('deleteElementAbort', async () => {
    fetchMock.mockOnceIf(req => req.method === HttpMethod.Delete && req.url === 'http://localhost/endpoint/5', '');
    const controller = new AbortController();
    controller.abort();

    await expect(endpoint.delete(new MockEntity(5, 'test'), controller.signal)).rejects.toThrow(/abort/i);
});
