// Per-site host access for login-field detection (toolbar badge).
//
// The manifest declares http/https as *optional* host permissions only. When an account is
// saved, the options page asks Chrome for access to exactly that origin and its subdomains
// (same scheme and port, mirroring the matching rule in origin.js). The service worker
// registers the detection script for the granted patterns only. Filling never depends on
// these permissions: it still uses the activeTab grant from a click on the toolbar icon.
import { candidateOrigins } from "./origin.js";

/** Match patterns for an account's origin: the origin itself plus its subdomains. */
export function originPatterns(origin) {
  const url = new URL(origin);
  const port = url.port ? `:${url.port}` : "";
  const patterns = [`${url.protocol}//${url.hostname}${port}/*`];
  // Subdomains are matchable only where origin.js would match them (not IPs / bare TLDs).
  const probe = `${url.protocol}//x.${url.hostname}${port}`;
  if (candidateOrigins(probe).some((c) => c.origin === url.origin && c.match === "subdomain")) {
    patterns.push(`${url.protocol}//*.${url.hostname}${port}/*`);
  }
  return patterns;
}

export function patternsFor(origins) {
  return [...new Set(origins.flatMap(originPatterns))];
}

/**
 * Ask Chrome for access (shows a prompt the first time). MUST be started synchronously from
 * the click handler, before any `await`, because Chrome requires a user gesture.
 * Resolves true/false; never throws.
 */
export function requestSiteAccess(origins) {
  try {
    return chrome.permissions.request({ origins: patternsFor(origins) }).catch(() => false);
  } catch {
    return Promise.resolve(false);
  }
}

/** Drop host access no saved account needs any more (least privilege). Never throws. */
export async function pruneSiteAccess(entries) {
  try {
    const needed = new Set(patternsFor(entries.map((e) => e.origin)));
    const { origins = [] } = await chrome.permissions.getAll();
    const extra = origins.filter((o) => !needed.has(o));
    if (extra.length) await chrome.permissions.remove({ origins: extra });
  } catch { /* required (install-time) permissions cannot be removed; ignore */ }
}

export async function grantedSitePatterns() {
  try { return (await chrome.permissions.getAll()).origins ?? []; } catch { return []; }
}
