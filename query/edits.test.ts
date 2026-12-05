import { QueryObserver } from '@tanstack/query-core';
import { EntryEndpoint } from 'typedrest/endpoints';
import { CollectionEndpoint } from 'typedrest/endpoints/generic';
import { HttpHeader, HttpStatusCode } from 'typedrest/http';
import { ConcurrencyError } from 'typedrest/errors';
import { deleteMutation, readAllQuery, readQuery, setAllMutation, setMutation, trackEdit } from './index';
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

test('editAdvancesToRefetchedVersion', async () => {
    mockEntity('{"id":5,"name":"original"}', '"v1"');
    fetchMock.mockResponseOnce('');
    mockEntity('{"id":5,"name":"saved"}', '"v2"');
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    const observer = new QueryObserver(client, readQuery(contact));
    const unsubscribe = observer.subscribe(() => { });
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBeDefined());
    const edit = trackEdit(contact, observer.getCurrentResult().data)!;

    // The server sends no ETag for the save, but the active query refetches it
    await mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'saved'));
    await mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'again'));

    expect(requestHeader(1, HttpHeader.IfMatch)).toBe('"v1"');
    expect(requestHeader(3, HttpHeader.IfMatch)).toBe('"v2"');
    unsubscribe();
});

test('editWithoutSavedVersionSendsNoPrecondition', async () => {
    mockEntity('{"id":5,"name":"original"}', '"v1"');
    fetchMock.mockResponseOnce('');
    fetchMock.mockResponseOnce('');
    const client = createClient();
    const contact = contacts.get('5');
    const edit = trackEdit(contact, await client.fetchQuery(readQuery(contact)))!;

    // No ETag for the save and no active query, so the version after the save is unknown
    await mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'first'));
    await mutate(client, setMutation(contact, { edit }), new MockEntity(5, 'second'));

    expect(edit.basedOn).toBeUndefined();
    expect(requestHeader(2, HttpHeader.IfMatch)).toBeNull();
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
