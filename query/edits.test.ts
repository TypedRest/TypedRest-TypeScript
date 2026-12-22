import { QueryObserver } from '@tanstack/query-core';
import { EntryEndpoint } from 'typedrest/endpoints';
import { CollectionEndpoint } from 'typedrest/endpoints/generic';
import { HttpHeader, HttpStatusCode } from 'typedrest/http';
import { ConcurrencyError } from 'typedrest/errors';
import { deleteMutation, endpointFor, readAllQuery, readQuery, setAllMutation, setMutation, trackEdit, versionOf } from './index';
import { createClient, MockEntity, mutate, requestHeader } from './test/helpers';

let contacts: CollectionEndpoint<MockEntity>;

beforeEach(() => {
    fetchMock.resetMocks();
    contacts = new CollectionEndpoint<MockEntity>(new EntryEndpoint('http://localhost/'), 'contacts');
});

function mockEntity(body: string, eTag?: string) {
    fetchMock.mockResponseOnce(body, { headers: { [HttpHeader.ContentType]: 'application/json', ...(eTag ? { [HttpHeader.ETag]: eTag } : {}) } });
}

test('trackEditStartsWithVersionOfData', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    const client = createClient();
    const contact = contacts.get('5');

    const edit = trackEdit(contact, await client.fetchQuery(readQuery(contact)));

    expect(edit?.uri).toBe(contact.uri.href);
    expect(edit?.basedOn?.eTag).toBe('"v1"');
});

test('trackEditKeepsPreviousForSameEndpoint', () => {
    const previous = { uri: contacts.get('5').uri.href, basedOn: undefined };

    // A new endpoint object for the same URL, e.g. from another render, and newer data
    expect(trackEdit(contacts.get('5'), new MockEntity(5, 'newer'), previous)).toBe(previous);
});

test('trackEditStartsOverForOtherEndpoint', () => {
    const previous = { uri: contacts.get('5').uri.href, basedOn: undefined };

    const edit = trackEdit(contacts.get('6'), new MockEntity(6, 'other'), previous);

    expect(edit).not.toBe(previous);
    expect(edit?.uri).toBe(contacts.get('6').uri.href);
});

test('trackEditWaitsForData', () => {
    expect(trackEdit(contacts.get('5'), undefined)).toBeUndefined();
});

test('trackEditIgnoresDataOfOtherEndpoint', async () => {
    mockEntity('{"id":5,"name":"test"}', '"v1"');
    const client = createClient();
    const data = await client.fetchQuery(readQuery(contacts.get('5')));

    // e.g. placeholder data kept from the previously shown element
    expect(trackEdit(contacts.get('6'), data)).toBeUndefined();
});

test('editKeepsVersionAcrossRefetch', async () => {
    mockEntity('{"id":5,"name":"original"}', '"v1"');
    mockEntity('{"id":5,"name":"theirs"}', '"v2"');
    fetchMock.mockResponseOnce('', { status: HttpStatusCode.PreconditionFailed });
    const client = createClient();
    const contact = contacts.get('5');
    const edit = trackEdit(contact, await client.fetchQuery(readQuery(contact)))!;

    // Someone else changes the contact while the form is open
    const newer = await client.fetchQuery({ ...readQuery(contact), staleTime: 0 });
    expect(trackEdit(contact, newer, edit)).toBe(edit);
    await expect(mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'mine'))).rejects.toBeInstanceOf(ConcurrencyError);

    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v1"');
    expect(edit.basedOn?.eTag).toBe('"v1"');
});

test.each<{ server: string; original: Record<string, string>; newer: Record<string, string>; precondition: HttpHeader; expected: string; }>([
    {
        server: 'no-store',
        original: { [HttpHeader.ETag]: '"v1"', [HttpHeader.CacheControl]: 'no-store' },
        newer: { [HttpHeader.ETag]: '"v2"', [HttpHeader.CacheControl]: 'no-store' },
        precondition: HttpHeader.IfMatch,
        expected: '"v1"'
    },
    {
        server: 'Last-Modified',
        original: { [HttpHeader.LastModified]: 'Wed, 21 Oct 2015 00:00:00 GMT' },
        newer: { [HttpHeader.LastModified]: 'Thu, 22 Oct 2015 00:00:00 GMT' },
        precondition: HttpHeader.IfUnmodifiedSince,
        expected: 'Wed, 21 Oct 2015 00:00:00 GMT'
    }
])('editSendsVersionTheFormOpenedWith ($server)', async ({ original, newer, precondition, expected }) => {
    fetchMock.mockResponseOnce('{"id":5,"name":"original"}', { headers: original });
    fetchMock.mockResponseOnce('{"id":5,"name":"theirs"}', { headers: newer });
    fetchMock.mockResponse('', { status: HttpStatusCode.PreconditionFailed });
    const client = createClient();
    const contact = contacts.get('5');
    const edit = trackEdit(contact, await client.fetchQuery(readQuery(contact)))!;

    // Someone else changes the contact while the form is open
    trackEdit(contact, await client.fetchQuery({ ...readQuery(contact), staleTime: 0 }), edit);
    // The user clicks "Save" twice
    for (const index of [2, 3]) {
        await expect(mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'mine'))).rejects.toBeInstanceOf(ConcurrencyError);
        expect(requestHeader(index, precondition)).toBe(expected);
    }
});

test.each(['mutation', 'endpoint'])('noStoreReadDuringSetRecordsNoVersion (set through %s)', async setThrough => {
    const noStore = (eTag: string) => ({ headers: { [HttpHeader.ETag]: eTag, [HttpHeader.CacheControl]: 'no-store' } });
    fetchMock.mockResponseOnce('{"id":5,"name":"original"}', noStore('"v1"'));
    let respond!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { respond = resolve; }));
    let respondToRead!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { respondToRead = resolve; }));
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    const mine = new MockEntity(5, 'mine');
    const write = setThrough === 'mutation' ? mutate(client, setMutation(contact, { invalidate: false }), mine) : endpointFor(client, contact).set(mine);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const read = client.fetchQuery({ ...readQuery(contact), staleTime: 0 });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    respond(new Response('', noStore('"v3"')));
    await write;
    respondToRead(new Response('{"id":5,"name":"theirs"}', noStore('"v2"')));

    // The endpoint holds the version from the write, and there is no content to tell that it does not describe the data that was read
    const data = await read;
    expect(data).toEqual(new MockEntity(5, 'theirs'));
    expect(versionOf(data)).toBeUndefined();
});

test('editAdvancesToSavedETag', async () => {
    mockEntity('{"id":5,"name":"original"}', '"v1"');
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.ETag]: '"v2"' } });
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.ETag]: '"v3"' } });
    const client = createClient();
    const contact = contacts.get('5');
    const edit = trackEdit(contact, await client.fetchQuery(readQuery(contact)))!;

    await mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'first'));
    await mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'second'));

    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v2"');
    expect(edit.basedOn?.eTag).toBe('"v3"');
});

test('editIgnoresRefetchedVersion', async () => {
    mockEntity('{"id":5,"name":"original"}', '"v1"');
    fetchMock.mockResponseOnce('');
    mockEntity('{"id":5,"name":"theirs"}', '"v3"');
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    const observer = new QueryObserver(client, readQuery(contact));
    const unsubscribe = observer.subscribe(() => { });
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBeDefined());
    const edit = trackEdit(contact, observer.getCurrentResult().data)!;

    // The server sends no ETag for the save, and someone else changes the contact before the active query refetches it
    await mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'saved'));
    expect(versionOf(observer.getCurrentResult().data)?.eTag).toBe('"v3"');
    expect(trackEdit(contact, observer.getCurrentResult().data, edit)).toBe(edit);
    expect(edit.basedOn).toBeUndefined();
    await mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'again'));

    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
    expect(requestHeader(3, HttpHeader.IfMatch)).toBeNull();
    unsubscribe();
});

test('editWithoutSavedVersionSendsNoPrecondition', async () => {
    mockEntity('{"id":5,"name":"original"}', '"v1"');
    fetchMock.mockResponseOnce('');
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    const edit = trackEdit(contact, await client.fetchQuery(readQuery(contact)))!;

    // No ETag for the save, so the version after the save is unknown
    await mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'first'));
    await mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'second'));

    expect(edit.basedOn).toBeUndefined();
    expect(requestHeader(2, HttpHeader.IfMatch)).toBeNull();
});

test('editKeepsVersionAfterOverlappingSaves', async () => {
    mockEntity('{"id":5,"name":"original"}', '"v1"');
    const responses: ((response: Response) => void)[] = [];
    for (let i = 0; i < 2; i++) fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { responses.push(resolve); }));
    fetchMock.mockResponse('', { status: HttpStatusCode.PreconditionFailed });
    const client = createClient();
    const contact = contacts.get('5');
    const edit = trackEdit(contact, await client.fetchQuery(readQuery(contact)))!;

    const first = mutate(client, setMutation(contact, { edit, invalidate: false }), new MockEntity(5, 'first'));
    const second = mutate(client, setMutation(contact, { edit, invalidate: false }), new MockEntity(5, 'second')).catch(e => e);
    await vi.waitFor(() => expect(responses).toHaveLength(2));
    responses[0](new Response('', { headers: { [HttpHeader.ETag]: '"v2"' } }));
    await first;
    responses[1](new Response('', { status: HttpStatusCode.PreconditionFailed }));
    expect(await second).toBeInstanceOf(ConcurrencyError);

    // TypedRest does not provide the ETag of an overlapping write. A rejected save is better than a silent overwrite.
    expect(edit.basedOn?.eTag).toBe('"v1"');
});

test('editKeepsVersionAfterDelete', async () => {
    mockEntity('{"id":5,"name":"original"}', '"v1"');
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    const edit = trackEdit(contact, await client.fetchQuery(readQuery(contact)))!;

    await mutate(client, deleteMutation(contact, { edit }), undefined);

    // A later save must not bring the contact back
    expect(edit.basedOn?.eTag).toBe('"v1"');
});

test('editUndefinedUsesLatestVersion', async () => {
    mockEntity('{"id":5,"name":"original"}', '"v1"');
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    await client.fetchQuery(readQuery(contact));

    await mutate(client, setMutation(contact, { edit: undefined }), new MockEntity(5, 'mine'));

    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
});

test('editForOtherEndpointThrows', async () => {
    const edit = { uri: contacts.get('6').uri.href, basedOn: undefined };

    await expect(mutate(createClient(), setMutation(contacts.get('5'), { edit }), new MockEntity(5, 'mine'))).rejects.toThrow(/contacts\/6/);
    expect(fetchMock).not.toHaveBeenCalled();
});

test('editAndBasedOnThrows', async () => {
    const edit = { uri: contacts.get('5').uri.href, basedOn: undefined };

    await expect(mutate(createClient(), setMutation(contacts.get('5'), { edit, basedOn: undefined }), new MockEntity(5, 'mine'))).rejects.toThrow(/either/);
    expect(fetchMock).not.toHaveBeenCalled();
});

test('editDelete', async () => {
    mockEntity('{"id":5,"name":"original"}', '"v1"');
    mockEntity('{"id":5,"name":"theirs"}', '"v2"');
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    const edit = trackEdit(contact, await client.fetchQuery(readQuery(contact)))!;
    await client.fetchQuery({ ...readQuery(contact), staleTime: 0 });

    await mutate(client, deleteMutation(contact, { edit }), undefined);

    expect(requestHeader(2, HttpHeader.IfMatch)).toBe('"v1"');
});

test('editSetAllAdvancesToSavedETag', async () => {
    mockEntity('[{"id":5,"name":"original"}]', '"v1"');
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.ETag]: '"v2"' } });
    const client = createClient();
    const edit = trackEdit(contacts, await client.fetchQuery(readAllQuery(contacts)))!;

    await mutate(client, setAllMutation(contacts, { edit }), [new MockEntity(5, 'mine')]);

    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
    expect(edit.basedOn?.eTag).toBe('"v2"');
});

test('trackEditIgnoresVersionlessDataOfOtherEndpoint', async () => {
    mockEntity('{"id":5,"name":"five"}');
    mockEntity('{"id":5,"name":"five"}');
    mockEntity('{"id":6,"name":"six"}', '"v6"');
    const client = createClient();
    await client.fetchQuery(readQuery(contacts.get('5')));
    const placeholder = await client.fetchQuery({ ...readQuery(contacts.get('5')), staleTime: 0 });

    const edit = trackEdit(contacts.get('6'), placeholder);
    expect(edit).toBeUndefined();
    expect(trackEdit(contacts.get('5'), placeholder)).toBeDefined();

    const data = await client.fetchQuery(readQuery(contacts.get('6')));
    expect(trackEdit(contacts.get('6'), data, edit)?.basedOn?.eTag).toBe('"v6"');
});

test('editFromPlaceholderDataCanBeSaved', async () => {
    mockEntity('{"id":5,"name":"full"}', '"v1"');
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');

    // E.g. a list row that lacks some fields
    const edit = trackEdit(contact, { id: 5 })!;
    trackEdit(contact, await client.fetchQuery(readQuery(contact)), edit);
    expect(edit.basedOn).toBeUndefined();

    await mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'mine'));
    expect(requestHeader(1, HttpHeader.IfMatch)).toBeNull();
});

test('editFromUnversionedDataAdoptsVersionOfEqualData', async () => {
    mockEntity('{"id":5,"name":"same"}', '"v1"');
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    const key = readQuery(contact).queryKey;
    // E.g. restored from server-side rendering
    client.setQueryData(key, { id: 5, name: 'same' });
    const edit = trackEdit(contact, client.getQueryData(key))!;

    // The query keeps the same object, so components do not call trackEdit() again
    await client.fetchQuery({ ...readQuery(contact), staleTime: 0 });
    await mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'mine'));

    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
});

test('editAdvancesBeforeOtherQueriesRefetch', async () => {
    let finishRefetch!: (response: Response) => void;
    fetchMock.mockResponseOnce('[]');
    mockEntity('{"id":5,"name":"original"}', '"v1"');
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.ETag]: '"v2"' } });
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { finishRefetch = resolve; }));
    fetchMock.mockResponseOnce('', { headers: { [HttpHeader.ETag]: '"v3"' } });
    fetchMock.mockResponse('[]');
    const client = createClient();
    const contact = contacts.get('5');
    const list = new QueryObserver(client, readAllQuery(contacts));
    const unsubscribe = list.subscribe(() => { });
    await vi.waitFor(() => expect(list.getCurrentResult().data).toBeDefined());
    const edit = trackEdit(contact, await client.fetchQuery(readQuery(contact)))!;

    const first = mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'first'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    const second = mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'second'));
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(4));
    finishRefetch(new Response('[]'));
    await Promise.all([first, second]);

    expect(requestHeader(4, HttpHeader.IfMatch)).toBe('"v2"');
    expect(edit.basedOn?.eTag).toBe('"v3"');
    unsubscribe();
});
