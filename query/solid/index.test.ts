// @vitest-environment jsdom
import { createRoot } from 'solid-js';
import { QueryClient, useQuery } from '@tanstack/solid-query';
import { EntryEndpoint } from 'typedrest/endpoints';
import { ElementEndpoint } from 'typedrest/endpoints/generic';
import { HttpHeader } from 'typedrest/http';
import { readQuery, setMutation, versionOf as versionOfRaw } from '../index';
import { MockEntity, mutate, requestHeader } from '../test/helpers';
import { versionOf } from './index';

test('versionOfSolidQueryData', async () => {
    fetchMock.mockResponseOnce('{"id":5,"name":"original"}', { headers: { [HttpHeader.ETag]: '"v1"' } });
    fetchMock.mockResponseOnce('{"id":5,"name":"newer"}', { headers: { [HttpHeader.ETag]: '"v2"' } });
    fetchMock.mockResponseOnce('');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const endpoint = new ElementEndpoint<MockEntity>(new EntryEndpoint('http://localhost/'), 'contact');
    let dispose!: () => void;
    const query = createRoot(cleanup => {
        dispose = cleanup;
        return useQuery(() => readQuery(endpoint), () => client);
    });

    expect(versionOf(undefined)).toBeUndefined();
    expect(versionOf({})).toBeUndefined();
    await vi.waitFor(() => expect(query.data).toBeDefined());
    expect(versionOfRaw(query.data)).toBeUndefined();
    const basedOn = versionOf(query.data);
    expect(basedOn?.eTag).toBe('"v1"');
    await client.fetchQuery({ ...readQuery(endpoint), staleTime: 0 });
    expect(versionOfRaw(client.getQueryData(readQuery(endpoint).queryKey))?.eTag).toBe('"v2"');
    dispose();
    await mutate(client, setMutation(endpoint, { basedOn }), new MockEntity(5, 'mine'));
    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v1"');
});
