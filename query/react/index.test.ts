// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { keepPreviousData, QueryClientProvider, useMutation, useQuery } from '@tanstack/react-query';
import { EntryEndpoint } from 'typedrest/endpoints';
import { CollectionEndpoint } from 'typedrest/endpoints/generic';
import { HttpHeader, HttpStatusCode } from 'typedrest/http';
import { readQuery, setMutation, versionOf } from '../index';
import { createClientContext, useEditTracker } from './index';
import { createClient, MockEntity, requestHeader } from '../test/helpers';

class MyClient extends EntryEndpoint {
    readonly contacts = new CollectionEndpoint<MockEntity>(this, 'contacts');
}

const { ClientProvider, useClient } = createClientContext<MyClient>();

beforeEach(() => {
    fetchMock.resetMocks();
});

test('useClient', () => {
    const client = new MyClient('http://localhost/');
    const wrapper = ({ children }: { children?: ReactNode; }) => createElement(ClientProvider, { client }, children);

    const { result } = renderHook(() => useClient(), { wrapper });

    expect(result.current).toBe(client);
});

test('useClientWithoutProvider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => { });

    expect(() => renderHook(() => useClient())).toThrow(/ClientProvider/);
});

test('editForm', async () => {
    fetchMock.mockResponseOnce('{"id":5,"name":"test"}', { headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: '"v1"' } });
    fetchMock.mockResponseOnce('');
    const queryClient = createClient();
    let save: ((entity: MockEntity) => Promise<unknown>) | undefined;

    function Contact({ id }: { id: string; }) {
        // A new endpoint object on every render; the package shares one instance per URL
        const contact = useClient().contacts.get(id);
        const query = useQuery(readQuery(contact));
        const mutation = useMutation(setMutation(contact, { basedOn: versionOf(query.data) }));
        save = mutation.mutateAsync;
        return createElement('span', null, query.data?.name ?? 'loading');
    }

    render(createElement(QueryClientProvider, { client: queryClient },
        createElement(ClientProvider, { client: new MyClient('http://localhost/') },
            createElement(Contact, { id: '5' }))));

    expect(await screen.findByText('test')).toBeTruthy();
    await save!(new MockEntity(5, 'changed'));
    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
});

test('useEditTracker', async () => {
    fetchMock.mockResponseOnce('{"id":5,"name":"original"}', { headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: '"v1"' } });
    fetchMock.mockResponseOnce('{"id":5,"name":"theirs"}', { headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: '"v2"' } });
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.ETag]: '"v3"' } });
    fetchMock.mockResponseOnce(() => ({ status: HttpStatusCode.NotModified }));
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.ETag]: '"v4"' } });
    const queryClient = createClient();
    const client = new MyClient('http://localhost/');
    const wrapper = ({ children }: { children?: ReactNode; }) => createElement(QueryClientProvider, { client: queryClient }, children);

    const { result } = renderHook(() => {
        const contact = client.contacts.get('5');
        const query = useQuery(readQuery(contact));
        const edit = useEditTracker(contact, query.data);
        return { query, edit, save: useMutation(setMutation(contact, { edit })) };
    }, { wrapper });

    await waitFor(() => expect(result.current.edit?.basedOn?.eTag).toBe('"v1"'));
    // Someone else changes the contact while the form is open
    await act(() => result.current.query.refetch());
    await waitFor(() => expect(result.current.query.data?.name).toBe('theirs'));
    expect(result.current.edit?.basedOn?.eTag).toBe('"v1"');

    // Saves twice; the first save refetches the query in between
    await act(() => result.current.save.mutateAsync(new MockEntity(5, 'mine')));
    await act(() => result.current.save.mutateAsync(new MockEntity(5, 'again')));

    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v1"');
    expect(requestHeader(4, HttpHeader.IfMatch)).toBe('"v3"');
});

test('useEditTrackerStartsOverForOtherEndpoint', async () => {
    fetchMock.mockResponseOnce('{"id":5,"name":"five"}', { headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: '"v5"' } });
    fetchMock.mockResponseOnce('{"id":6,"name":"six"}', { headers: { [HttpHeader.ContentType]: 'application/json', [HttpHeader.ETag]: '"v6"' } });
    const queryClient = createClient();
    const client = new MyClient('http://localhost/');
    const wrapper = ({ children }: { children?: ReactNode; }) => createElement(QueryClientProvider, { client: queryClient }, children);

    const { result, rerender } = renderHook(({ id }) => {
        const contact = client.contacts.get(id);
        // Keeps showing the previous contact while the next one loads
        const query = useQuery({ ...readQuery(contact), placeholderData: keepPreviousData });
        return useEditTracker(contact, query.data);
    }, { wrapper, initialProps: { id: '5' } });

    await waitFor(() => expect(result.current?.basedOn?.eTag).toBe('"v5"'));
    rerender({ id: '6' });
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current?.basedOn?.eTag).toBe('"v6"'));
    expect(result.current?.uri).toBe('http://localhost/contacts/6');
});
