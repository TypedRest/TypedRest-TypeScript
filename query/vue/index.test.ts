import { effectScope, isProxy, shallowRef } from 'vue';
import { QueryClient, useQuery } from '@tanstack/vue-query';
import { EntryEndpoint } from 'typedrest/endpoints';
import { ElementEndpoint } from 'typedrest/endpoints/generic';
import { HttpHeader } from 'typedrest/http';
import { readQuery, setMutation, versionOf as versionOfRaw } from '../index';
import { MockEntity, mutate, requestHeader } from '../test/helpers';
import { useEditTracker, versionOf } from './index';

test('versionOfVueQueryData', async () => {
    fetchMock.mockResponseOnce('{"id":5,"name":"original"}', { headers: { [HttpHeader.ETag]: '"v1"' } });
    fetchMock.mockResponseOnce('{"id":5,"name":"newer"}', { headers: { [HttpHeader.ETag]: '"v2"' } });
    fetchMock.mockResponseOnce('');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const endpoint = new ElementEndpoint<MockEntity>(new EntryEndpoint('http://localhost/'), 'contact');
    const scope = effectScope();
    const query = scope.run(() => useQuery(readQuery(endpoint), client))!;

    expect(versionOf(undefined)).toBeUndefined();
    expect(versionOf({})).toBeUndefined();
    await vi.waitFor(() => expect(query.data.value).toBeDefined());
    expect(isProxy(query.data.value)).toBe(true);
    expect(versionOfRaw(query.data.value)).toBeUndefined();
    const basedOn = versionOf(query.data.value);
    expect(basedOn?.eTag).toBe('"v1"');
    await query.refetch();
    expect(versionOf(query.data.value)?.eTag).toBe('"v2"');
    scope.stop();
    await mutate(client, setMutation(endpoint, { basedOn }), new MockEntity(5, 'mine'));
    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v1"');
});

test('useEditTracker', async () => {
    fetchMock.mockResponseOnce('{"id":5,"name":"original"}', { headers: { [HttpHeader.ETag]: '"v1"' } });
    fetchMock.mockResponseOnce('{"id":5,"name":"newer"}', { headers: { [HttpHeader.ETag]: '"v2"' } });
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.ETag]: '"v3"' } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const endpoint = new ElementEndpoint<MockEntity>(new EntryEndpoint('http://localhost/'), 'contact');
    const scope = effectScope();
    const { query, edit } = scope.run(() => {
        const query = useQuery(readQuery(endpoint), client);
        return { query, edit: useEditTracker(() => endpoint, () => query.data.value) };
    })!;

    expect(edit.value).toBeUndefined();
    await vi.waitFor(() => expect(edit.value?.basedOn?.eTag).toBe('"v1"'));
    const tracker = edit.value!;
    await query.refetch();
    expect(edit.value).toBe(tracker);
    await mutate(client, setMutation(endpoint, { edit: edit.value }), new MockEntity(5, 'mine'));
    scope.stop();

    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v1"');
    expect(tracker.basedOn?.eTag).toBe('"v3"');
});

test('useEditTrackerFollowsChangesImmediately', () => {
    const entry = new EntryEndpoint('http://localhost/');
    const endpoint = shallowRef(new ElementEndpoint<MockEntity>(entry, 'contacts/5'));
    const data = shallowRef<MockEntity>();
    const scope = effectScope();
    const edit = scope.run(() => useEditTracker(() => endpoint.value, () => data.value))!;

    // Without waiting for Vue to flush effects
    data.value = new MockEntity(5, 'five');
    expect(edit.value?.uri).toBe('http://localhost/contacts/5');
    endpoint.value = new ElementEndpoint<MockEntity>(entry, 'contacts/6');
    data.value = new MockEntity(6, 'six');
    expect(edit.value?.uri).toBe('http://localhost/contacts/6');
    scope.stop();
});

test('useEditTrackerCapturesVersionBeforeFirstUse', async () => {
    fetchMock.mockResponseOnce('{"id":5,"name":"original"}', { headers: { [HttpHeader.ETag]: '"v1"' } });
    fetchMock.mockResponseOnce('{"id":5,"name":"newer"}', { headers: { [HttpHeader.ETag]: '"v2"' } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const endpoint = new ElementEndpoint<MockEntity>(new EntryEndpoint('http://localhost/'), 'contact');
    const scope = effectScope();
    const { query, edit } = scope.run(() => {
        const query = useQuery(readQuery(endpoint), client);
        return { query, edit: useEditTracker(() => endpoint, () => query.data.value) };
    })!;

    await vi.waitFor(() => expect(query.data.value?.name).toBe('original'));
    await query.refetch();
    await vi.waitFor(() => expect(query.data.value?.name).toBe('newer'));

    // Only read now, e.g. in a submit handler
    expect(edit.value?.basedOn?.eTag).toBe('"v1"');
    scope.stop();
});
