import { HttpMethod } from "./HttpMethod";
import { HttpClient } from "./HttpClient";
import { FetchHttpClient } from "./FetchHttpClient";

/**
 * Base class for decorators that add behavior to another {@link HttpClient}, such as authentication or logging.
 * Forwards {@link send} and {@link defaultHeaders} to the inner client, so default headers such as `Accept` keep working.
 * Override {@link send} and call `super.send(...)` to pass requests on.
 */
export class DelegatingHttpClient implements HttpClient {
    /**
     * Creates a new delegating HTTP client.
     * @param inner The HTTP client to pass requests on to.<br>Defaults to {@link FetchHttpClient} if undefined.
     */
    constructor(protected readonly inner: HttpClient = new FetchHttpClient()) {
    }

    /**
     * The default headers of the inner client.
     */
    get defaultHeaders(): Headers {
        return this.inner.defaultHeaders;
    }

    set defaultHeaders(value: Headers) {
        this.inner.defaultHeaders = value;
    }

    /**
     * @inheritDoc
     */
    send(uri: URL, method: HttpMethod, signal?: AbortSignal, headers?: RequestInit["headers"], body?: RequestInit["body"]): Promise<Response> {
        return this.inner.send(uri, method, signal, headers, body);
    }
}
