import { $RAW } from "solid-js/store";
import { versionOf as versionOfRaw } from "../versions";

/**
 * Returns the version of Solid query data, unwrapping Solid's store proxy.
 * Use the default `reconcile: false` so query data retains its identity.
 * See {@link versionOfRaw}.
 */
export function versionOf(data: unknown) {
    const raw = typeof data === "object" && data !== null ? (data as { [$RAW]?: unknown; })[$RAW] : undefined;
    return versionOfRaw(raw ?? data);
}
