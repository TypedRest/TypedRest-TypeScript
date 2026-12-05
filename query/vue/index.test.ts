import { effectScope, isProxy } from 'vue';
import { QueryClient, useQuery } from '@tanstack/vue-query';
import { EntryEndpoint } from 'typedrest/endpoints';
import { ElementEndpoint } from 'typedrest/endpoints/generic';
import { HttpHeader } from 'typedrest/http';
import { readQuery, setMutation, versionOf as versionOfRaw } from '../index';
import { MockEntity, mutate, requestHeader } from '../test/helpers';
import { versionOf } from './index';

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
