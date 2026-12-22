// @vitest-environment jsdom
import { createRoot, createSignal } from 'solid-js';
import { createStore } from 'solid-js/store';
import { QueryClient, useQuery } from '@tanstack/solid-query';
import { EntryEndpoint } from 'typedrest/endpoints';
import { ElementEndpoint } from 'typedrest/endpoints/generic';
import { HttpHeader } from 'typedrest/http';
import { readQuery, setMutation, versionOf as versionOfRaw } from '../index';
import { MockEntity, mutate, requestHeader } from '../test/helpers';
import { createEditTracker, versionOf } from './index';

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

test('createEditTracker', async () => {
    fetchMock.mockResponseOnce('{"id":5,"name":"original"}', { headers: { [HttpHeader.ETag]: '"v1"' } });
    fetchMock.mockResponseOnce('{"id":5,"name":"newer"}', { headers: { [HttpHeader.ETag]: '"v2"' } });
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.ETag]: '"v3"' } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const endpoint = new ElementEndpoint<MockEntity>(new EntryEndpoint('http://localhost/'), 'contact');
    // Query data as Solid exposes it: wrapped in a store proxy, in a signal that changes on refetch
    const [data, setData] = createSignal<MockEntity | undefined>();
    const show = (raw: MockEntity) => setData(() => createStore(raw)[0]);
    let dispose!: () => void;
    const edit = createRoot(cleanup => {
        dispose = cleanup;
        return createEditTracker(() => endpoint, data);
    });

    expect(edit()).toBeUndefined();
    show(await client.fetchQuery(readQuery(endpoint)));
    expect(edit()?.basedOn?.eTag).toBe('"v1"');
    const tracker = edit()!;
    show(await client.fetchQuery({ ...readQuery(endpoint), staleTime: 0 }));
    expect(data()?.name).toBe('newer');
    expect(edit()).toBe(tracker);
    await mutate(client, setMutation(endpoint, { edit: edit() }), new MockEntity(5, 'mine'));
    dispose();

    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v1"');
    expect(tracker.basedOn?.eTag).toBe('"v3"');
});
