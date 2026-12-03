import { HttpMethod } from "./HttpMethod";
import { HttpClient } from "./HttpClient";
import { DelegatingHttpClient } from "./DelegatingHttpClient";
import { RequestContextStorage } from "./RequestContext";

/**
 * Decorator that applies the current {@link RequestContext} to each request.
 */
export class RequestContextHttpClient extends DelegatingHttpClient {
    /**
     * Creates a new request context HTTP client.
     * @param storage Provides the context for each request, e.g., `asyncLocalRequestContext` from `typedrest/node` or a {@link FixedRequestContextStorage}.
     * @param inner The HTTP client to pass requests on to.<br>Defaults to {@link FetchHttpClient} if undefined.
     */
    constructor(private readonly storage: RequestContextStorage, inner?: HttpClient) {
        super(inner);
    }

    /**
     * @inheritDoc
     */
    override send(uri: URL, method: HttpMethod, signal?: AbortSignal, headers?: RequestInit["headers"], body?: RequestInit["body"]): Promise<Response> {
        const context = this.storage.current;
        if (!context) return super.send(uri, method, signal, headers, body);

        const mergedHeaders = new Headers(headers);
        new Headers(context.headers).forEach((value, key) => mergedHeaders.set(key, value));
        return super.send(uri, method, signal, mergedHeaders, body);
    }
}
