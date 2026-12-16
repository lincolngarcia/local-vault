import { test } from "node:test";
import assert from "node:assert/strict";
import { toWebOrigin, isTrustworthyOrigin, sameOrigin, candidateOrigins, originMatch } from "../../extension/lib/origin.js";

test("toWebOrigin keeps scheme, host and non-default port; drops path", () => {
  assert.equal(toWebOrigin("http://localhost:8465/login?x=1#y"), "http://localhost:8465");
  assert.equal(toWebOrigin("https://Example.COM:443/a"), "https://example.com");
  assert.equal(toWebOrigin("https://example.com:8443"), "https://example.com:8443");
});

test("toWebOrigin rejects non-web schemes and junk", () => {
  for (const bad of ["file:///etc/passwd", "chrome://settings", "javascript:alert(1)", "data:text/html,x", "example.com", "", "about:blank"]) {
    assert.equal(toWebOrigin(bad), null, bad);
  }
});

test("exact origin: scheme, host and port must all match", () => {
  assert.ok(sameOrigin("http://localhost:8465/a", "http://localhost:8465/b"));
  assert.ok(!sameOrigin("http://localhost:8465", "http://localhost:8466"));
  assert.ok(!sameOrigin("http://localhost:8465", "https://localhost:8465"));
  assert.ok(!sameOrigin("http://localhost:8465", "http://127.0.0.1:8465"));
  assert.ok(!sameOrigin("https://example.com", "https://login.example.com"));
  assert.ok(!sameOrigin("not a url", "not a url"));
});

test("trustworthy = https or http loopback", () => {
  assert.ok(isTrustworthyOrigin("https://example.com"));
  assert.ok(isTrustworthyOrigin("http://localhost:8465"));
  assert.ok(isTrustworthyOrigin("http://127.0.0.1:1"));
  assert.ok(isTrustworthyOrigin("http://login.localhost:8465"));
  assert.ok(!isTrustworthyOrigin("http://example.com"));
});

test("candidateOrigins: exact first, then parents with same scheme and port", () => {
  assert.deepEqual(candidateOrigins("https://a.login.example.com:8443/x"), [
    { origin: "https://a.login.example.com:8443", match: "exact" },
    { origin: "https://login.example.com:8443", match: "subdomain" },
    { origin: "https://example.com:8443", match: "subdomain" },
  ]);
  assert.deepEqual(candidateOrigins("http://login.localhost:8465").map((c) => c.origin), ["http://login.localhost:8465", "http://localhost:8465"]);
  assert.deepEqual(candidateOrigins("https://example.com").map((c) => c.match), ["exact"]); // no bare "com"
  assert.deepEqual(candidateOrigins("http://127.0.0.1:8465").map((c) => c.match), ["exact"]); // IPs: exact only
});

test("originMatch: subdomains of the saved host only, never parent/sibling/other port or scheme", () => {
  assert.equal(originMatch("https://example.com", "https://example.com"), "exact");
  assert.equal(originMatch("https://example.com", "https://login.example.com"), "subdomain");
  assert.equal(originMatch("https://example.com", "https://a.b.example.com"), "subdomain");
  assert.equal(originMatch("https://login.example.com", "https://example.com"), null); // parent page
  assert.equal(originMatch("https://a.example.com", "https://b.example.com"), null); // sibling
  assert.equal(originMatch("https://example.com", "http://login.example.com"), null); // scheme
  assert.equal(originMatch("https://example.com", "https://login.example.com:8443"), null); // port
  assert.equal(originMatch("https://example.com", "https://evilexample.com"), null); // label boundary
  assert.equal(originMatch("https://example.com", "https://example.com.evil.test"), null); // suffix trick
});
