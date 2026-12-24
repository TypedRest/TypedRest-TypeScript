import { Endpoint } from "../Endpoint";
import { CachingEndpoint } from "../CachingEndpoint";
import { HttpMethod, HttpHeader, HttpStatusCode, ResponseCache } from "../../http";

/**
 * Base class for building endpoints that use ETags (entity tags) for caching and to avoid lost updates.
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
        this.responseCache = undefined;
        this.writesInProgress++;
        return this.finishedWrites;
    }

    private endWrite(finishedWrites: number, cache?: ResponseCache) {
        this.writesInProgress--;
        if (cache && this.writesInProgress === 0 && this.finishedWrites === finishedWrites)
            this.responseCache = cache;
        this.finishedWrites++;
    }

    private storeResponseCache(cache: ResponseCache, finishedWrites: number) {
        if (this.writesInProgress === 0 && this.finishedWrites === finishedWrites)
            this.responseCache = cache;
    }

    /**
     * Sends a request that modifies the resource and discards {@link responseCache}.
     * @param request Sends the request.
     * @returns The result of `request`.
     */
    protected async trackWrite<T>(request: () => Promise<T>): Promise<T> {
        const finishedWrites = this.startWrite();
        try {
            return await request();
        } finally {
            this.endWrite(finishedWrites);
        }
    }

    /**
     * Returns the {@link http!HttpHeader.ETag} of {@link responseCache} for use in {@link http!HttpHeader.IfMatch}.
     * @returns `undefined` if there is no cached ETag or if it is weak, since {@link http!HttpHeader.IfMatch} requires strong comparison (RFC 9110, section 13.1.1).
     */
    private get eTagToMatch() {
        const eTag = this.responseCache?.eTag;
        return (eTag && !eTag.startsWith("W/")) ? eTag : undefined;
    }

    /**
     * Performs an {@link http!HttpMethod.Get} request on the {@link uri} and caches the response if the server sends an {@link http!HttpHeader.ETag}.
     * Sends {@link http!HttpHeader.IfNoneMatch} if there is already a cached ETag.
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
        if (cached?.eTag) headers.append(HttpHeader.IfNoneMatch, cached.eTag);

        const response = await this.httpClient.send(this.uri, HttpMethod.Get, signal, new Headers(headers));
        if (response.status === HttpStatusCode.NotModified && cached?.content) {
            this.handleCapabilities(response);
            return cached.content;
        }

        await this.handle(response, HttpMethod.Get);
        const cache = await ResponseCache.from(response);
        this.storeResponseCache(cache, finishedWrites);
        return cache.content;
    }

    /**
     * Performs an {@link http!HttpMethod.Put} request on the {@link uri}. Sets {@link http!HttpHeader.IfMatch} if there is a cached strong {@link http!HttpHeader.ETag} to detect lost updates.
     * Caches the response if the server sends an {@link http!HttpHeader.ETag}, so later requests can be conditional without reading the resource again.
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
        const eTagToMatch = this.eTagToMatch;
        if (eTagToMatch) headers.append(HttpHeader.IfMatch, eTagToMatch);

        const finishedWrites = this.startWrite();
        let cache: ResponseCache | undefined;
        try {
            const body = this.serializer.serialize(content);
            const response = await this.send(HttpMethod.Put, signal, headers, body);

            const eTag = response.headers.get(HttpHeader.ETag);
            if (eTag) {
                // Cache the response body if there is one. Otherwise cache the request body, since the ETag in a PUT response describes the representation that was sent (RFC 9110, section 9.3.4).
                const responseBody = await response.clone().text();
                cache = responseBody
                    ? new ResponseCache(responseBody, response.headers.get(HttpHeader.ContentType) ?? undefined, eTag)
                    : new ResponseCache(body, contentType, eTag);
            }

            return response;
        } finally {
            this.endWrite(finishedWrites, cache);
        }
    }

    /**
     * Performs an {@link http!HttpMethod.Delete} request on the {@link uri}. Sets {@link http!HttpHeader.IfMatch} if there is a cached strong {@link http!HttpHeader.ETag} to detect lost updates.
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
        const eTagToMatch = this.eTagToMatch;
        if (eTagToMatch) headers.append(HttpHeader.IfMatch, eTagToMatch);

        return this.trackWrite(() => this.send(HttpMethod.Delete, signal, headers));
    }
}
