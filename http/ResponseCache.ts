import { HttpHeader } from "./HttpHeader";
import { HttpStatusCode } from "./HttpStatusCode";

/**
 * Caches the contents of a `Response`.
 */
export class ResponseCache {
    /**
     * Creates a new cache.
     * @param content The content of the `Response`. `undefined` if only the `eTag` or `lastModified` is known.
     * @param contentType The MIME type of the `content`.
     * @param eTag The E-Tag associated with the `content`.
     * @param lastModified The value of the {@link HttpHeader.LastModified} header associated with the `content`.
     */
    constructor(public readonly content?: string, public readonly contentType?: string, public readonly eTag?: string, public readonly lastModified?: string) {
    }

    /**
     * Creates a new cache from a `Response`. Leaves out the content if the response is marked with `Cache-Control: no-store`.
     */
    static async from(response: Response) {
        return new ResponseCache(
            isNoStore(response) ? undefined : await response.text(),
            response.headers.get(HttpHeader.ContentType) ?? undefined,
            response.headers.get(HttpHeader.ETag) ?? undefined,
            getLastModified(response));
    }

    /**
     * Creates a new cache from the `Response` to a `PUT` request if the server sent an {@link HttpHeader.ETag}. Leaves out the content if the response is marked with `Cache-Control: no-store`.
     * @param response The response to the `PUT` request.
     * @param uri The URI the `PUT` request was sent to.
     * @param requestBody The body of the `PUT` request.
     * @param requestContentType The MIME type of `requestBody`.
     */
    static async fromPut(response: Response, uri: URL, requestBody: string, requestContentType?: string) {
        const eTag = response.headers.get(HttpHeader.ETag);
        if (!eTag) return undefined;

        const lastModified = getLastModified(response);
        if (isNoStore(response)) return new ResponseCache(undefined, undefined, eTag, lastModified);

        const content = await response.text();
        // The ETag describes the representation that was sent (RFC 9110, section 9.3.4)
        if (!content) return new ResponseCache(requestBody, requestContentType, eTag, lastModified);
        return isContentOf(uri, response, uri)
            ? new ResponseCache(content, response.headers.get(HttpHeader.ContentType) ?? undefined, eTag, lastModified)
            : new ResponseCache(undefined, undefined, eTag, lastModified);
    }

    /**
     * Creates a new cache for a new entity from the `Response` to the `POST` request that created it.
     * @param response The response to the `POST` request.
     * @param requestUri The URI the `POST` request was sent to.
     * @param entityUri The URI of the new entity.
     */
    static async fromCreate(response: Response, requestUri: URL, entityUri: URL) {
        if (isContentOf(entityUri, response, requestUri)) return ResponseCache.from(response);

        // The headers still describe the new entity
        const eTag = response.headers.get(HttpHeader.ETag) ?? undefined;
        const lastModified = getLastModified(response);
        return ((eTag || lastModified) && response.status === HttpStatusCode.Created) ? new ResponseCache(undefined, undefined, eTag, lastModified) : undefined;
    }
}

function isNoStore(response: Response) {
    return !!response.headers.get(HttpHeader.CacheControl)?.split(",").some(directive => directive.trim().toLowerCase() === "no-store");
}

/**
 * Returns the {@link HttpHeader.LastModified} header of a response, unless it is a cross-origin response in a browser.
 * Browsers always expose this header, unlike {@link HttpHeader.ETag}, but fail requests with {@link HttpHeader.IfModifiedSince} or {@link HttpHeader.IfUnmodifiedSince} unless the server explicitly allows them.
 */
function getLastModified(response: Response) {
    return response.type === "cors" ? undefined : response.headers.get(HttpHeader.LastModified) ?? undefined;
}

/**
 * Determines whether the body of a response is the current content of the resource at a specific URI.
 */
function isContentOf(uri: URL, response: Response, requestUri: URL) {
    const location = response.headers.get(HttpHeader.ContentLocation);
    return !!location && new URL(location, requestUri).href === uri.href;
}
