// Inserts the login form after a delay, then wires it up with the shared demo handler.
setTimeout(() => {
  const slot = document.getElementById("slot");
  slot.replaceChildren(document.getElementById("login").content.cloneNode(true));
  const s = document.createElement("script");
  s.src = "demo.js";
  document.body.append(s);
}, 1500);
