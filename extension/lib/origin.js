// Origin handling. An origin is scheme + host + port, as produced by the URL parser
// (default ports are dropped, host is lowercased / punycoded).
//
// Matching rules for saved accounts:
//   exact      the page origin equals the saved origin (preferred; may be preselected)
//   subdomain  same scheme and port, and the page host is a subdomain of the saved host,
//              e.g. saved https://example.com, page https://login.example.com.
//              One direction only: a parent or sibling host never matches. Never
//              preselected, and the popup shows which domain it came from.
// IP addresses and single-label hosts (except "localhost") get exact matching only.

const isLoopbackHost = (h) => h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1" || h === "[::1]";
const isIpHost = (h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.startsWith("[");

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

/** https, or http on a loopback host (localhost, *.localhost, 127.0.0.1, [::1]). */
export function isTrustworthyOrigin(origin) {
  const o = toWebOrigin(origin);
  if (!o) return false;
  const url = new URL(o);
  return url.protocol === "https:" || isLoopbackHost(url.hostname);
}

export function sameOrigin(a, b) {
  const oa = toWebOrigin(a);
  return oa !== null && oa === toWebOrigin(b);
}

/** Can `host` serve as a parent domain for subdomain matching? */
function isMatchableParent(host) {
  if (host === "localhost") return true;
  if (isIpHost(host)) return false;
  return host.split(".").length >= 2;
}

/**
 * Origins whose saved accounts may be offered on `pageOrigin`, most specific first:
 * the page origin itself ("exact"), then each parent domain with the same scheme and
 * port ("subdomain"). Used to look up the hashed account index.
 */
export function candidateOrigins(pageOrigin) {
  const o = toWebOrigin(pageOrigin);
  if (!o) return [];
  const url = new URL(o);
  const out = [{ origin: o, match: "exact" }];
  if (isIpHost(url.hostname)) return out;
  const labels = url.hostname.split(".");
  for (let i = 1; i < labels.length; i++) {
    const parent = labels.slice(i).join(".");
    if (!isMatchableParent(parent)) break;
    out.push({ origin: `${url.protocol}//${parent}${url.port ? `:${url.port}` : ""}`, match: "subdomain" });
  }
  return out;
}

/** "exact" | "subdomain" | null: may an account saved for `savedOrigin` be used on `pageOrigin`? */
export function originMatch(savedOrigin, pageOrigin) {
  const saved = toWebOrigin(savedOrigin);
  if (!saved) return null;
  return candidateOrigins(pageOrigin).find((c) => c.origin === saved)?.match ?? null;
}
