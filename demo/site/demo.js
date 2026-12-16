// Synthetic demo "server" logic, run client-side. These accounts are fake and exist
// only to show that the extension filled the right values. The submit handler stops
// the real network submit, so nothing (and especially no password) goes into a URL.
const SYNTHETIC_ACCOUNTS = {
  "http://localhost:8465": { "alice@example.test": "Alice-demo-pass-1!", "bob@example.test": "Bob-demo-pass-2!" },
  "http://localhost:8466": { "carol@example.test": "Carol-demo-pass-3!" },
  "http://login.localhost:8465": { "dave@example.test": "Dave-demo-pass-4!" },
};

// Like a real site with shared sign-in across subdomains: accounts for this origin plus any
// parent domain with the same scheme and port (login.localhost:8465 also accepts localhost:8465).
function accountsFor(origin) {
  const page = new URL(origin);
  const merged = {};
  for (const [key, accounts] of Object.entries(SYNTHETIC_ACCOUNTS)) {
    const saved = new URL(key);
    const sameSchemePort = saved.protocol === page.protocol && saved.port === page.port;
    if (sameSchemePort && (page.hostname === saved.hostname || page.hostname.endsWith(`.${saved.hostname}`))) Object.assign(merged, accounts);
  }
  return merged;
}

document.getElementById("origin").textContent = location.origin;

for (const form of document.querySelectorAll("form[data-demo-login]")) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const user = String(data.get("username") ?? "");
    const pass = String(data.get("password") ?? "");
    const known = accountsFor(location.origin);
    const ok = Object.hasOwn(known, user) && known[user] === pass;
    const result = document.getElementById("result");
    result.className = ok ? "ok" : "bad";
    result.textContent = ok
      ? `Signed in as ${user} on ${location.origin} (password matched the synthetic record; ${pass.length} chars, not displayed).`
      : `Sign-in failed for "${user}" on ${location.origin}.`;
    form.reset();
  });
}
