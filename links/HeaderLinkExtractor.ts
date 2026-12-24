import { Link } from "./Link";
import { LinkExtractor } from "./LinkExtractor";
import { HttpHeader } from "../http";

/**
 * Extracts links from HTTP headers.
 */
export class HeaderLinkExtractor implements LinkExtractor {
    /**
     * @inheritDoc
     */
    async getLinks(response: Response) {
        return response.headers.get(HttpHeader.Link)
            ?.match(/<[^>]*>\s*(\s*;\s*[^\(\)<>@,;:"\/\[\]\?={} \t]+=(([^\(\)<>@,;:"\/\[\]\?={} \t]+)|("[^"]*")))*(,|$)/g)
            ?.flatMap(value => this.parseLinks(value))
            ?? [];
    }

    private parseLinks(value: string) {
        const split = this.split(value, ">");
        const href = split.left.substring(1);
        let rel: string | undefined;
        let title: string | undefined;
        let templated = false;

        split.right.match(/[^\(\)<>@,;:"\/\[\]\?={} \t]+=(([^\(\)<>@,;:"\/\[\]\?={} \t]+)|("[^"]*"))/g)?.forEach(param => {
            const paramSplit = this.split(param, "=");
            if (paramSplit.left === "rel") {
                rel = this.unquote(paramSplit.right);
            } else if (paramSplit.left === "title") {
                title = this.unquote(paramSplit.right);
            } else if (paramSplit.left === "templated" && paramSplit.right === "true") {
                templated = true;
            }
        });

        if (!rel) throw new Error("The link header is lacking the mandatory 'rel' field.");
        return rel.split(" ").filter(x => x).map(x => new Link(x, href, title, templated));
    }

    private unquote(value: string) {
        return (value.startsWith('"') && value.endsWith('"')) ? value.substring(1, value.length - 1) : value;
    }

    private split(str: string, separator: string): { left: string, right: string } {
        const result = str.split(separator, 2);
        return (result.length === 2)
            ? {
                left: result[0],
                right: result[1] + str.slice(result.join(separator).length)
            }
            : {
                left: result[0],
                right: ''
            };
    }
}
