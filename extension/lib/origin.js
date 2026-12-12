// Exact-origin handling. An origin is scheme + host + port, as produced by the URL
// parser (default ports are dropped, host is lowercased / punycoded). Two origins match
// only if these strings are identical: no subdomain or "same site" matching.

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Normalize user input or a tab URL to an exact web origin string.
 * Returns null for anything that is not an http(s) URL with a host.
 */
export function toWebOrigin(input) {
  let url;
  try {
    url = new URL(String(input).trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!url.hostname) return null;
  return url.origin;
}

/** https, or http on a loopback host (for the local demo). */
export function isTrustworthyOrigin(origin) {
  const o = toWebOrigin(origin);
  if (!o) return false;
  const url = new URL(o);
  return url.protocol === "https:" || LOOPBACK_HOSTS.has(url.hostname);
}

export function sameOrigin(a, b) {
  const oa = toWebOrigin(a);
  return oa !== null && oa === toWebOrigin(b);
}
