import { DelegatingHttpClient, HttpHeader, HttpMethod } from '.';
import { EntryEndpoint } from '../endpoints';

beforeEach(() => {
    fetchMock.resetMocks();
});

class HeaderAddingHttpClient extends DelegatingHttpClient {
    override send(uri: URL, method: HttpMethod, signal?: AbortSignal, headers?: RequestInit["headers"], body?: RequestInit["body"]) {
        const merged = new Headers(headers);
        merged.set('X-Custom', 'value');
        return super.send(uri, method, signal, merged, body);
    }
}

test('keeps default headers', async () => {
    const client = new EntryEndpoint('http://localhost/', undefined, undefined, undefined, new HeaderAddingHttpClient());
    client.httpClient.defaultHeaders.set('X-Api-Key', 'secret');
    fetchMock.mockResponseOnce('');

    await client.readMeta();

    const headers = fetchMock.mock.calls[0][1]!.headers as Headers;
    expect(headers.get(HttpHeader.Accept)).toBe('application/json');
    expect(headers.get('X-Api-Key')).toBe('secret');
    expect(headers.get('X-Custom')).toBe('value');
});
