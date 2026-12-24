import { HttpHeader } from "./HttpHeader";
import { HttpMethod } from "./HttpMethod";
import { HttpClient } from "./HttpClient";

/**
 * Communicates with remote resources using JavaScript's standard Fetch API.
 */
export class FetchHttpClient implements HttpClient {
    /**
     * Creates a new Fetch HTTP client.
     * @param credentialsOrigin The only origin to send the {@link HttpHeader.Authorization} header from {@link defaultHeaders} to, e.g. `https://example.com`.<br>Sent to all origins if undefined.
     */
    constructor(public readonly credentialsOrigin?: string) {
    }

    /**
     * @inheritDoc
     */
    defaultHeaders = new Headers();

    /**
     * @inheritDoc
     */
    send(uri: URL, method: HttpMethod, signal?: AbortSignal, headers?: RequestInit["headers"], body?: RequestInit["body"]) {
        const mergedHeaders = new Headers(headers);
        const withCredentials = this.credentialsOrigin === undefined || this.credentialsOrigin === uri.origin;
        this.defaultHeaders.forEach((value, key) => {
            if (!withCredentials && key.toLowerCase() === HttpHeader.Authorization.toLowerCase()) return;
            if (!mergedHeaders.has(key)) {
                mergedHeaders.set(key, value);
            }
        });

        return fetch(uri.href, { method, signal, headers: mergedHeaders, body });
    }
}
