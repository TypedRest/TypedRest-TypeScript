import { asyncLocalRequestContext, withRequestContext } from '.';
import { RequestContextHttpClient } from '../http';
import { EntryEndpoint } from '../endpoints';

beforeEach(() => {
    fetchMock.resetMocks();
});

test('concurrent calls keep their own context across await', async () => {
    const client = new EntryEndpoint('http://localhost/', undefined, undefined, undefined, new RequestContextHttpClient(asyncLocalRequestContext));
    fetchMock.mockResponse('');

    const call = (id: string, delay: number) => withRequestContext(
        { headers: { 'X-Request-Id': id } },
        async () => {
            await new Promise(resolve => setTimeout(resolve, delay));
            await client.readMeta();
        });
    await Promise.all([call('a', 10), call('b', 0)]);

    const sent = fetchMock.mock.calls.map(c => (c[1]!.headers as Headers).get('X-Request-Id'));
    expect(sent).toEqual(['b', 'a']);
});

test('no context outside withRequestContext', async () => {
    const client = new EntryEndpoint('http://localhost/', undefined, undefined, undefined, new RequestContextHttpClient(asyncLocalRequestContext));
    fetchMock.mockResponseOnce('');

    await withRequestContext({ headers: { 'X-Request-Id': '123' } }, () => Promise.resolve());
    await client.readMeta();

    expect((fetchMock.mock.calls[0][1]!.headers as Headers).has('X-Request-Id')).toBe(false);
});
