// Compile-time checks for the TanStack adapters that ship as ESM only, and that entity types flow through.
// This file is type-checked by `npm run typecheck` with `moduleResolution: bundler` (see tsconfig.adapters.json) but never executed.
import { expectTypeOf } from 'vitest';
import * as vue from '@tanstack/vue-query';
import * as svelte from '@tanstack/svelte-query';
import { computed, ref } from 'vue';
import { EntryEndpoint } from 'typedrest/endpoints';
import { CollectionEndpoint, ElementEndpoint, type PartialResponse } from 'typedrest/endpoints/generic';
import { ActionEndpoint, FunctionEndpoint } from 'typedrest/endpoints/rpc';
import { StreamingEndpoint } from 'typedrest/endpoints/reactive';
import {
    createMutation, deleteMutation, invokeMutation, mergeMutation, readAllQuery, readQuery, readRangeInfiniteQuery, setMutation,
    streamQuery, updateMutation
} from '../index';
import { useEditTracker } from '../vue';

interface Contact { id: string; name: string; }

class MyClient extends EntryEndpoint {
    readonly contacts = new CollectionEndpoint<Contact>(this, 'contacts');
    readonly events = new StreamingEndpoint<Contact>(this, 'events');
    readonly reindex = new ActionEndpoint(this, 'reindex');
    readonly lookup = new FunctionEndpoint<Contact, Contact[]>(this, 'lookup');
}

declare const client: MyClient;
const contact = client.contacts.get('5');

export function vueQueries() {
    expectTypeOf(vue.useQuery(readQuery(contact)).data.value).toEqualTypeOf<Contact | undefined>();
    expectTypeOf(vue.useQuery(readAllQuery(client.contacts)).data.value).toEqualTypeOf<Contact[] | undefined>();
    expectTypeOf(vue.useQuery(streamQuery(client.events)).data.value).toEqualTypeOf<Contact[] | undefined>();
    expectTypeOf(vue.useQuery({ ...readQuery(contact), select: (c: Contact) => c.name }).data.value).toEqualTypeOf<string | undefined>();
    expectTypeOf(vue.useInfiniteQuery(readRangeInfiniteQuery(client.contacts, 20)).data.value?.pages).toEqualTypeOf<PartialResponse<Contact>[] | undefined>();

    // Reactive options, so the query follows changes to id
    const id = ref('5');
    expectTypeOf(vue.useQuery(computed(() => readQuery(client.contacts.get(id.value)))).data.value).toEqualTypeOf<Contact | undefined>();

    expectTypeOf(vue.useQueryClient().getQueryData(readQuery(contact).queryKey)).toEqualTypeOf<Contact | undefined>();
}

export function vueMutations() {
    const set = vue.useMutation(setMutation(contact));
    expectTypeOf(set.mutate).parameter(0).toEqualTypeOf<Contact>();
    expectTypeOf(set.data.value).toEqualTypeOf<Contact | undefined>();

    const merge = vue.useMutation(mergeMutation(contact));
    expectTypeOf(merge.mutate).parameter(0).toEqualTypeOf<Partial<Contact>>();
    expectTypeOf(merge.data.value).toEqualTypeOf<Contact | undefined>();

    const update = vue.useMutation(updateMutation(contact));
    expectTypeOf(update.mutate).parameter(0).toEqualTypeOf<(entity: Contact) => void>();
    expectTypeOf(update.data.value).toEqualTypeOf<Contact | undefined>();

    const lookup = vue.useMutation(invokeMutation(client.lookup));
    expectTypeOf(lookup.mutate).parameter(0).toEqualTypeOf<Contact>();
    expectTypeOf(lookup.data.value).toEqualTypeOf<Contact[] | undefined>();

    vue.useMutation(deleteMutation(contact)).mutate();
    vue.useMutation(invokeMutation(client.reindex)).mutate();
    expectTypeOf(vue.useMutation(createMutation(client.contacts)).data.value).toEqualTypeOf<ElementEndpoint<Contact> | undefined>();

    // Spreading to add callbacks
    vue.useMutation({ ...setMutation(contact), onSuccess: (data: Contact | undefined) => data?.name });
}

export function vueEditForm() {
    const id = ref('5');
    const element = computed(() => client.contacts.get(id.value));
    const query = vue.useQuery(computed(() => readQuery(element.value)));
    const edit = useEditTracker(() => element.value, () => query.data.value);
    const save = vue.useMutation(() => setMutation(element.value, { edit: edit.value }));
    expectTypeOf(save.mutate).parameter(0).toEqualTypeOf<Contact>();
}

export function svelteQueries(id: string) {
    expectTypeOf(svelte.createQuery(() => readQuery(contact)).data).toEqualTypeOf<Contact | undefined>();
    expectTypeOf(svelte.createQuery(() => readAllQuery(client.contacts)).data).toEqualTypeOf<Contact[] | undefined>();
    expectTypeOf(svelte.createQuery(() => streamQuery(client.events)).data).toEqualTypeOf<Contact[] | undefined>();
    expectTypeOf(svelte.createQuery(() => ({ ...readQuery(contact), select: (c: Contact) => c.name })).data).toEqualTypeOf<string | undefined>();
    expectTypeOf(svelte.createInfiniteQuery(() => readRangeInfiniteQuery(client.contacts, 20)).data?.pages).toEqualTypeOf<PartialResponse<Contact>[] | undefined>();

    // The function tracks state such as id used inside it
    expectTypeOf(svelte.createQuery(() => readQuery(client.contacts.get(id))).data).toEqualTypeOf<Contact | undefined>();

    expectTypeOf(svelte.useQueryClient().getQueryData(readQuery(contact).queryKey)).toEqualTypeOf<Contact | undefined>();
}

export function svelteMutations() {
    const set = svelte.createMutation(() => setMutation(contact));
    expectTypeOf(set.mutate).parameter(0).toEqualTypeOf<Contact>();
    expectTypeOf(set.data).toEqualTypeOf<Contact | undefined>();

    const merge = svelte.createMutation(() => mergeMutation(contact));
    expectTypeOf(merge.mutate).parameter(0).toEqualTypeOf<Partial<Contact>>();
    expectTypeOf(merge.data).toEqualTypeOf<Contact | undefined>();

    const update = svelte.createMutation(() => updateMutation(contact));
    expectTypeOf(update.mutate).parameter(0).toEqualTypeOf<(entity: Contact) => void>();
    expectTypeOf(update.data).toEqualTypeOf<Contact | undefined>();

    const lookup = svelte.createMutation(() => invokeMutation(client.lookup));
    expectTypeOf(lookup.mutate).parameter(0).toEqualTypeOf<Contact>();
    expectTypeOf(lookup.data).toEqualTypeOf<Contact[] | undefined>();

    svelte.createMutation(() => deleteMutation(contact)).mutate();
    svelte.createMutation(() => invokeMutation(client.reindex)).mutate();
    expectTypeOf(svelte.createMutation(() => createMutation(client.contacts)).data).toEqualTypeOf<ElementEndpoint<Contact> | undefined>();

    // Spreading to add callbacks
    svelte.createMutation(() => ({ ...setMutation(contact), onSuccess: (data: Contact | undefined) => data?.name }));
}
