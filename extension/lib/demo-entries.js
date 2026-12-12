// SYNTHETIC demo credentials for the local demo site in demo/site (see demo/serve.sh).
// They are not real accounts. Loading them is an explicit button on the options page;
// they are encrypted into the vault like any other entry.
export const DEMO_ENTRIES = Object.freeze([
  { origin: "http://localhost:8465", label: "Alice (demo)", username: "alice@example.test", password: "Alice-demo-pass-1!" },
  { origin: "http://localhost:8465", label: "Bob (demo)", username: "bob@example.test", password: "Bob-demo-pass-2!" },
  { origin: "http://localhost:8466", label: "Carol (demo)", username: "carol@example.test", password: "Carol-demo-pass-3!" },
]);
