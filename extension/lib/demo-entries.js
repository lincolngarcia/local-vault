// SYNTHETIC demo credentials for the local demo site in demo/site (see demo/serve.sh).
// They are not real accounts. Loading them is an explicit button on the options page;
// they are encrypted into the vault like any other entry.
export const DEMO_ENTRIES = Object.freeze([
  { origin: "http://localhost:8465", label: "Alice (demo)", username: "alice@example.test", password: "Alice-demo-pass-1!" },
  { origin: "http://localhost:8465", label: "Bob (demo)", username: "bob@example.test", password: "Bob-demo-pass-2!" },
  { origin: "http://localhost:8466", label: "Carol (demo)", username: "carol@example.test", password: "Carol-demo-pass-3!" },
  // Subdomain demo: Chrome resolves *.localhost to loopback. On http://login.localhost:8465
  // Dave is an exact match (listed first, preselected); Alice and Bob match via the parent.
  { origin: "http://login.localhost:8465", label: "Dave (demo)", username: "dave@example.test", password: "Dave-demo-pass-4!" },
]);
