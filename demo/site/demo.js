// Synthetic demo "server" logic, run client-side. These accounts are fake and exist
// only to show that the extension filled the right values. The submit handler stops
// the real network submit, so nothing (and especially no password) goes into a URL.
const SYNTHETIC_ACCOUNTS = {
  "http://localhost:8465": { "alice@example.test": "Alice-demo-pass-1!", "bob@example.test": "Bob-demo-pass-2!" },
  "http://localhost:8466": { "carol@example.test": "Carol-demo-pass-3!" },
};

document.getElementById("origin").textContent = location.origin;

for (const form of document.querySelectorAll("form[data-demo-login]")) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const user = String(data.get("username") ?? "");
    const pass = String(data.get("password") ?? "");
    const known = SYNTHETIC_ACCOUNTS[location.origin] ?? {};
    const ok = Object.hasOwn(known, user) && known[user] === pass;
    const result = document.getElementById("result");
    result.className = ok ? "ok" : "bad";
    result.textContent = ok
      ? `Signed in as ${user} on ${location.origin} (password matched the synthetic record; ${pass.length} chars, not displayed).`
      : `Sign-in failed for "${user}" on ${location.origin}.`;
    form.reset();
  });
}
