import { toRaw } from "vue";
import { versionOf as versionOfRaw } from "../versions";

/**
 * Returns the version of Vue query data, unwrapping Vue's reactive and readonly proxies.
 * See {@link versionOfRaw}.
 */
export function versionOf(data: unknown) {
    return versionOfRaw(toRaw(data));
}
