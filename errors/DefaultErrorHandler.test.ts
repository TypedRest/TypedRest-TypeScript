import { DefaultErrorHandler, ConcurrencyError, HttpError } from '.';
import { HttpHeader, HttpStatusCode } from '../http';

const handler = new DefaultErrorHandler();

test('retryAfter', async () => {
    const response = new Response(null, {
        status: HttpStatusCode.PreconditionFailed,
        headers: { [HttpHeader.RetryAfter]: '42' }
    });
    const error = await handler.handle(response).catch(err => err);
    expect(error).toBeInstanceOf(ConcurrencyError);
    expect((error as HttpError).retryAfter).toBe(42_000);
});

test('noRetryAfter', async () => {
    const response = new Response(null, { status: HttpStatusCode.PreconditionFailed });
    const error = await handler.handle(response).catch(err => err);
    expect((error as HttpError).retryAfter).toBeUndefined();
});

test.each([
    ['message', 'application/json', { message: 'A', detail: 'B', details: 'C' }, 'A'],
    ['problem detail', 'application/problem+json', { title: 'Conflict', status: 412, detail: 'B' }, 'B'],
    ['details', 'application/json', { details: 'C' }, 'C'],
    ['fallback', 'application/problem+json', { title: 'Conflict' }, 'HTTP 412 Precondition Failed']
])('error message from %s', async (_name, contentType, body, expected) => {
    const response = new Response(JSON.stringify(body), {
        status: HttpStatusCode.PreconditionFailed,
        statusText: 'Precondition Failed',
        headers: { [HttpHeader.ContentType]: contentType }
    });
    const error = await handler.handle(response).catch(err => err);
    expect(error).toBeInstanceOf(ConcurrencyError);
    expect((error as HttpError).message).toBe(expected);
    expect((error as HttpError).data).toEqual(body);
});
