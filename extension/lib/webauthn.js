// WebAuthn "device verification" key slot using the PRF extension.
//
// The authenticator (platform passkey provider or security key) holds a per-credential
// secret and returns PRF(secret, salt) only after a successful ceremony with user
// verification (PIN, Touch ID, Windows Hello, ...). That 32-byte output is fed into HKDF
// to make the key that wraps the vault key (see crypto.js / vault.js).
//
// There is no server, so assertions are not signature-checked: the security of this
// slot comes from the PRF secret, which a fake or different authenticator cannot produce.
// RP ID: omitted, so it defaults to this extension's own origin
// (chrome-extension://<id>). The fixed "key" in manifest.json keeps that id stable.
import { APP_NAME } from "./brand.js";
import { randomBytes, toB64, fromB64 } from "./bytes.js";

export class DeviceUnlockError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "DeviceUnlockError";
    this.code = code;
  }
}

const TIMEOUT_MS = 120_000;
const UV_FLAG = 0x04;

/**
 * Browser-level check, done before device unlock is offered. A "yes" here
 * does not guarantee that the authenticator supports PRF. Enrollment and every unlock
 * check the actual PRF result as well.
 */
export async function prfAvailability() {
  if (!globalThis.PublicKeyCredential || !navigator.credentials) {
    return { available: false, reason: "WebAuthn is not available in this browser." };
  }
  let caps = null;
  if (typeof PublicKeyCredential.getClientCapabilities === "function") {
    try { caps = await PublicKeyCredential.getClientCapabilities(); } catch { /* treat as unknown */ }
  }
  if (caps && caps["extension:prf"] === false) {
    return { available: false, reason: "This browser does not support the WebAuthn PRF extension." };
  }
  let platform = null;
  try { platform = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { /* unknown */ }
  return { available: true, browserReportsPrf: caps?.["extension:prf"] === true, platformAuthenticator: platform };
}

function requireUserVerified(authData, what) {
  const flags = authData ? new Uint8Array(authData)[32] : undefined;
  if (flags === undefined || (flags & UV_FLAG) === 0) {
    throw new DeviceUnlockError("no-uv", `${what}: the authenticator did not verify the user (no PIN or biometric).`);
  }
}

function mapDomError(e) {
  if (e instanceof DeviceUnlockError) return e;
  if (e?.name === "NotAllowedError") return new DeviceUnlockError("cancelled", "Device verification was cancelled or timed out.");
  if (e?.name === "AbortError") return new DeviceUnlockError("aborted", "Device verification was stopped.");
  if (e?.name === "InvalidStateError") return new DeviceUnlockError("invalid-state", "This authenticator already has a credential for this vault.");
  if (e?.name === "SecurityError") return new DeviceUnlockError("security", "WebAuthn is not allowed in this context.");
  return new DeviceUnlockError("webauthn", `Device verification failed (${e?.name ?? "error"}).`);
}

/**
 * Ask the authenticator for PRF(prfSalt) with user verification. Returns 32 bytes.
 * `signal` (optional) lets the caller stop a pending prompt.
 */
export async function evaluatePrf({ credentialId, prfSalt, transports }, { signal } = {}) {
  let cred;
  try {
    cred = await navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        allowCredentials: [{ type: "public-key", id: fromB64(credentialId), ...(transports?.length ? { transports } : {}) }],
        userVerification: "required",
        timeout: TIMEOUT_MS,
        extensions: { prf: { eval: { first: fromB64(prfSalt) } } },
      },
      ...(signal ? { signal } : {}),
    });
  } catch (e) {
    throw mapDomError(e);
  }
  if (!cred) throw new DeviceUnlockError("cancelled", "Device verification was cancelled.");
  requireUserVerified(cred.response.authenticatorData, "Unlock");
  const first = cred.getClientExtensionResults().prf?.results?.first;
  if (!first) {
    throw new DeviceUnlockError("no-prf", "The authenticator returned no PRF result, so device unlock is unavailable. Use the master password.");
  }
  return new Uint8Array(first);
}

/**
 * Create a new passkey for vault unlock and obtain its first PRF output.
 * Some authenticators return PRF results during creation; otherwise one extra
 * verification prompt is needed.
 */
export async function enrollPrfCredential() {
  const prfSalt = randomBytes(32);
  let cred;
  try {
    cred = await navigator.credentials.create({
      publicKey: {
        rp: { name: APP_NAME },
        user: { id: randomBytes(16), name: "vault-unlock", displayName: `${APP_NAME} vault unlock` },
        challenge: randomBytes(32),
        pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
        authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
        attestation: "none",
        timeout: TIMEOUT_MS,
        extensions: { prf: { eval: { first: prfSalt } } },
      },
    });
  } catch (e) {
    throw mapDomError(e);
  }
  if (!cred) throw new DeviceUnlockError("cancelled", "Passkey creation was cancelled.");
  const prf = cred.getClientExtensionResults().prf;
  if (!prf || prf.enabled === false) {
    throw new DeviceUnlockError("no-prf", "The authenticator you chose does not support the PRF extension, so it cannot unlock the vault. The new passkey is not used.");
  }
  requireUserVerified(cred.response.getAuthenticatorData?.(), "Enrollment");

  const credentialId = toB64(new Uint8Array(cred.rawId));
  const transports = cred.response.getTransports?.() ?? [];
  let prfOutput = prf.results?.first ? new Uint8Array(prf.results.first) : null;
  if (!prfOutput) prfOutput = await evaluatePrf({ credentialId, prfSalt: toB64(prfSalt), transports });
  return { credentialId, prfSalt, prfOutput, transports, authenticatorHint: cred.authenticatorAttachment ?? "" };
}
