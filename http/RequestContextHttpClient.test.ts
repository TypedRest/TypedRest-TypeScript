import { FixedRequestContextStorage, HttpHeader, RequestContext, RequestContextHttpClient, RequestContextStorage } from '.';
import { EntryEndpoint } from '../endpoints';
import { ElementEndpoint } from '../endpoints/generic';

class MockEntity {
    constructor(public id: number, public name: string) { }
}

class MutableStorage implements RequestContextStorage {
    current: RequestContext | undefined;
}

const json = { headers: { [HttpHeader.ContentType]: 'application/json' } };

let storage: MutableStorage;
let client: EntryEndpoint;
let endpoint: ElementEndpoint<MockEntity>;

beforeEach(() => {
    fetchMock.resetMocks();
    storage = new MutableStorage();
    client = new EntryEndpoint('http://localhost/', undefined, undefined, undefined, new RequestContextHttpClient(storage));
    endpoint = new ElementEndpoint<MockEntity>(client, 'endpoint');
});

function sentHeaders(call = 0): Headers {
    return fetchMock.mock.calls[call][1]!.headers as Headers;
}

test('headers', async () => {
    storage.current = { headers: { 'X-Request-Id': '123' } };
    fetchMock.mockResponseOnce('{"id":5,"name":"test"}', json);

    await endpoint.read();

    expect(sentHeaders().get('X-Request-Id')).toBe('123');
});

test('headers replace defaults', async () => {
    client.httpClient.defaultHeaders.set('X-Tenant', 'default');
    storage.current = { headers: { 'X-Tenant': 'custom' } };
    fetchMock.mockResponseOnce('{"id":5,"name":"test"}', json);

    await endpoint.read();

    expect(sentHeaders().get('X-Tenant')).toBe('custom');
});

test('no context', async () => {
    fetchMock.mockResponseOnce('{"id":5,"name":"test"}', json);

    await endpoint.read();

    expect(sentHeaders().has('X-Request-Id')).toBe(false);
});

test('fixed context', async () => {
    client = new EntryEndpoint('http://localhost/', undefined, undefined, undefined,
        new RequestContextHttpClient(new FixedRequestContextStorage({ headers: { 'X-Request-Id': '123' } })));
    fetchMock.mockResponseOnce('{"id":5,"name":"test"}', json);

    await new ElementEndpoint<MockEntity>(client, 'endpoint').read();

    expect(sentHeaders().get('X-Request-Id')).toBe('123');
});

