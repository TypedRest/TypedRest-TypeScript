import { Endpoint } from "../Endpoint";
import { CachingEndpoint } from "../CachingEndpoint";
import { HttpMethod, HttpHeader, HttpStatusCode, ResponseCache } from "../../http";

/**
 * Base class for building endpoints that use ETags (entity tags) and Last-Modified timestamps for caching and to avoid lost updates.
 */
export class ETagEndpointBase extends Endpoint implements CachingEndpoint {
    /**
     * Creates a new endpoint.
     * @param referrer The endpoint used to navigate to this one.
     * @param relativeUri The URI of this endpoint relative to the `referrer`'s. Add a `./` prefix here to imply a trailing slash in the `referrer`'s URI.
     */
    constructor(referrer: Endpoint, relativeUri: URL | string) {
        super(referrer, relativeUri);
    }

    /**
     * @inheritDoc
     */
    public responseCache?: ResponseCache;

    // Track writes, so responses to requests that overlap a write do not cache outdated content.
    private writesInProgress = 0;
    private finishedWrites = 0;

    private startWrite() {
        this.writesInProgress++;
        return this.finishedWrites;
    }

    private endWrite(finishedWrites: number, succeeded: boolean, cache?: ResponseCache) {
        this.writesInProgress--;

        // Keep the cache if the write failed, so trying again does not silently overwrite changes made by others
        if (succeeded) {
            // The order in which the server applied overlapping writes is unknown
            const overlapped = this.writesInProgress !== 0 || this.finishedWrites !== finishedWrites;
            this.responseCache = overlapped ? undefined : cache;
        }

        this.finishedWrites++;
    }

    private storeResponseCache(cache: ResponseCache, finishedWrites: number) {
        if (this.writesInProgress === 0 && this.finishedWrites === finishedWrites)
            this.responseCache = cache;
    }

    /**
     * Sends a request that modifies the resource and discards {@link responseCache} if it succeeds.
     * If the request fails, {@link responseCache} is kept, so later requests can still detect lost updates.
     * @param request Sends the request. Has failed if it rejects or resolves to a `Response` with a non-success status code.
     * @returns The result of `request`.
     */
    protected async trackWrite<T>(request: () => Promise<T>): Promise<T> {
        const finishedWrites = this.startWrite();
        let succeeded = false;
        try {
            const result = await request();
            // NOTE: Custom HTTP clients may return their own implementation of Response, so instanceof is not reliable.
            succeeded = (result as { ok?: boolean; } | undefined)?.ok !== false;
            return result;
        } finally {
            this.endWrite(finishedWrites, succeeded);
        }
    }

    /**
     * Adds headers that make a request to modify the resource fail if it has changed since {@link responseCache}.
     * Falls back to {@link http!HttpHeader.LastModified} if there is no cached ETag or if it is weak, since {@link http!HttpHeader.IfMatch} requires strong comparison (RFC 9110, section 13.1.1).
     */
    private addIfUnmodified(headers: Headers) {
        const cached = this.responseCache;
        if (cached?.eTag && !cached.eTag.startsWith("W/")) headers.append(HttpHeader.IfMatch, cached.eTag);
        else if (cached?.lastModified) headers.append(HttpHeader.IfUnmodifiedSince, cached.lastModified);
    }

    /**
     * Performs an {@link http!HttpMethod.Get} request on the {@link uri} and caches the response if the server sends an {@link http!HttpHeader.ETag}.
     * Sends {@link http!HttpHeader.IfNoneMatch} if there is already a cached ETag, or else {@link http!HttpHeader.IfModifiedSince} if there is a cached {@link http!HttpHeader.LastModified}.
     * @param signal Used to cancel the request.
     * @throws {@link errors!BadRequestError}: {@link http!HttpStatusCode.BadRequest}
     * @throws {@link errors!AuthenticationError}: {@link http!HttpStatusCode.Unauthorized}
     * @throws {@link errors!AuthorizationError}: {@link http!HttpStatusCode.Forbidden}
     * @throws {@link errors!NotFoundError}: {@link http!HttpStatusCode.NotFound} or {@link http!HttpStatusCode.Gone}
     * @throws {@link errors!HttpError}: Other non-success status code
     */
    protected async getContent(signal?: AbortSignal): Promise<string> {
        // Keep the cache entry the request was based on, since a concurrent write may replace or discard it
        const cached = this.responseCache;
        const finishedWrites = this.finishedWrites;

        const headers = new Headers();
        if (cached?.content) {
            if (cached.eTag) headers.append(HttpHeader.IfNoneMatch, cached.eTag);
            else if (cached.lastModified) headers.append(HttpHeader.IfModifiedSince, cached.lastModified);
        }

        const response = await this.httpClient.send(this.uri, HttpMethod.Get, signal, new Headers(headers));
        if (response.status === HttpStatusCode.NotModified && cached?.content) {
            this.handleCapabilities(response);
            return cached.content;
        }

        await this.handle(response, HttpMethod.Get);
        const content = await response.clone().text();
        this.storeResponseCache(await ResponseCache.from(response), finishedWrites);
        return content;
    }

    /**
     * Performs an {@link http!HttpMethod.Put} request on the {@link uri}. Sets {@link http!HttpHeader.IfMatch} if there is a cached strong {@link http!HttpHeader.ETag}, or else {@link http!HttpHeader.IfUnmodifiedSince} if there is a cached {@link http!HttpHeader.LastModified}, to detect lost updates.
     * Caches the response if the server sends an {@link http!HttpHeader.ETag}, so later requests can be conditional without reading the resource again.
     * If the request fails, the previously cached response is kept, so trying again without reading the resource first can still detect lost updates.
     * @param signal Used to cancel the request.
     * @throws {@link errors!ConcurrencyError}: The entity has changed since it was last retrieved with {@link getContent}. Your changes were rejected to prevent a lost update.
     * @throws {@link errors!BadRequestError}: {@link http!HttpStatusCode.BadRequest}
     * @throws {@link errors!AuthenticationError}: {@link http!HttpStatusCode.Unauthorized}
     * @throws {@link errors!AuthorizationError}: {@link http!HttpStatusCode.Forbidden}
     * @throws {@link errors!NotFoundError}: {@link http!HttpStatusCode.NotFound} or {@link http!HttpStatusCode.Gone}
     * @throws {@link errors!HttpError}: Other non-success status code
     */
    protected async putContent(content: any, signal?: AbortSignal): Promise<Response> {
        const contentType = this.serializer.supportedMediaTypes[0];
        const headers = new Headers();
        headers.append(HttpHeader.ContentType, contentType)
        this.addIfUnmodified(headers);

        const body = this.serializer.serialize(content);

        const finishedWrites = this.startWrite();
        let succeeded = false;
        let cache: ResponseCache | undefined;
        try {
            const response = await this.send(HttpMethod.Put, signal, headers, body);
            succeeded = response.ok;

            cache = await ResponseCache.fromPut(response.clone(), this.uri, body, contentType);
            return response;
        } finally {
            this.endWrite(finishedWrites, succeeded, cache);
        }
    }

    /**
     * Performs an {@link http!HttpMethod.Delete} request on the {@link uri}. Sets {@link http!HttpHeader.IfMatch} if there is a cached strong {@link http!HttpHeader.ETag}, or else {@link http!HttpHeader.IfUnmodifiedSince} if there is a cached {@link http!HttpHeader.LastModified}, to detect lost updates.
     * If the request fails, the cached response is kept, so trying again without reading the resource first can still detect lost updates.
     * @param signal Used to cancel the request.
     * @throws {@link errors!ConcurrencyError}: The entity has changed since it was last retrieved with {@link getContent}. Your changes were rejected to prevent a lost update.
     * @throws {@link errors!BadRequestError}: {@link http!HttpStatusCode.BadRequest}
     * @throws {@link errors!AuthenticationError}: {@link http!HttpStatusCode.Unauthorized}
     * @throws {@link errors!AuthorizationError}: {@link http!HttpStatusCode.Forbidden}
     * @throws {@link errors!NotFoundError}: {@link http!HttpStatusCode.NotFound} or {@link http!HttpStatusCode.Gone}
     * @throws {@link errors!HttpError}: Other non-success status code
     */
    protected async deleteContent(signal?: AbortSignal): Promise<Response> {
        const headers = new Headers();
        this.addIfUnmodified(headers);

        return this.trackWrite(() => this.send(HttpMethod.Delete, signal, headers));
    }
}
